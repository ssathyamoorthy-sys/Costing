import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAny, requireAuth, requireRight } from '../middleware/auth';
import {
  computeSet,
  buildComputedItemFromResolvedInputs,
  COST_COMPONENT_KEYS,
  COMPONENT_LABELS,
  COMPONENT_UNITS,
  componentValue,
  componentChanged,
  mergeResolvedInputs,
  type SegmentInput,
  type ItemInput,
  type ResolvedCostInputs,
} from '../costing/computeSet';
import { resolveCurrentRate } from '../lib/rates';
import { buysYarn, emailOthers, notifyUser, notifyWhoever } from '../lib/notify';
import { generateQuotePdf } from '../pdf/quotePdf';
import { dumpWorkbookAsText } from '../xlsx/helpers';
import { buildPriceListWorkbook } from '../xlsx/buildPriceListWorkbook';
import { buildDetailedQuoteWorkbook } from '../xlsx/buildDetailedQuoteWorkbook';
import { parseCostSheetWorkbook } from '../xlsx/importCostSheet';
import type { CostingBreakup } from '../costing/engine';
import Anthropic from '@anthropic-ai/sdk';
import { extractQuoteFromInput, AiExtractNotConfiguredError, type MasterDataContext } from '../lib/aiExtract';
import { loadPeople, loadPerson, type CurrentUser } from '../lib/currentUser';
import { mayHandle, NOT_VISIBLE, sees, visibleQuotes } from '../lib/quoteAccess';
import { can } from '../lib/rights';
import { MERCHANDISING_ROLES } from '../lib/team';
import { ownedBy, ownerIdOf, ownerOf } from '../lib/quoteOwner';
import { figuresAtFixedPrice, GREIGE_MATERIAL_LABEL, greigeVariantInputs, solveBreakEven } from '../costing/greigeScenario';
import { effectiveSourcingType, sourcingOverrides } from '../costing/sourcing';
import { carryItemOverrides, matchSegment } from '../costing/carryOver';
import { itemSizeText } from '../lib/itemSize';
import { canSeeCosts, customerFor } from '../lib/costVisibility';
import { attachmentHeader, uploadedFileName } from '../lib/fileNames';
import { buildGreigeComparisonWorkbook } from '../xlsx/buildGreigeComparisonWorkbook';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export const quotesRouter = Router();
quotesRouter.use(requireAuth);

// Every column of a quote that is still used - anything that answers with a quote selects these. The
// purchase order columns are left over from when there was one file, with its bytes on the quote itself.
type OldPurchaseOrderColumn = Extract<Prisma.QuoteScalarFieldEnum, `purchaseOrder${string}`>;
const quoteColumns = Object.fromEntries(
  Object.values(Prisma.QuoteScalarFieldEnum)
    .filter((f) => !f.startsWith('purchaseOrder'))
    .map((f) => [f, true]),
) as Omit<Record<Prisma.QuoteScalarFieldEnum, true>, OldPurchaseOrderColumn>;

// The purchase order files of a quote, without their bytes (up to 10 MB each).
const purchaseOrders = { select: { id: true, fileName: true, uploadedAt: true, uploadedBy: { select: { name: true } } }, orderBy: { id: 'asc' } } as const;

// What is sent about the people on a quote. managerId lets the page know whether the viewer is its owner's
// manager (they may send it back for correction, but not edit or approve it).
const ownerFields = { id: true, name: true, managerId: true } as const;

/** Whoever buys the yarn hears when a quote counts on another price, or on buying fabric. */
async function tellPurchase(title: string, message: string) {
  await notifyWhoever(buysYarn, 'quoteBuying', title, message);
  await emailOthers('quoteBuying', title, message);
}

/** A change to a quote's sets counts as an edit of the quote itself (its "Last edited" date). */
function markEdited(quoteId: number) {
  return prisma.quote.update({ where: { id: quoteId }, data: { updatedAt: new Date() }, select: { id: true } });
}

// The margin, commission and interest a customer is priced at are cost data as well: they are
// removed from the customer and the quote's own overrides for anyone who can't see the breakup.
function sanitizeQuoteTerms<T extends object>(quote: T, user: CurrentUser): T {
  if (canSeeCosts(user)) return quote;
  const copy = { ...quote } as Record<string, unknown>;
  for (const k of ['marginPctOverride', 'commissionPctOverride', 'wcInterestPctOverride', 'lcInterestPctOverride', 'freightExportPerKgOverride']) {
    if (k in copy) copy[k] = null;
  }
  if (copy.customer && typeof copy.customer === 'object') copy.customer = customerFor(copy.customer as Parameters<typeof customerFor>[0], user);
  return copy as T;
}

// Whoever can't see costs gets only the final rates, never the underlying cost build-up (yarn cost,
// weaving/velour/processing charges, margin, etc.) nor costInputsJson, the resolved raw material,
// processing and FX rates an item was priced against (see computeSet.ts's ResolvedCostInputs).
// The Set's own costBreakupJson only ever holds { ratePerSet }, which is just the final
// combined price, so it's safe to leave as-is; only each Item's detailed breakup is stripped.
function finalRatesOnly(costBreakupJson: string | null): string | null {
  if (!costBreakupJson) return costBreakupJson;
  const full: CostingBreakup = JSON.parse(costBreakupJson);
  return JSON.stringify({ ratePerKg: full.ratePerKg, ratePerPiece: full.ratePerPiece });
}
function sanitizeLine<T extends { segments: { items: { costBreakupJson: string | null; costInputsJson?: string | null }[] }[] }>(line: T, user: CurrentUser): T {
  if (canSeeCosts(user)) return line;
  return {
    ...line,
    ...('marginPctOverride' in line ? { marginPctOverride: null } : {}),
    segments: line.segments.map((seg) => ({
      ...seg,
      // The greige purchase price is cost data like the breakup: this only tells that the segment's
      // fabric is bought in, never what it costs.
      ...('greigePricePerKg' in seg ? { greigePricePerKg: null, greigeBought: (seg as { greigePricePerKg: number | null }).greigePricePerKg != null } : {}),
      items: seg.items.map((item) => ({
        ...item,
        costBreakupJson: finalRatesOnly(item.costBreakupJson),
        ...('costInputsJson' in item ? { costInputsJson: null } : {}),
      })),
    })),
  };
}

// Fetches a quote line's segments/items and recomputes them off CURRENT rates/overrides -
// without writing anything back. Shared by recomputeLine() below (which persists the result)
// and the cost-revision-drift check (which only needs to read it, to diff against what's
// stored).
async function computeLineLive(quoteLineId: number, opts: { ignoreGreige?: boolean } = {}) {
  const line = await prisma.quoteLine.findUnique({ where: { id: quoteLineId } });
  if (!line) return null;

  const allSegments = await prisma.quoteLineSegment.findMany({
    where: { quoteLineId },
    orderBy: { sortOrder: 'asc' },
    include: { yarnComponents: true, items: { include: { accessoryOverrides: true, packagingCharges: true } } },
  });

  const result = await computeSet({
    quoteId: line.quoteId,
    color: line.color,
    qtySets: line.qtySets,
    quoteLineId,
    ignoreGreige: opts.ignoreGreige,
    segments: allSegments.map((s) => ({
      productId: s.productId,
      yarnComponents: s.yarnComponents.map((y) => ({ slot: y.slot, rawMaterialId: y.rawMaterialId, mixingPct: y.mixingPct, dyeingCostPerKg: y.dyeingCostPerKg })),
      items: s.items.map((it) => ({
        itemTypeId: it.itemTypeId,
        lengthCm: it.lengthCm,
        widthCm: it.widthCm,
        fabricConsumptionSqm: it.fabricConsumptionSqm,
        gsm: it.gsm,
        qtyPerSet: it.qtyPerSet,
        hsnCodeId: it.hsnCodeId,
        accessoryOverrides: it.accessoryOverrides.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })),
        packagingCharges: it.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: p.ratePerPiece })),
        stitchingCostPerKgOverride: it.stitchingCostPerKgOverride,
        stitchingCostPerPieceOverride: it.stitchingCostPerPieceOverride,
        packingCostPerKgOverride: it.packingCostPerKgOverride,
      })),
    })),
  });

  return { line, allSegments, result };
}

// Recomputes every item in a quote line (Set) off current rates/overrides and writes the
// fresh cost breakup back to the DB. Shared by anything that changes a pricing input for
// an existing line: material overrides, and quote-level margin/commission/interest overrides.
type LiveLine = NonNullable<Awaited<ReturnType<typeof computeLineLive>>>;

async function saveLivePrice({ line, allSegments, result }: LiveLine) {
  await prisma.$transaction([
    ...allSegments.flatMap((seg, si) =>
      seg.items.map((item, ii) => {
        const computedItem = result.segments[si].items[ii];
        return prisma.quoteLineSegmentItem.update({
          where: { id: item.id },
          data: {
            pieceWeightGrams: computedItem.pieceWeightGrams,
            qtyKg: computedItem.qtyKg,
            costBreakupJson: JSON.stringify(computedItem.breakup),
            costInputsJson: JSON.stringify(computedItem.resolvedInputs),
          },
        });
      }),
    ),
    prisma.quoteLine.update({ where: { id: line.id }, data: { costBreakupJson: JSON.stringify({ ratePerSet: result.ratePerSet }) } }),
    markEdited(line.quoteId),
  ]);
}

async function recomputeLine(quoteLineId: number) {
  const live = await computeLineLive(quoteLineId);
  if (!live) return;
  await saveLivePrice(live);
  return live.result.warnings;
}

// Changes one pricing input and re-prices the lines it affects - all of it or none of it. Every
// line is priced before any price is written, so an input the costing can't work with (margin +
// commission of 100%, say) is put back and the quote is left exactly as it was.
async function changeAndReprice(
  opts: { quoteId: number; userId: number; lineIds: number[]; change: () => Promise<unknown>; undo: () => Promise<unknown> },
): Promise<{ ok: true; warnings: string[] } | { ok: false; error: string }> {
  const revisionId = await snapshotIfNeeded(opts.quoteId, opts.userId);
  await opts.change();
  const priced: LiveLine[] = [];
  try {
    for (const lineId of opts.lineIds) {
      const live = await computeLineLive(lineId);
      if (live) priced.push(live);
    }
  } catch (err: any) {
    await opts.undo();
    if (revisionId) await prisma.quoteRevision.delete({ where: { id: revisionId } });
    return { ok: false, error: err.message };
  }
  for (const live of priced) await saveLivePrice(live);
  return { ok: true, warnings: [...new Set(priced.flatMap((l) => l.result.warnings))] };
}

// Snapshots the quote's current pricing (every line's combined rate, plus the quote/line
// overrides driving it) right before a price-mutating action, but only once the customer
// has actually seen a price (APPROVED or SENT) - this is how negotiation rounds stay
// visible as history without needing a separate "start new round" step. A no-op on a
// DRAFT/PENDING_APPROVAL quote, since nothing has been quoted to the customer yet.
// Returns the new revision's id, so a change that then fails can take its snapshot back.
async function snapshotIfNeeded(quoteId: number, userId: number): Promise<number | null> {
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { lines: true } });
  if (!quote || quote.locked || !['APPROVED', 'SENT'].includes(quote.status)) return null;

  const snapshot = {
    quote: {
      marginPctOverride: quote.marginPctOverride,
      commissionPctOverride: quote.commissionPctOverride,
      wcInterestPctOverride: quote.wcInterestPctOverride,
      lcInterestPctOverride: quote.lcInterestPctOverride,
      currency: quote.currency,
    },
    lines: quote.lines.map((l) => ({
      lineId: l.id,
      color: l.color,
      qtySets: l.qtySets,
      targetPrice: l.targetPrice,
      marginPctOverride: l.marginPctOverride,
      ratePerSet: l.costBreakupJson ? (JSON.parse(l.costBreakupJson).ratePerSet ?? null) : null,
    })),
  };

  const last = await prisma.quoteRevision.findFirst({ where: { quoteId }, orderBy: { revisionNo: 'desc' } });
  const revision = await prisma.quoteRevision.create({
    data: { quoteId, revisionNo: (last?.revisionNo ?? 0) + 1, snapshotJson: JSON.stringify(snapshot), createdById: userId },
  });
  return revision.id;
}

const lineFull = {
  segments: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      product: { include: { accessories: { include: { accessoryType: true } } } },
      yarnComponents: { include: { rawMaterial: true } },
      materialOverrides: { include: { rawMaterial: true } },
      items: {
        include: {
          itemType: true,
          hsnCode: true,
          accessoryOverrides: { include: { accessoryType: true } },
          packagingCharges: true,
        },
      },
    },
  },
} as const;

// Whose quotes somebody sees is their "Quotes: view" right (lib/quoteAccess.ts); ?mine=true narrows it
// to the ones they own.
quotesRouter.get('/', requireRight('quotes.view'), async (req, res) => {
  const user = req.user!;
  const quotes = await prisma.quote.findMany({
    where: req.query.mine === 'true' ? ownedBy([user.userId]) : visibleQuotes(user),
    select: { ...quoteColumns, customer: true, createdBy: { select: ownerFields }, assignedTo: { select: ownerFields }, purchaseOrders, lines: { include: lineFull } },
    orderBy: { createdAt: 'desc' },
  });
  res.json(quotes.map((q) => ({ ...sanitizeQuoteTerms(q, user), owner: ownerOf(q), lines: q.lines.map((l) => sanitizeLine(l, user)) })));
});

// Who a quote can be assigned to: merchandisers who can work on it. Before /:id, which would otherwise
// take "assignees" for an id.
quotesRouter.get('/assignees', requireRight('quotes.assign'), async (_req, res) => {
  const people = (await loadPeople({ role: { in: [...MERCHANDISING_ROLES] } })).filter((p) => can(p, 'quotes.edit'));
  res.json(people.map((p) => ({ id: p.userId, name: p.name, role: p.role })).sort((a, b) => (a.name < b.name ? -1 : 1)));
});

// Dashboard notification counts - cheap counts only (no nested lines/segments/items).
quotesRouter.get('/counts', requireRight('quotes.approve'), async (req, res) => {
  const pendingApproval = await prisma.quote.count({ where: { AND: [visibleQuotes(req.user!), { status: 'PENDING_APPROVAL' }] } });
  res.json({ pendingApproval });
});

// --- Every route below that names a quote ---

type QuoteHead = Prisma.QuoteGetPayload<{ select: typeof quoteHead }>;
const quoteHead = { id: true, status: true, locked: true, createdById: true, assignedToId: true } satisfies Prisma.QuoteSelect;

// Nobody gets further with a quote they can't see, whatever else they may do.
quotesRouter.param('id', async (req, res, next, id: string) => {
  const user = req.user!;
  if (!can(user, 'quotes.view')) return res.status(403).json({ error: NOT_VISIBLE });
  const quote = await prisma.quote.findUnique({ where: { id: Number(id) }, select: quoteHead });
  if (!quote) return res.status(404).json({ error: 'Quote not found' });
  if (!sees(quote, user)) return res.status(403).json({ error: NOT_VISIBLE });
  res.locals.quote = quote;
  next();
});

// A quote its owner can still change: not yet submitted, or sent back for correction.
const OWNER_EDITABLE_STATUSES = ['DRAFT', 'RETURNED'];

/**
 * For routes that change the quote itself: its owner can until it is submitted. After that - and once it
 * is locked, when the negotiated price is meant to be final - and on anyone else's quote, it takes the
 * right to work on other people's quotes.
 */
function whileEditable(req: Request, res: Response, next: NextFunction) {
  const quote: QuoteHead = res.locals.quote;
  if (can(req.user!, 'quotes.others')) return next();
  if (ownerIdOf(quote) !== req.user!.userId) return res.status(403).json({ error: 'Not your quote' });
  if (quote.locked || !OWNER_EDITABLE_STATUSES.includes(quote.status)) return res.status(409).json({ error: `Quote is ${quote.status}, cannot be edited by the merchandiser anymore` });
  next();
}

/** For what the owner does with a quote after it is approved: mark it sent, add the order, record the outcome. */
function owner(req: Request, res: Response, next: NextFunction) {
  return mayHandle(res.locals.quote as QuoteHead, req.user!) ? next() : res.status(403).json({ error: 'Not your quote' });
}

const mayEdit = [requireRight('quotes.edit'), whileEditable];
const mayPrice = [requireRight('quotes.pricing'), whileEditable];
const mayFollowUp = [requireRight('quotes.edit'), owner];

quotesRouter.get('/:id', async (req, res) => {
  const quote = await prisma.quote.findUnique({
    where: { id: Number(req.params.id) },
    select: {
      ...quoteColumns,
      customer: true,
      createdBy: { select: ownerFields },
      assignedTo: { select: ownerFields },
      approvedBy: { select: { name: true } },
      lockedBy: { select: { name: true } },
      purchaseOrders,
      returns: { orderBy: { returnedAt: 'desc' }, include: { returnedBy: { select: { name: true } } } },
      lines: { include: lineFull },
    },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  res.json({ ...sanitizeQuoteTerms(quote, req.user!), owner: ownerOf(quote), lines: quote.lines.map((l) => sanitizeLine(l, req.user!)) });
});

// --- Cost-revision drift: diff each line's resolved master-data inputs (yarn rate, weaving
// cost, processing charge, FX rate, etc.) against what's stored, and let the accepted ones be
// selectively re-priced. Only for whoever can see costs, the same as
// sanitizeLine above - anyone else gets an inert empty response, mirroring how the item breakup itself
// is already hidden from them.
// Quotes still being worked on by their merchandiser - nothing here has been quoted to a
// customer, so it never counts as "pricing history" or toward reports.
const NOT_YET_QUOTED_STATUSES = ['DRAFT', 'RETURNED'];
const COST_CHECK_EXCLUDED_STATUSES = ['REJECTED', 'LOST_PRICE', 'LOST_MOQ', 'LOST_LEAD_TIME'];
const EMPTY_COST_CHECK = { hasChanged: false, currency: '', oldTotal: 0, newTotal: 0, deltaAbs: 0, deltaPct: 0, lines: [] as unknown[] };

quotesRouter.get('/:id/cost-check', async (req, res) => {
  if (!canSeeCosts(req.user!)) return res.json(EMPTY_COST_CHECK);

  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { lines: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  if (quote.locked || COST_CHECK_EXCLUDED_STATUSES.includes(quote.status)) {
    return res.json({ ...EMPTY_COST_CHECK, currency: quote.currency });
  }

  const currency = quote.currency;
  let oldTotal = 0;
  let newTotal = 0;
  const lineResults: {
    lineId: number;
    color: string;
    oldRate: number;
    newRate: number;
    segments: { segmentId: number; productCode: string; components: { key: string; label: string; unit: string; oldValue: number; newValue: number }[] }[];
  }[] = [];

  for (const line of quote.lines) {
    const live = await computeLineLive(line.id);
    if (!live) continue;
    const { allSegments, result } = live;

    const storedRate = line.costBreakupJson ? (JSON.parse(line.costBreakupJson).ratePerSet?.[currency] ?? 0) : 0;
    const liveRate = result.ratePerSet[currency] ?? 0;
    oldTotal += storedRate * line.qtySets;
    newTotal += liveRate * line.qtySets;

    const productIds = [...new Set(allSegments.map((s) => s.productId))];
    const products = await prisma.product.findMany({ where: { id: { in: productIds } } });
    const productById = new Map(products.map((p) => [p.id, p]));

    const segmentResults: typeof lineResults[number]['segments'] = [];
    for (let si = 0; si < allSegments.length; si++) {
      const dbSegment = allSegments[si];
      const freshItems = result.segments[si].items;
      // Segment/quote-level fields are identical across every item in a segment, so the first
      // item with a stored snapshot stands in as representative for the whole segment.
      const representativeIdx = dbSegment.items.findIndex((it) => it.costInputsJson);
      if (representativeIdx === -1) continue; // nothing stored yet to diff against
      const oldRi: ResolvedCostInputs = JSON.parse(dbSegment.items[representativeIdx].costInputsJson!);
      const newRi = freshItems[representativeIdx].resolvedInputs;

      const product = productById.get(dbSegment.productId);
      const isTraded = product != null && effectiveSourcingType(product.sourcingType, dbSegment.greigePricePerKg) !== 'MANUFACTURED';
      const components = COST_COMPONENT_KEYS.filter((k) => componentChanged(k, oldRi, newRi)).map((k) => ({
        key: k,
        // A traded product's "yarn" is the bought material - its rate is the purchase price.
        label: k === 'yarn' && isTraded ? 'Purchased material cost' : COMPONENT_LABELS[k],
        unit: COMPONENT_UNITS[k],
        oldValue: componentValue(k, oldRi, currency),
        newValue: componentValue(k, newRi, currency),
      }));
      if (components.length === 0) continue;

      segmentResults.push({ segmentId: dbSegment.id, productCode: product?.code ?? `#${dbSegment.productId}`, components });
    }

    if (segmentResults.length > 0) {
      lineResults.push({ lineId: line.id, color: line.color, oldRate: storedRate, newRate: liveRate, segments: segmentResults });
    }
  }

  const deltaAbs = newTotal - oldTotal;
  const deltaPct = oldTotal ? (deltaAbs / oldTotal) * 100 : 0;
  const hasChanged = lineResults.length > 0 && (oldTotal === 0 ? newTotal > 0.005 : Math.abs(deltaPct) >= 0.1);

  res.json({ hasChanged, currency, oldTotal, newTotal, deltaAbs, deltaPct, lines: lineResults });
});

// Lets whoever checks a quote see what this same customer was quoted before, for
// the same product(s) as this quote, right on the quote page - a quick reference for the
// approval decision instead of a separate report. For whoever can see costs, like the cost drift
// above: anyone else gets an empty array, never a leak of another quote's pricing.
const PRICING_HISTORY_LIMIT = 25;

quotesRouter.get('/:id/customer-pricing-history', async (req, res) => {
  if (!canSeeCosts(req.user!)) return res.json([]);

  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({
    where: { id: quoteId },
    include: { lines: { include: { segments: { select: { productId: true } } } } },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const productIds = [...new Set(quote.lines.flatMap((l) => l.segments.map((s) => s.productId)))];
  if (productIds.length === 0) return res.json([]);

  // Every segment yields at least one row (an item), so the 25 newest segments always cover the
  // 25 newest rows - keeps this query bounded however long the customer's history gets.
  const segments = await prisma.quoteLineSegment.findMany({
    where: {
      productId: { in: productIds },
      quoteLine: { quote: { customerId: quote.customerId, status: { notIn: NOT_YET_QUOTED_STATUSES }, id: { not: quoteId } } },
    },
    orderBy: [{ quoteLine: { quote: { createdAt: 'desc' } } }, { id: 'desc' }],
    take: PRICING_HISTORY_LIMIT,
    include: {
      product: { select: { code: true } },
      quoteLine: { include: { quote: { select: { quoteNo: true, currency: true, createdAt: true } } } },
      items: { include: { itemType: true } },
    },
  });

  const rows: {
    date: Date;
    quoteNo: string;
    articleRef: string | null;
    productCode: string;
    itemType: string;
    size: string;
    color: string;
    currency: string;
    ratePerKg: number | null;
    ratePerPiece: number | null;
  }[] = [];
  for (const seg of segments) {
    const q = seg.quoteLine.quote;
    for (const item of seg.items) {
      const b: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
      rows.push({
        date: q.createdAt,
        quoteNo: q.quoteNo,
        articleRef: seg.quoteLine.articleRef,
        productCode: seg.product.code,
        itemType: item.itemType.name,
        size: itemSizeText(item),
        color: seg.quoteLine.color,
        currency: q.currency,
        ratePerKg: b?.ratePerKg?.[q.currency] ?? null,
        ratePerPiece: b?.ratePerPiece?.[q.currency] ?? null,
      });
    }
  }
  res.json(rows.sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, PRICING_HISTORY_LIMIT));
});

// --- "What if we bought the greige?" - read-only what-if on one set that is made in-house.
// Nothing is saved. The quoted price stays exactly as it is; only the cost changes, so the answer is
// the margin the same quote would earn if the greige/woven fabric were bought at the price given.
// The outside route is costed by the same engine as a "Traded - semi-finished" product (see
// costing/sourcing.ts and costing/greigeScenario.ts). Cost data, so only for whoever can see costs.
const greigeScenarioSchema = z.object({
  prices: z
    .array(z.object({ segmentId: z.number().int().positive(), greigePricePerKg: z.number().positive('Enter a price above 0').max(100000, 'That price looks too high') }))
    .max(20)
    .default([]),
});

quotesRouter.post('/:id/lines/:lineId/greige-scenario', requireRight('quotes.costs'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const parsed = greigeScenarioSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const priceBySegment = new Map(parsed.data.prices.map((p) => [p.segmentId, p.greigePricePerKg]));

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { customer: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const line = await prisma.quoteLine.findFirst({
    where: { id: lineId, quoteId },
    include: {
      segments: {
        orderBy: { sortOrder: 'asc' },
        include: { product: true, items: { include: { itemType: true, accessoryOverrides: true, packagingCharges: true } } },
      },
    },
  });
  if (!line) return res.status(404).json({ error: 'Set not found' });

  // The same commercial terms the set is priced with.
  const marginPct = line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct;
  const commissionPct = quote.commissionPctOverride ?? quote.customer.commissionPct;
  const wcInterestPct = quote.wcInterestPctOverride ?? quote.customer.wcInterestPct;
  const lcInterestPct = quote.lcInterestPctOverride ?? quote.customer.lcInterestPct;
  const currency = quote.currency;

  type Fig = ReturnType<typeof figuresAtFixedPrice>;
  const zero = () => ({ revenue: 0, cost: 0, commission: 0, margin: 0, incentive: 0 });
  const totals = { internal: zero(), outside: zero(), kg: 0 };
  const add = (t: ReturnType<typeof zero>, f: Fig, kg: number) => {
    t.revenue += f.price * kg;
    t.cost += f.cost * kg;
    t.commission += f.commission * kg;
    t.margin += f.margin * kg;
    t.incentive += f.incentive * kg;
  };

  // A segment already switched to bought greige has stored inputs that are the BOUGHT variant, so
  // its in-house baseline is re-costed fresh (today's yarn rates and weaving cost) with the greige
  // price ignored. Only needed when at least one segment is switched.
  const anyApplied = line.segments.some((s) => s.greigePricePerKg != null);
  const baseline = anyApplied ? await computeLineLive(lineId, { ignoreGreige: true }) : null;

  const segmentsOut = [];
  let anyOutside = false;
  for (let segIdx = 0; segIdx < line.segments.length; segIdx++) {
    const seg = line.segments[segIdx];
    const product = seg.product;
    const isYarnDyed = product.colorMethod === 'YARN_DYED';
    const manufactured = product.sourcingType === 'MANUFACTURED';
    const segOut: {
      segmentId: number;
      productCode: string;
      productName: string | null;
      fabricLabel: string;
      applicable: boolean;
      reason: string | null;
      greigePricePerKg: number | null;
      appliedGreigePricePerKg: number | null;
      breakEvenGreigePricePerKg: number | null;
      items: unknown[];
    } = {
      segmentId: seg.id,
      productCode: product.code,
      productName: product.name,
      // A yarn-dyed product's fabric is woven from dyed yarn, so what would be bought is woven fabric.
      fabricLabel: isYarnDyed ? 'Woven fabric' : 'Greige fabric',
      applicable: manufactured,
      reason: manufactured ? null : 'This product is already bought in, so there is no in-house weaving to compare against.',
      // The price being compared: the one typed in, else the one this Set is already buying at.
      greigePricePerKg: priceBySegment.get(seg.id) ?? seg.greigePricePerKg ?? null,
      appliedGreigePricePerKg: seg.greigePricePerKg,
      breakEvenGreigePricePerKg: null,
      items: [],
    };
    if (!manufactured) {
      segmentsOut.push(segOut);
      continue;
    }

    const greigePrice = priceBySegment.get(seg.id) ?? seg.greigePricePerKg ?? undefined;
    for (let itemIdx = 0; itemIdx < seg.items.length; itemIdx++) {
      const dbItem = seg.items[itemIdx];
      if (!dbItem.costInputsJson || !dbItem.costBreakupJson) {
        segOut.items.push({ itemId: dbItem.id, itemTypeName: dbItem.itemType.name, available: false, reason: 'Priced before cost details were stored - open and re-save the set, then try again.' });
        continue;
      }
      const stored: CostingBreakup = JSON.parse(dbItem.costBreakupJson);
      // In-house inputs: as stored, unless the segment is switched to bought greige (see above).
      const ri: ResolvedCostInputs =
        seg.greigePricePerKg != null && baseline
          ? baseline.result.segments[segIdx].items[itemIdx].resolvedInputs
          : JSON.parse(dbItem.costInputsJson);
      const itemInput: ItemInput = {
        itemTypeId: dbItem.itemTypeId,
        lengthCm: dbItem.lengthCm,
        widthCm: dbItem.widthCm,
        fabricConsumptionSqm: dbItem.fabricConsumptionSqm,
        gsm: dbItem.gsm,
        qtyPerSet: dbItem.qtyPerSet,
        hsnCodeId: dbItem.hsnCodeId,
        accessoryOverrides: dbItem.accessoryOverrides.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })),
        packagingCharges: dbItem.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: p.ratePerPiece })),
        stitchingCostPerKgOverride: dbItem.stitchingCostPerKgOverride,
        stitchingCostPerPieceOverride: dbItem.stitchingCostPerPieceOverride,
        packingCostPerKgOverride: dbItem.packingCostPerKgOverride,
      };
      const terms = { marginPct, commissionPct, wcInterestPct, lcInterestPct };
      const build = (sourcingType: string, resolvedInputs: ResolvedCostInputs) =>
        buildComputedItemFromResolvedInputs({ itemInput, isYarnDyed, sourcingType, resolvedInputs, ...terms });

      // In-house, costed today with the terms above, against the price that was actually quoted.
      const internal = await build('MANUFACTURED', ri);
      const quotedPrice = stored.finalPricePerKgInr;
      const incentivePct = internal.breakup.totalIncentivePct ?? 0;
      const internalFig = figuresAtFixedPrice(internal.breakup, quotedPrice, commissionPct, incentivePct);

      // Break-even greige price: cost is a straight line in the price, so two probes pin it down.
      const probeCost = async (g: number) => (await build('TRADED_SEMI_FINISHED', greigeVariantInputs(ri, g))).breakup.subtotalBeforeMargin;
      const breakEven = solveBreakEven(100, await probeCost(100), 200, await probeCost(200), internal.breakup.subtotalBeforeMargin);
      segOut.breakEvenGreigePricePerKg = breakEven;

      let outsideFig: Fig | null = null;
      let sameMarginPricePerKg: number | null = null;
      let sameMarginRatePerPiece: number | null = null;
      if (greigePrice != null) {
        const o = await build('TRADED_SEMI_FINISHED', greigeVariantInputs(ri, greigePrice));
        outsideFig = figuresAtFixedPrice(o.breakup, quotedPrice, commissionPct, incentivePct);
        sameMarginPricePerKg = o.breakup.finalPricePerKgInr; // what it would have to be quoted at to keep the same margin %
        sameMarginRatePerPiece = o.breakup.ratePerPiece[currency] ?? null;
        anyOutside = true;
      }

      const kg = (dbItem.qtyKg ?? internal.qtyKg) * line.qtySets; // whole order, not one set
      totals.kg += kg;
      add(totals.internal, internalFig, kg);
      add(totals.outside, outsideFig ?? internalFig, kg); // a segment with no outside price stays as it is

      segOut.items.push({
        itemId: dbItem.id,
        available: true,
        itemTypeName: dbItem.itemType.name,
        widthCm: dbItem.widthCm,
        lengthCm: dbItem.lengthCm,
        gsm: dbItem.gsm,
        qtyPerSet: dbItem.qtyPerSet,
        pieceWeightGrams: internal.pieceWeightGrams,
        orderKg: kg,
        quotedRatePerPiece: stored.ratePerPiece?.[currency] ?? null,
        // true when margin/interest terms have changed since the price was set (the quoted price is still the one used)
        termsChangedSincePriced:
          Math.abs((seg.greigePricePerKg != null && sameMarginPricePerKg != null ? sameMarginPricePerKg : internal.breakup.finalPricePerKgInr) - quotedPrice) > 0.01,
        internal: internalFig,
        outside: outsideFig,
        sameMarginPricePerKg,
        sameMarginRatePerPiece,
      });
    }
    segmentsOut.push(segOut);
  }

  const pctOf = (m: number, r: number) => (r > 0 ? m / r : 0);
  const summarise = (t: ReturnType<typeof zero>) => ({
    ...t,
    marginPct: pctOf(t.margin, t.revenue),
    marginInclIncentive: t.margin + t.incentive,
    marginInclIncentivePct: pctOf(t.margin + t.incentive, t.revenue),
  });
  res.json({
    lineId,
    color: line.color,
    articleRef: line.articleRef,
    currency,
    qtySets: line.qtySets,
    terms: { marginPct, commissionPct, wcInterestPct, lcInterestPct },
    anyOutsidePrice: anyOutside,
    segments: segmentsOut,
    totals: totals.kg > 0 ? { orderKg: totals.kg, internal: summarise(totals.internal), outside: summarise(totals.outside) } : null,
  });
});

// The same comparison as a downloadable Excel workbook: the in-house cost sheet per item (live
// formulas) plus a comparison sheet next to it, with the purchase price as an input cell. Same
// audience as the what-if above. ?prices=<segmentId>:<price>,<segmentId>:<price>
quotesRouter.get('/:id/lines/:lineId/greige-scenario.xlsx', requireRight('quotes.costs'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, select: { quoteNo: true, createdById: true, assignedToId: true, lines: { select: { id: true } } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const priceBySegment = new Map<number, number>();
  for (const part of String(req.query.prices ?? '').split(',').filter(Boolean)) {
    const [segIdText, priceText] = part.split(':');
    const segId = Number(segIdText);
    const price = Number(priceText);
    if (!Number.isInteger(segId) || segId <= 0 || !Number.isFinite(price) || price <= 0 || price > 100000) {
      return res.status(400).json({ error: `Bad price "${part}" - expected <segmentId>:<price per kg>` });
    }
    priceBySegment.set(segId, price);
  }

  const built = await buildGreigeComparisonWorkbook(quoteId, lineId, priceBySegment);
  if (!built) return res.status(404).json({ error: 'Set not found' });
  if ('error' in built) return res.status(422).json({ error: built.error });

  const setNo = quote.lines.findIndex((l) => l.id === lineId) + 1;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${quote.quoteNo}-Set${setNo}-greige-comparison.xlsx"`);
  await built.wb.xlsx.write(res);
  res.end();
});

// --- Apply the greige decision to the Set - or take it back. Stores the purchase
// price on the segment; the segment is then costed as bought fabric (computeSet.ts) and the Set is
// re-priced at the SAME margin %, so the quoted price moves with the cost. The yarn recipe is left
// alone, which is what lets revert put the Set back exactly as it was. To hold the old price instead,
// use "Match target price" with it afterwards.
const greigeApplySchema = z.object({
  greigePricePerKg: z.number().positive('Enter a price above 0').max(100000, 'That price looks too high'),
});

async function loadSegmentForGreige(segmentId: number) {
  return prisma.quoteLineSegment.findUnique({
    where: { id: segmentId },
    include: { product: true, quoteLine: { include: { quote: true } } },
  });
}

quotesRouter.post('/:id/segments/:segmentId/greige', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const segmentId = Number(req.params.segmentId);
  const parsed = greigeApplySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  const segment = await loadSegmentForGreige(segmentId);
  if (!segment || segment.quoteLine.quoteId !== quoteId) return res.status(404).json({ error: 'Segment not found' });
  if (segment.product.sourcingType !== 'MANUFACTURED') {
    return res.status(422).json({ error: 'This product is already bought in, so there is no in-house weaving to replace.' });
  }
  const quoteLineId = segment.quoteLineId;
  const quote = segment.quoteLine.quote;
  const before = segment.quoteLine.costBreakupJson ? (JSON.parse(segment.quoteLine.costBreakupJson).ratePerSet ?? {}) : {};
  const previousPrice = segment.greigePricePerKg;

  await snapshotIfNeeded(quoteId, req.user!.userId);
  await prisma.quoteLineSegment.update({ where: { id: segmentId }, data: { greigePricePerKg: parsed.data.greigePricePerKg } });

  let warnings: string[] | undefined;
  try {
    warnings = await recomputeLine(quoteLineId);
  } catch (err: any) {
    // Nothing half-applied: put the previous decision back before reporting.
    await prisma.quoteLineSegment.update({ where: { id: segmentId }, data: { greigePricePerKg: previousPrice } });
    return res.status(422).json({ error: err.message });
  }

  await tellPurchase('Greige to be bought for a quote', `Quote #${quote.quoteNo}: ${segment.product.code} is now costed as bought fabric at Rs.${parsed.data.greigePricePerKg}/kg instead of being woven in-house.`);

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: quoteLineId }, include: lineFull });
  const after = updatedLine.costBreakupJson ? (JSON.parse(updatedLine.costBreakupJson).ratePerSet ?? {}) : {};
  res.json({ line: sanitizeLine(updatedLine, req.user!), warnings, ratePerSetBefore: before, ratePerSetAfter: after, currency: quote.currency });
});

quotesRouter.delete('/:id/segments/:segmentId/greige', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const segmentId = Number(req.params.segmentId);

  const segment = await loadSegmentForGreige(segmentId);
  if (!segment || segment.quoteLine.quoteId !== quoteId) return res.status(404).json({ error: 'Segment not found' });
  if (segment.greigePricePerKg == null) return res.status(409).json({ error: 'This product is not set to buy greige.' });
  const quoteLineId = segment.quoteLineId;
  const quote = segment.quoteLine.quote;
  const before = segment.quoteLine.costBreakupJson ? (JSON.parse(segment.quoteLine.costBreakupJson).ratePerSet ?? {}) : {};
  const previousPrice = segment.greigePricePerKg;

  await snapshotIfNeeded(quoteId, req.user!.userId);
  await prisma.quoteLineSegment.update({ where: { id: segmentId }, data: { greigePricePerKg: null } });

  let warnings: string[] | undefined;
  try {
    warnings = await recomputeLine(quoteLineId);
  } catch (err: any) {
    await prisma.quoteLineSegment.update({ where: { id: segmentId }, data: { greigePricePerKg: previousPrice } });
    return res.status(422).json({ error: err.message });
  }

  await tellPurchase('Greige purchase withdrawn from a quote', `Quote #${quote.quoteNo}: ${segment.product.code} is costed as woven in-house again (the Rs.${previousPrice}/kg greige purchase no longer applies).`);

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: quoteLineId }, include: lineFull });
  const after = updatedLine.costBreakupJson ? (JSON.parse(updatedLine.costBreakupJson).ratePerSet ?? {}) : {};
  res.json({ line: sanitizeLine(updatedLine, req.user!), warnings, ratePerSetBefore: before, ratePerSetAfter: after, currency: quote.currency });
});

const applyRevisedCostsSchema = z.object({
  accepted: z.array(z.object({ segmentId: z.number().int().positive(), keys: z.array(z.string()) })),
});

quotesRouter.post('/:id/apply-revised-costs', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = applyRevisedCostsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const acceptedBySegment = new Map(parsed.data.accepted.map((a) => [a.segmentId, new Set(a.keys)]));
  if (acceptedBySegment.size === 0) return res.json({ warnings: [] });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { customer: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const commissionPct = quote.commissionPctOverride ?? quote.customer.commissionPct;
  const wcInterestPct = quote.wcInterestPctOverride ?? quote.customer.wcInterestPct;
  const lcInterestPct = quote.lcInterestPctOverride ?? quote.customer.lcInterestPct;

  await snapshotIfNeeded(quoteId, req.user!.userId);

  const lines = await prisma.quoteLine.findMany({ where: { quoteId } });

  for (const line of lines) {
    const live = await computeLineLive(line.id);
    if (!live) continue;
    const { allSegments, result } = live;
    const marginPct = line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct;

    let anyTouched = false;
    const finalBreakups: CostingBreakup[][] = [];

    for (let si = 0; si < allSegments.length; si++) {
      const dbSegment = allSegments[si];
      const acceptedKeys = acceptedBySegment.get(dbSegment.id);
      const segmentBreakups: CostingBreakup[] = [];

      let isYarnDyed = false;
      let sourcingType = 'MANUFACTURED';
      if (acceptedKeys && acceptedKeys.size > 0) {
        const product = await prisma.product.findUnique({ where: { id: dbSegment.productId } });
        isYarnDyed = product?.colorMethod === 'YARN_DYED';
        sourcingType = effectiveSourcingType(product?.sourcingType, dbSegment.greigePricePerKg);
      }

      for (let ii = 0; ii < dbSegment.items.length; ii++) {
        const dbItem = dbSegment.items[ii];

        if (!acceptedKeys || acceptedKeys.size === 0 || !dbItem.costInputsJson) {
          segmentBreakups.push(dbItem.costBreakupJson ? JSON.parse(dbItem.costBreakupJson) : result.segments[si].items[ii].breakup);
          continue;
        }

        const oldRi: ResolvedCostInputs = JSON.parse(dbItem.costInputsJson);
        const newRi = result.segments[si].items[ii].resolvedInputs;
        const mergedRi = mergeResolvedInputs(oldRi, newRi, acceptedKeys);

        const itemInput: ItemInput = {
          itemTypeId: dbItem.itemTypeId,
          lengthCm: dbItem.lengthCm,
          widthCm: dbItem.widthCm,
          fabricConsumptionSqm: dbItem.fabricConsumptionSqm,
          gsm: dbItem.gsm,
          qtyPerSet: dbItem.qtyPerSet,
          hsnCodeId: dbItem.hsnCodeId,
          accessoryOverrides: dbItem.accessoryOverrides.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })),
          packagingCharges: dbItem.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: p.ratePerPiece })),
          stitchingCostPerKgOverride: dbItem.stitchingCostPerKgOverride,
          stitchingCostPerPieceOverride: dbItem.stitchingCostPerPieceOverride,
          packingCostPerKgOverride: dbItem.packingCostPerKgOverride,
        };

        const computedItem = await buildComputedItemFromResolvedInputs({
          itemInput,
          isYarnDyed,
          sourcingType,
          resolvedInputs: mergedRi,
          marginPct,
          commissionPct,
          wcInterestPct,
          lcInterestPct,
        });

        await prisma.quoteLineSegmentItem.update({
          where: { id: dbItem.id },
          data: {
            pieceWeightGrams: computedItem.pieceWeightGrams,
            qtyKg: computedItem.qtyKg,
            costBreakupJson: JSON.stringify(computedItem.breakup),
            costInputsJson: JSON.stringify(computedItem.resolvedInputs),
          },
        });

        segmentBreakups.push(computedItem.breakup);
        anyTouched = true;
      }
      finalBreakups.push(segmentBreakups);
    }

    if (!anyTouched) continue;

    const newLineRatePerSet: Record<string, number> = {};
    for (const currency of Object.keys(result.ratePerSet)) {
      let total = 0;
      for (let si = 0; si < finalBreakups.length; si++) {
        for (let ii = 0; ii < finalBreakups[si].length; ii++) {
          const qtyPerSet = allSegments[si].items[ii].qtyPerSet;
          total += (finalBreakups[si][ii].ratePerPiece[currency] ?? 0) * qtyPerSet;
        }
      }
      newLineRatePerSet[currency] = total;
    }

    await prisma.quoteLine.update({
      where: { id: line.id },
      data: { costBreakupJson: JSON.stringify({ ratePerSet: newLineRatePerSet }) },
    });
    await markEdited(quoteId);
  }

  res.json({ warnings: [] });
});

quotesRouter.get('/:id/xlsx', async (req, res) => {
  const quote = await prisma.quote.findUnique({
    where: { id: Number(req.params.id) },
    include: { customer: true, lines: { include: lineFull } },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const wb = buildPriceListWorkbook(quote);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${quote.quoteNo}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

quotesRouter.get('/:id/pdf', async (req, res) => {
  const quote = await prisma.quote.findUnique({
    where: { id: Number(req.params.id) },
    include: { customer: true, lines: { include: lineFull } },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${quote.quoteNo}.pdf"`);
  const doc = generateQuotePdf(quote);
  doc.pipe(res);
  doc.end();
});

// The full cost build-up as live Excel formulas, one sheet per
// item (mirrors "Price Working.xlsx") - this is the one export that exposes the
// underlying cost stack, so it needs the right to see costs, unlike the PDF and summary xlsx.
quotesRouter.get('/:id/xlsx-detailed', requireRight('quotes.costs'), async (req, res) => {
  const quote = await prisma.quote.findUnique({ where: { id: Number(req.params.id) }, select: { quoteNo: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const wb = await buildDetailedQuoteWorkbook(Number(req.params.id));
  if (!wb) return res.status(404).json({ error: 'Not found' });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${quote.quoteNo}-detailed.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// Re-upload a previously downloaded "Download Excel (with formulas)"
// cost sheet after editing it, applying any changed yarn prices, per-Set margin, and
// (if consistent across every sheet) quote-wide commission/WC/LC interest. Everything else
// in the sheet - the BOM chain, cost stack, final price formulas - is read-only and
// ignored; the server always recomputes the price fresh through the normal costing engine,
// so an edited formula cell or a reordered row can never feed a stale number back in.
quotesRouter.post('/:id/import-costsheet', ...mayPrice, upload.single('file'), async (req, res) => {
  const quoteId = Number(req.params.id);
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { customer: true, lines: { include: lineFull } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(req.file.buffer as any);
  } catch {
    return res.status(400).json({ error: 'Could not read this file as an Excel workbook' });
  }
  const parsedSheets = parseCostSheetWorkbook(wb);

  const freightSetting = await prisma.generalSetting.findUnique({ where: { key: 'freightExportPerKg' } });
  const masterFreightExportPerKg = freightSetting ? Number(freightSetting.value) : 0;

  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

  const warnings: string[] = [];
  const materialChanges: { segmentId: number; rawMaterialId: number; materialCode: string; price: number; sheetName: string }[] = [];
  const marginChanges = new Map<number, number>(); // lineId -> new marginPctOverride
  const processingChargeValues = new Map<number, Set<number>>(); // lineId -> values seen across its sheets
  const commissionValues = new Set<number>();
  const wcValues = new Set<number>();
  const lcValues = new Set<number>();
  const freightValues = new Set<number>();
  interface SegmentProcessBucket {
    weaving: Set<number>;
    firstVelour: Set<number>;
    secondVelour: Set<number>;
    transport: Set<number>;
  }
  const segmentProcessValues = new Map<number, SegmentProcessBucket>(); // segmentId -> values seen across its items
  interface ItemProcessUpdate {
    stitchingCostPerKgOverride?: number;
    stitchingCostPerPieceOverride?: number;
    packingCostPerKgOverride?: number;
  }
  const itemProcessChanges = new Map<number, ItemProcessUpdate>();
  const accessoryChanges: { itemId: number; accessoryTypeId: number; costPerPiece: number }[] = [];
  const packagingChanges: { packagingChargeId: number; ratePerPiece: number }[] = [];
  const affectedLineIds = new Set<number>();

  for (const sheet of parsedSheets) {
    if (sheet.quoteNoInSheet && sheet.quoteNoInSheet !== quote.quoteNo) {
      warnings.push(`Sheet "${sheet.sheetName}": belongs to quote ${sheet.quoteNoInSheet}, not this one (${quote.quoteNo}) - skipped.`);
      continue;
    }
    if (!sheet.setNo || sheet.setNo < 1 || sheet.setNo > quote.lines.length) {
      warnings.push(`Sheet "${sheet.sheetName}": can't tell which Set this belongs to - skipped.`);
      continue;
    }
    const line = quote.lines[sheet.setNo - 1];

    const candidates = line.segments.flatMap((seg) => seg.items.map((item) => ({ seg, item })));
    let matched = candidates.find(
      ({ item }) =>
        item.itemType.name === sheet.itemTypeNameFromSheetName &&
        item.lengthCm === sheet.lengthCm &&
        item.widthCm === sheet.widthCm &&
        item.gsm === sheet.gsm,
    );
    if (!matched) {
      matched = candidates.find(({ item }) => item.itemType.name === sheet.itemTypeNameFromSheetName);
      if (matched) warnings.push(`Sheet "${sheet.sheetName}": size doesn't match this item anymore - prices applied anyway, size left as-is.`);
    }
    if (!matched) {
      warnings.push(`Sheet "${sheet.sheetName}": couldn't match this to an item in Set #${sheet.setNo} - skipped.`);
      continue;
    }
    const { seg, item } = matched;
    affectedLineIds.add(line.id);

    // What this segment is costed as decides which cells the sheet shows as 0 (see
    // costing/sourcing.ts): those are not edits, so they must not be read back as overrides - a
    // Set switched to bought greige would otherwise get a 0 weaving override that survives a revert.
    const sheetSourcing = effectiveSourcingType(seg.product.sourcingType, seg.greigePricePerKg);
    const zeroed = sourcingOverrides(sheetSourcing) as Record<string, unknown>;

    for (const yarnRow of sheet.yarnRows) {
      if (yarnRow.materialCode === GREIGE_MATERIAL_LABEL) {
        warnings.push(`Sheet "${sheet.sheetName}": the bought greige price is changed from "Buy greige?" on the quote page, not through Excel - ignored.`);
        continue;
      }
      const component = seg.yarnComponents.find((c) => c.rawMaterial.code === yarnRow.materialCode);
      if (!component) {
        warnings.push(`Sheet "${sheet.sheetName}": material "${yarnRow.materialCode}" isn't part of this segment's recipe - ignored.`);
        continue;
      }
      const existingOverride = seg.materialOverrides.find((o) => o.rawMaterialId === component.rawMaterialId);
      const masterRate = existingOverride ? null : await resolveCurrentRate(component.rawMaterialId);
      const currentEffective = existingOverride?.overridePricePerKg ?? masterRate?.pricePerKg ?? null;
      if (currentEffective == null || Math.abs(currentEffective - yarnRow.pricePerKg) > 0.0001) {
        materialChanges.push({ segmentId: seg.id, rawMaterialId: component.rawMaterialId, materialCode: yarnRow.materialCode, price: yarnRow.pricePerKg, sheetName: sheet.sheetName });
      }
    }

    if (sheet.marginPct != null) {
      const currentMargin = line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct;
      if (Math.abs(currentMargin - sheet.marginPct) > 0.0001) marginChanges.set(line.id, sheet.marginPct);
    }
    if (sheet.commissionPct != null) commissionValues.add(round6(sheet.commissionPct));
    if (sheet.wcInterestPct != null) wcValues.add(round6(sheet.wcInterestPct));
    if (sheet.lcInterestPct != null) lcValues.add(round6(sheet.lcInterestPct));
    if (sheet.freightExportPerKg != null) freightValues.add(round6(sheet.freightExportPerKg));

    if (sheet.processingChargeRatePerKg != null && !('processingChargeRatePerKg' in zeroed)) {
      if (!processingChargeValues.has(line.id)) processingChargeValues.set(line.id, new Set());
      processingChargeValues.get(line.id)!.add(round6(sheet.processingChargeRatePerKg));
    }

    // Per-segment process costs are shared by every item in the segment - collect every
    // value seen, then resolve (or warn on conflict) once per segment after the loop.
    if (sheet.weavingSizingCostPerKg != null || sheet.firstVelourCharges != null || sheet.secondVelourCharges != null || sheet.transportLocalPerKg != null) {
      if (!segmentProcessValues.has(seg.id)) {
        segmentProcessValues.set(seg.id, { weaving: new Set(), firstVelour: new Set(), secondVelour: new Set(), transport: new Set() });
      }
      const bucket = segmentProcessValues.get(seg.id)!;
      if (sheet.weavingSizingCostPerKg != null && !('weavingSizingCostPerKg' in zeroed)) bucket.weaving.add(round6(sheet.weavingSizingCostPerKg));
      if (sheet.firstVelourCharges != null && !('firstVelourCharges' in zeroed)) bucket.firstVelour.add(round6(sheet.firstVelourCharges));
      if (sheet.secondVelourCharges != null && !('secondVelourCharges' in zeroed)) bucket.secondVelour.add(round6(sheet.secondVelourCharges));
      if (sheet.transportLocalPerKg != null) bucket.transport.add(round6(sheet.transportLocalPerKg));
    }

    const itemChange: ItemProcessUpdate = {};
    if (sheet.stitchingCostPerKg != null && !('stitchingCostPerKg' in zeroed)) {
      const current = item.stitchingCostPerKgOverride ?? item.itemType.stitchingCostPerKg;
      if (Math.abs(current - sheet.stitchingCostPerKg) > 0.0001) itemChange.stitchingCostPerKgOverride = sheet.stitchingCostPerKg;
    }
    if (sheet.packingCostPerKg != null && !('packingCostPerKg' in zeroed)) {
      const current = item.packingCostPerKgOverride ?? item.itemType.packingCostPerKg;
      if (Math.abs(current - sheet.packingCostPerKg) > 0.0001) itemChange.packingCostPerKgOverride = sheet.packingCostPerKg;
    }
    if (Object.keys(itemChange).length > 0) itemProcessChanges.set(item.id, itemChange);

    for (const row of sheet.accessoryRows) {
      const accessoryType = await prisma.accessoryType.findFirst({ where: { name: row.name } });
      if (accessoryType) {
        const existingOverride = item.accessoryOverrides.find((o) => o.accessoryTypeId === accessoryType.id);
        const productDefault = seg.product.accessories.find((a) => a.accessoryTypeId === accessoryType.id);
        const currentEffective = existingOverride?.costPerPiece ?? productDefault?.costPerPiece ?? null;
        if (currentEffective == null || Math.abs(currentEffective - row.costPerPiece) > 0.0001) {
          accessoryChanges.push({ itemId: item.id, accessoryTypeId: accessoryType.id, costPerPiece: row.costPerPiece });
        }
        continue;
      }
      const packagingCharge = item.packagingCharges.find((p) => p.description === row.name);
      if (packagingCharge) {
        if (Math.abs(packagingCharge.ratePerPiece - row.costPerPiece) > 0.0001) {
          packagingChanges.push({ packagingChargeId: packagingCharge.id, ratePerPiece: row.costPerPiece });
        }
        continue;
      }
      warnings.push(`Sheet "${sheet.sheetName}": accessory/packaging row "${row.name}" doesn't match anything on this item - add it from the quote screen first, then it can be corrected via Excel.`);
    }
  }

  // Quote-wide fields: compare against the EFFECTIVE current value (override if set, else
  // the customer/master default), never against raw override-is-null, so an unedited cell
  // (which always carries the effective value) never creates a spurious override.
  const quoteUpdate: { commissionPctOverride?: number; wcInterestPctOverride?: number; lcInterestPctOverride?: number; freightExportPerKgOverride?: number } = {};
  const currentCommission = quote.commissionPctOverride ?? quote.customer.commissionPct;
  const currentWc = quote.wcInterestPctOverride ?? quote.customer.wcInterestPct;
  const currentLc = quote.lcInterestPctOverride ?? quote.customer.lcInterestPct;
  const currentFreight = quote.freightExportPerKgOverride ?? masterFreightExportPerKg;
  if (commissionValues.size === 1) {
    const [v] = commissionValues;
    if (Math.abs(currentCommission - v) > 0.0001) quoteUpdate.commissionPctOverride = v;
  } else if (commissionValues.size > 1) {
    warnings.push('Commission % differs across sheets - left unchanged. Edit it from the Commercial terms panel instead.');
  }
  if (wcValues.size === 1) {
    const [v] = wcValues;
    if (Math.abs(currentWc - v) > 0.0001) quoteUpdate.wcInterestPctOverride = v;
  } else if (wcValues.size > 1) {
    warnings.push('W.C. Interest % differs across sheets - left unchanged.');
  }
  if (lcValues.size === 1) {
    const [v] = lcValues;
    if (Math.abs(currentLc - v) > 0.0001) quoteUpdate.lcInterestPctOverride = v;
  } else if (lcValues.size > 1) {
    warnings.push('LC Interest % differs across sheets - left unchanged.');
  }
  if (freightValues.size === 1) {
    const [v] = freightValues;
    if (Math.abs(currentFreight - v) > 0.0001) quoteUpdate.freightExportPerKgOverride = v;
  } else if (freightValues.size > 1) {
    warnings.push('Export freight / Kg differs across sheets - left unchanged.');
  }

  // Set-level: margin (already handled above) plus the processing-charge-by-color override,
  // which is shared by every segment/item within one Set.
  const lineUpdates = new Map<number, { marginPctOverride?: number; processingChargeRatePerKgOverride?: number }>();
  for (const [lineId, marginPct] of marginChanges) {
    lineUpdates.set(lineId, { ...(lineUpdates.get(lineId) ?? {}), marginPctOverride: marginPct });
  }
  for (const [lineId, values] of processingChargeValues) {
    const line = quote.lines.find((l) => l.id === lineId)!;
    if (values.size === 1) {
      const [v] = values;
      const processingCharge = await prisma.processingCharge.findFirst({ where: { color: line.color } });
      const currentEffective = line.processingChargeRatePerKgOverride ?? processingCharge?.ratePerKg ?? null;
      if (currentEffective == null || Math.abs(currentEffective - v) > 0.0001) {
        lineUpdates.set(lineId, { ...(lineUpdates.get(lineId) ?? {}), processingChargeRatePerKgOverride: v });
      }
    } else {
      warnings.push(`Set #${quote.lines.indexOf(line) + 1}: "Processing charge / Kg (color)" differs across its items - left unchanged.`);
    }
  }

  // Segment-level process costs
  const segmentUpdates = new Map<
    number,
    { weavingSizingCostPerKgOverride?: number; firstVelourChargesOverride?: number; secondVelourChargesOverride?: number; transportLocalPerKgOverride?: number }
  >();
  for (const [segmentId, bucket] of segmentProcessValues) {
    const seg = quote.lines.flatMap((l) => l.segments).find((s) => s.id === segmentId)!;
    const update: {
      weavingSizingCostPerKgOverride?: number;
      firstVelourChargesOverride?: number;
      secondVelourChargesOverride?: number;
      transportLocalPerKgOverride?: number;
    } = {};
    if (bucket.weaving.size === 1) {
      const [v] = bucket.weaving;
      const current = seg.weavingSizingCostPerKgOverride ?? seg.product.weavingSizingCostPerKg;
      if (Math.abs(current - v) > 0.0001) update.weavingSizingCostPerKgOverride = v;
    } else if (bucket.weaving.size > 1) {
      warnings.push(`${seg.product.code}: "Weaving + sizing cost / Kg" differs across its items - left unchanged.`);
    }
    if (bucket.firstVelour.size === 1) {
      const [v] = bucket.firstVelour;
      const current = seg.firstVelourChargesOverride ?? seg.product.firstVelourCharges;
      if (Math.abs(current - v) > 0.0001) update.firstVelourChargesOverride = v;
    } else if (bucket.firstVelour.size > 1) {
      warnings.push(`${seg.product.code}: "First velour charges / Kg" differs across its items - left unchanged.`);
    }
    if (bucket.secondVelour.size === 1) {
      const [v] = bucket.secondVelour;
      const current = seg.secondVelourChargesOverride ?? seg.product.secondVelourCharges;
      if (Math.abs(current - v) > 0.0001) update.secondVelourChargesOverride = v;
    } else if (bucket.secondVelour.size > 1) {
      warnings.push(`${seg.product.code}: "Second velour charges / Kg" differs across its items - left unchanged.`);
    }
    if (bucket.transport.size === 1) {
      const [v] = bucket.transport;
      const current = seg.transportLocalPerKgOverride ?? seg.product.transportLocalPerKg;
      if (Math.abs(current - v) > 0.0001) update.transportLocalPerKgOverride = v;
    } else if (bucket.transport.size > 1) {
      warnings.push(`${seg.product.code}: "Local transport / Kg" differs across its items - left unchanged.`);
    }
    if (Object.keys(update).length > 0) segmentUpdates.set(segmentId, update);
  }

  const processCostUpdateCount =
    segmentUpdates.size + itemProcessChanges.size + Array.from(lineUpdates.values()).filter((u) => u.processingChargeRatePerKgOverride != null).length;
  const accessoryUpdateCount = accessoryChanges.length + packagingChanges.length;

  const anyChanges =
    materialChanges.length > 0 ||
    lineUpdates.size > 0 ||
    Object.keys(quoteUpdate).length > 0 ||
    segmentUpdates.size > 0 ||
    itemProcessChanges.size > 0 ||
    accessoryChanges.length > 0 ||
    packagingChanges.length > 0;

  if (!anyChanges) {
    return res.json({ changed: false, warnings: warnings.length ? warnings : ['Nothing in this file differs from the current quote.'] });
  }

  // Checked before anything is saved: the costing can't price a set at 100% margin + commission.
  const newCommission = quoteUpdate.commissionPctOverride ?? currentCommission;
  for (const [i, line] of quote.lines.entries()) {
    const margin = lineUpdates.get(line.id)?.marginPctOverride ?? line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct;
    if (margin + newCommission >= 1) {
      return res.status(422).json({ error: `Set #${i + 1}: margin + commission in this file comes to ${((margin + newCommission) * 100).toFixed(1)}%, which can't be priced. Nothing was changed.` });
    }
  }

  await snapshotIfNeeded(quoteId, req.user!.userId);

  for (const change of materialChanges) {
    const existing = await prisma.quoteLineSegmentMaterialOverride.findFirst({
      where: { segmentId: change.segmentId, rawMaterialId: change.rawMaterialId },
    });
    if (existing) {
      await prisma.quoteLineSegmentMaterialOverride.update({
        where: { id: existing.id },
        data: { overridePricePerKg: change.price, reason: 'Updated via Excel cost sheet re-upload', setById: req.user!.userId },
      });
    } else {
      await prisma.quoteLineSegmentMaterialOverride.create({
        data: {
          segmentId: change.segmentId,
          rawMaterialId: change.rawMaterialId,
          overridePricePerKg: change.price,
          reason: 'Updated via Excel cost sheet re-upload',
          setById: req.user!.userId,
        },
      });
    }
  }
  for (const [lineId, data] of lineUpdates) {
    await prisma.quoteLine.update({ where: { id: lineId }, data });
  }
  if (Object.keys(quoteUpdate).length > 0) {
    await prisma.quote.update({ where: { id: quoteId }, data: quoteUpdate });
  }
  for (const [segmentId, data] of segmentUpdates) {
    await prisma.quoteLineSegment.update({ where: { id: segmentId }, data });
  }
  for (const [itemId, data] of itemProcessChanges) {
    await prisma.quoteLineSegmentItem.update({ where: { id: itemId }, data });
  }
  for (const change of accessoryChanges) {
    const existing = await prisma.quoteLineSegmentItemAccessory.findFirst({
      where: { itemId: change.itemId, accessoryTypeId: change.accessoryTypeId },
    });
    if (existing) {
      await prisma.quoteLineSegmentItemAccessory.update({ where: { id: existing.id }, data: { costPerPiece: change.costPerPiece } });
    } else {
      await prisma.quoteLineSegmentItemAccessory.create({
        data: { itemId: change.itemId, accessoryTypeId: change.accessoryTypeId, costPerPiece: change.costPerPiece },
      });
    }
  }
  for (const change of packagingChanges) {
    await prisma.quoteLineSegmentItemPackaging.update({ where: { id: change.packagingChargeId }, data: { ratePerPiece: change.ratePerPiece } });
  }

  // Commission, interest and export freight belong to the whole quote, so changing one re-prices every
  // set - including sets whose sheets were removed from the file.
  const lineIdsToReprice = Object.keys(quoteUpdate).length > 0 ? quote.lines.map((l) => l.id) : [...affectedLineIds];
  const recomputeWarnings: string[] = [];
  for (const lineId of lineIdsToReprice) {
    try {
      const w = await recomputeLine(lineId);
      if (w) recomputeWarnings.push(...w);
    } catch (err: any) {
      recomputeWarnings.push(`Set #${quote.lines.findIndex((l) => l.id === lineId) + 1} could not be re-priced and still shows its earlier price: ${err.message}`);
    }
  }

  res.json({
    changed: true,
    materialsUpdated: materialChanges.length,
    marginsUpdated: marginChanges.size,
    processCostsUpdated: processCostUpdateCount,
    accessoriesUpdated: accessoryUpdateCount,
    commercialTermsUpdated: Object.keys(quoteUpdate),
    warnings: [...warnings, ...recomputeWarnings],
  });
});

// Permanently remove a quote (cascades to its lines/segments/items).
quotesRouter.delete('/:id', requireRight('quotes.delete'), whileEditable, async (req, res) => {
  const quote = await prisma.quote.findUnique({ where: { id: Number(req.params.id) } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  // The buyer may be holding these, and they would go with the quote.
  const active = await prisma.proformaInvoice.findMany({ where: { quoteId: quote.id, status: 'ACTIVE' }, select: { piNo: true } });
  if (active.length) return res.status(409).json({ error: `This quote has proforma invoices in use (${active.map((p) => p.piNo).join(', ')}). Cancel them before deleting the quote.` });

  await prisma.quote.delete({ where: { id: quote.id } });
  res.status(204).send();
});

const createQuoteSchema = z.object({
  customerId: z.number().int().positive(),
  validityDate: z.string().optional(),
  customerEnquiryNo: z.string().optional(),
  // Needs the right to assign: whose quote it is from the start, instead of their own.
  assignToId: z.number().int().positive().optional(),
});

quotesRouter.post('/', requireRight('quotes.add'), async (req, res) => {
  const parsed = createQuoteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const customer = await prisma.customer.findUnique({ where: { id: parsed.data.customerId } });
  if (!customer) return res.status(404).json({ error: 'Customer not found' });

  let assignee: { id: number } | null = null;
  if (parsed.data.assignToId && parsed.data.assignToId !== req.user!.userId) {
    if (!can(req.user!, 'quotes.assign')) return res.status(403).json({ error: "Your rights don't include assigning a quote to someone else" });
    assignee = await findAssignee(parsed.data.assignToId);
    if (!assignee) return res.status(400).json({ error: NOT_ASSIGNABLE });
  }

  const quoteNo = `DRAFT-${Date.now()}`;
  const quote = await prisma.quote.create({
    data: {
      quoteNo,
      customerId: parsed.data.customerId,
      customerEnquiryNo: parsed.data.customerEnquiryNo || undefined,
      createdById: req.user!.userId,
      assignedToId: assignee?.id,
      // Domestic (India) customers are always billed in INR, enforced on the Customer record
      // itself (see customers.ts) - so this is simply the customer's currency, whatever it is.
      currency: customer.currency,
      validityDate: parsed.data.validityDate ? new Date(parsed.data.validityDate) : undefined,
      paymentTerms: customer.paymentTerms,
      freightTerms: customer.freightTerms,
    },
  });
  if (assignee) await notifyAssigned(quote, customer.name, assignee.id, req.user!.userId);
  res.status(201).json(quote);
});

// --- Handing a quote over ---
// Allowed at every stage, locked quotes included: it changes who looks after the quote, never its price.
const NOT_ASSIGNABLE = 'A quote can only be assigned to an active Merchandiser or Senior Merchandiser';

async function findAssignee(userId: number, createdById?: number) {
  const person = await loadPerson(userId);
  if (!person || !can(person, 'quotes.edit')) return null;
  // Back to whoever created it is always possible, so a Supervisor can undo assigning their own quote.
  const suits = (MERCHANDISING_ROLES as readonly string[]).includes(person.role) || userId === createdById;
  return suits ? { id: person.userId, name: person.name } : null;
}

async function notifyAssigned(quote: { quoteNo: string }, customerName: string, userId: number, byId: number) {
  const by = await prisma.user.findUnique({ where: { id: byId }, select: { name: true } });
  await notifyUser(userId, 'quoteAssigned', 'Quote assigned to you', `Quote #${quote.quoteNo} for ${customerName} was assigned to you by ${by?.name ?? 'a Supervisor'}.`);
}

const assignSchema = z.object({ userId: z.number().int().positive() });

quotesRouter.post('/:id/assign', requireRight('quotes.assign'), async (req, res) => {
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const quoteId = Number(req.params.id);
  const { userId } = parsed.data;

  const quote = await prisma.quote.findUnique({
    where: { id: quoteId },
    select: { quoteNo: true, createdById: true, assignedToId: true, customer: { select: { name: true } }, createdBy: { select: { ...ownerFields, active: true } }, assignedTo: { select: { ...ownerFields, active: true } } },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const before = ownerOf(quote);
  if (before.id === userId) return res.status(409).json({ error: `This quote is already with ${before.name}` });

  const target = await findAssignee(userId, quote.createdById);
  if (!target) return res.status(400).json({ error: NOT_ASSIGNABLE });

  await prisma.quote.update({ where: { id: quoteId }, data: { assignedToId: target.id === quote.createdById ? null : target.id }, select: { id: true } });

  const actorId = req.user!.userId;
  if (target.id !== actorId) await notifyAssigned(quote, quote.customer.name, target.id, actorId);
  if (before.id !== actorId && before.active) {
    await notifyUser(before.id, 'quoteAssigned', 'Quote handed over', `Quote #${quote.quoteNo} for ${quote.customer.name} is now with ${target.name}.`);
  }
  await emailOthers('quoteAssigned', 'Quote handed over', `Quote #${quote.quoteNo} for ${quote.customer.name} went from ${before.name} to ${target.name}.`);
  res.json({ owner: { id: target.id, name: target.name } });
});

// Full copy of an existing quote (new quote number, DRAFT status, current user as owner) - a
// quick way to start a repeat/variant order instead of rebuilding every Set/Segment/Item by
// hand. Every Set/Segment/Item/yarn-recipe/accessory/packaging-charge row is copied verbatim,
// including the stored cost breakup/resolved-inputs snapshot - so the cost-revision-drift
// banner can immediately show whether master rates have moved since the original was priced.
// Deliberately NOT copied, since these belong to the original negotiation instance rather than
// to "what was quoted": lock/CVN state, approval/submit/sent timestamps, the attached Purchase
// Order, the customer's enquiry number and validity date (a new enquiry needs its own), and any
// one-off Supervisor material-price overrides (QuoteLineSegmentMaterialOverride - these carry
// their own Purchase-notification workflow tied to the original negotiation).
quotesRouter.post('/:id/duplicate', requireRight('quotes.add'), async (req, res) => {
  const source = await prisma.quote.findUnique({
    where: { id: Number(req.params.id) },
    include: { lines: { include: lineFull } },
  });
  if (!source) return res.status(404).json({ error: 'Not found' });

  const duplicate = await prisma.quote.create({
    data: {
      quoteNo: `DRAFT-${Date.now()}`,
      customerId: source.customerId,
      createdById: req.user!.userId,
      currency: source.currency,
      paymentTerms: source.paymentTerms,
      freightTerms: source.freightTerms,
      incoterm: source.incoterm,
      containerCostTotal: source.containerCostTotal,
      marginPctOverride: source.marginPctOverride,
      commissionPctOverride: source.commissionPctOverride,
      wcInterestPctOverride: source.wcInterestPctOverride,
      lcInterestPctOverride: source.lcInterestPctOverride,
      freightExportPerKgOverride: source.freightExportPerKgOverride,
      lines: {
        create: source.lines.map((line) => ({
          color: line.color,
          articleRef: line.articleRef,
          qtySets: line.qtySets,
          targetPrice: line.targetPrice,
          marginPctOverride: line.marginPctOverride,
          processingChargeRatePerKgOverride: line.processingChargeRatePerKgOverride,
          costBreakupJson: line.costBreakupJson,
          segments: {
            create: line.segments.map((seg) => ({
              productId: seg.productId,
              sortOrder: seg.sortOrder,
              weavingSizingCostPerKgOverride: seg.weavingSizingCostPerKgOverride,
              firstVelourChargesOverride: seg.firstVelourChargesOverride,
              secondVelourChargesOverride: seg.secondVelourChargesOverride,
              transportLocalPerKgOverride: seg.transportLocalPerKgOverride,
              washingCostPerKgOverride: seg.washingCostPerKgOverride,
              greigePricePerKg: seg.greigePricePerKg,
              yarnComponents: {
                create: seg.yarnComponents.map((y) => ({
                  slot: y.slot,
                  rawMaterialId: y.rawMaterialId,
                  mixingPct: y.mixingPct,
                  dyeingCostPerKg: y.dyeingCostPerKg,
                  dyeVariant: y.dyeVariant,
                })),
              },
              items: {
                create: seg.items.map((item) => ({
                  itemTypeId: item.itemTypeId,
                  lengthCm: item.lengthCm,
                  widthCm: item.widthCm,
                  fabricConsumptionSqm: item.fabricConsumptionSqm,
                  gsm: item.gsm,
                  qtyPerSet: item.qtyPerSet,
                  hsnCodeId: item.hsnCodeId,
                  stitchingCostPerKgOverride: item.stitchingCostPerKgOverride,
                  stitchingCostPerPieceOverride: item.stitchingCostPerPieceOverride,
                  packingCostPerKgOverride: item.packingCostPerKgOverride,
                  pieceWeightGrams: item.pieceWeightGrams,
                  qtyKg: item.qtyKg,
                  costBreakupJson: item.costBreakupJson,
                  costInputsJson: item.costInputsJson,
                  accessoryOverrides: item.accessoryOverrides.length
                    ? { create: item.accessoryOverrides.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })) }
                    : undefined,
                  packagingCharges: item.packagingCharges.length
                    ? { create: item.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: p.ratePerPiece })) }
                    : undefined,
                })),
              },
            })),
          },
        })),
      },
    },
  });

  res.status(201).json(duplicate);
});

async function loadMasterDataContext(includeCustomers: boolean): Promise<MasterDataContext> {
  const [customers, products, rawMaterials, itemTypes, hsnCodes] = await Promise.all([
    includeCustomers ? prisma.customer.findMany({ where: { active: true }, select: { id: true, name: true } }) : Promise.resolve(undefined),
    prisma.product.findMany({ where: { active: true }, select: { id: true, code: true, name: true } }),
    prisma.rawMaterial.findMany({ where: { active: true }, select: { id: true, code: true, description: true } }),
    prisma.itemType.findMany({ where: { active: true }, select: { id: true, name: true } }),
    prisma.hsnCode.findMany({ where: { active: true }, select: { id: true, hsCode: true, description: true } }),
  ]);
  return { customers, products, rawMaterials, itemTypes, hsnCodes };
}

// AI-assisted extraction: reads an uploaded screenshot/Excel/CSV file or pasted email text and
// proposes a best-effort quote draft (customer/product/yarn/item matches against existing
// master data, or a raw guess when nothing matches confidently). This never touches the
// database - the file is processed in memory and discarded. The frontend pre-fills the normal
// quote line form with the result for the merchandiser to review and correct before anything is
// saved through the existing POST /:id/lines -> computeSet() path.
quotesRouter.post('/ai-extract', requireAny('quotes.add', 'quotes.edit'), upload.single('file'), async (req, res) => {
  const emailText = typeof req.body.emailText === 'string' ? req.body.emailText.trim() : '';
  if (!req.file && !emailText) return res.status(400).json({ error: 'Upload a file or paste some text to extract from' });

  const quoteId = req.body.quoteId ? Number(req.body.quoteId) : undefined;
  const master = await loadMasterDataContext(!quoteId);

  let input: Parameters<typeof extractQuoteFromInput>[0];
  if (req.file) {
    if (req.file.mimetype.startsWith('image/')) {
      input = { kind: 'image', base64: req.file.buffer.toString('base64'), mediaType: req.file.mimetype };
    } else if (/\.csv$/i.test(req.file.originalname)) {
      input = { kind: 'text', text: req.file.buffer.toString('utf-8'), sourceLabel: 'uploaded spreadsheet' };
    } else if (/sheet|excel/.test(req.file.mimetype) || /\.(xlsx|xls)$/i.test(req.file.originalname)) {
      input = { kind: 'text', text: await dumpWorkbookAsText(req.file.buffer), sourceLabel: 'uploaded spreadsheet' };
    } else {
      return res.status(400).json({ error: 'Unsupported file type - upload an image or an Excel/CSV file' });
    }
  } else {
    input = { kind: 'text', text: emailText, sourceLabel: 'pasted email/WhatsApp text' };
  }

  try {
    const result = await extractQuoteFromInput(input, master);
    res.json(result);
  } catch (err) {
    if (err instanceof AiExtractNotConfiguredError) {
      return res.status(503).json({ error: "AI extraction isn't configured - contact your administrator (ANTHROPIC_API_KEY missing)." });
    }
    if (err instanceof Anthropic.RateLimitError) return res.status(429).json({ error: 'AI service is busy - try again in a moment.' });
    if (err instanceof Anthropic.APIConnectionError) return res.status(504).json({ error: 'AI service timed out - try again, or enter the quote manually.' });
    if (err instanceof Anthropic.AuthenticationError) {
      console.error('[aiExtract] invalid ANTHROPIC_API_KEY', err);
      return res.status(500).json({ error: 'AI extraction is misconfigured - contact your administrator.' });
    }
    if (err instanceof Anthropic.APIError) return res.status(502).json({ error: 'AI extraction failed - try again, or enter the quote manually.' });
    console.error('[aiExtract]', err);
    return res.status(422).json({ error: "AI couldn't produce a usable extraction from this input - try a clearer file, or enter the quote manually." });
  }
});

// Edit quote metadata. customerEnquiryNo/validityDate are purely informational;
// freightTerms/incoterm/containerCostTotal drive the landed-price freight allocation (see
// freightAllocation.ts).
const detailsSchema = z.object({
  customerEnquiryNo: z.string().nullable().optional(),
  validityDate: z.string().nullable().optional(),
  freightTerms: z.string().nullable().optional(),
  incoterm: z.enum(['FOB', 'CFR', 'CIF', 'DOOR_DELIVERY']).nullable().optional(),
  containerCostTotal: z.number().nonnegative().nullable().optional(),
});

quotesRouter.put('/:id/details', ...mayEdit, async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = detailsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const quote = await prisma.quote.update({
    where: { id: quoteId },
    data: {
      customerEnquiryNo: parsed.data.customerEnquiryNo === undefined ? undefined : parsed.data.customerEnquiryNo || null,
      validityDate: parsed.data.validityDate === undefined ? undefined : parsed.data.validityDate ? new Date(parsed.data.validityDate) : null,
      freightTerms: parsed.data.freightTerms === undefined ? undefined : parsed.data.freightTerms || null,
      incoterm: parsed.data.incoterm === undefined ? undefined : parsed.data.incoterm,
      containerCostTotal: parsed.data.containerCostTotal === undefined ? undefined : parsed.data.containerCostTotal,
    },
  });
  res.json(quote);
});

const itemAccessoryOverrideSchema = z.object({ accessoryTypeId: z.number().int().positive(), costPerPiece: z.number().nonnegative() });
const itemPackagingChargeSchema = z.object({ description: z.string().min(1), ratePerPiece: z.number().nonnegative() });

const itemSchema = z.object({
  itemTypeId: z.number().int().positive(),
  // Flat items (towels): both required, L x W x GSM drives piece weight. Garment items
  // (bathrobes): left at 0 (sentinel), fabricConsumptionSqm drives piece weight instead -
  // see schema.prisma.
  lengthCm: z.number().nonnegative().default(0),
  widthCm: z.number().nonnegative().default(0),
  fabricConsumptionSqm: z.number().positive().optional(),
  gsm: z.number().positive(),
  qtyPerSet: z.number().int().positive(),
  hsnCodeId: z.number().int().positive().nullable().optional(),
  accessoryOverrides: z.array(itemAccessoryOverrideSchema).optional(),
  packagingCharges: z.array(itemPackagingChargeSchema).optional(),
});

const segmentYarnSchema = z.object({
  slot: z.string().min(1),
  rawMaterialId: z.number().int().positive(),
  mixingPct: z.number().positive(),
  // Yarn-dyed only: cost/kg to dye this slot - see schema.prisma.
  dyeingCostPerKg: z.number().nonnegative().optional(),
  // Yarn-dyed only: dye batch/shade label when this slot has multiple rows - see schema.prisma.
  dyeVariant: z.string().trim().min(1).optional().nullable(),
});

const segmentSchema = z.object({
  productId: z.number().int().positive(),
  yarnComponents: z.array(segmentYarnSchema).min(1),
  items: z.array(itemSchema).min(1),
});

const lineSchema = z.object({
  color: z.string().min(1),
  articleRef: z.string().trim().min(1).optional().nullable(),
  qtySets: z.number().int().positive(),
  targetPrice: z.number().positive().nullable().optional(),
  segments: z.array(segmentSchema).min(1),
});

function buildSegmentsCreateInput(segments: Awaited<ReturnType<typeof computeSet>>['segments']) {
  return segments.map((seg, i) => ({
    productId: seg.productId,
    sortOrder: i,
    greigePricePerKg: seg.greigePricePerKg ?? undefined,
    weavingSizingCostPerKgOverride: seg.kept?.weavingSizingCostPerKgOverride,
    firstVelourChargesOverride: seg.kept?.firstVelourChargesOverride,
    secondVelourChargesOverride: seg.kept?.secondVelourChargesOverride,
    transportLocalPerKgOverride: seg.kept?.transportLocalPerKgOverride,
    washingCostPerKgOverride: seg.kept?.washingCostPerKgOverride,
    materialOverrides: seg.kept?.materialOverrides.length ? { create: seg.kept.materialOverrides } : undefined,
    yarnComponents: { create: seg.yarnComponents },
    items: {
      create: seg.items.map((item) => ({
        itemTypeId: item.itemTypeId,
        lengthCm: item.lengthCm,
        widthCm: item.widthCm,
        fabricConsumptionSqm: item.fabricConsumptionSqm ?? undefined,
        gsm: item.gsm,
        qtyPerSet: item.qtyPerSet,
        hsnCodeId: item.hsnCodeId ?? undefined,
        stitchingCostPerKgOverride: item.stitchingCostPerKgOverride,
        stitchingCostPerPieceOverride: item.stitchingCostPerPieceOverride,
        packingCostPerKgOverride: item.packingCostPerKgOverride,
        pieceWeightGrams: item.pieceWeightGrams,
        qtyKg: item.qtyKg,
        costBreakupJson: JSON.stringify(item.breakup),
        costInputsJson: JSON.stringify(item.resolvedInputs),
        accessoryOverrides: item.accessoryOverrides?.length ? { create: item.accessoryOverrides } : undefined,
        packagingCharges: item.packagingCharges?.length ? { create: item.packagingCharges } : undefined,
      })),
    },
  }));
}

quotesRouter.post('/:id/lines', ...mayEdit, async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = lineSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  try {
    const result = await computeSet({ quoteId, color: parsed.data.color, qtySets: parsed.data.qtySets, segments: parsed.data.segments as SegmentInput[] });

    const line = await prisma.quoteLine.create({
      data: {
        quoteId,
        color: parsed.data.color,
        articleRef: parsed.data.articleRef ?? undefined,
        qtySets: parsed.data.qtySets,
        targetPrice: parsed.data.targetPrice ?? null,
        costBreakupJson: JSON.stringify({ ratePerSet: result.ratePerSet }),
        segments: { create: buildSegmentsCreateInput(result.segments) },
      },
      include: lineFull,
    });
    await markEdited(quoteId);

    res.status(201).json({ line: sanitizeLine(line, req.user!), warnings: result.warnings });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

quotesRouter.put('/:id/lines/:lineId', ...mayEdit, async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const parsed = lineSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const existing = await prisma.quoteLine.findUnique({
    where: { id: lineId },
    include: { segments: { orderBy: { sortOrder: 'asc' }, include: { items: { include: { accessoryOverrides: true } } } } },
  });
  if (!existing || existing.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });

  try {
    // What a Supervisor set on this Set's segments and items (yarn prices, process costs, accessory
    // costs) isn't on the edit form, so it is carried onto the edited rows - see costing/carryOver.ts.
    // Segment-level values are picked up inside computeSet, which still sees the old segments on file.
    const segments = (parsed.data.segments as SegmentInput[]).map((seg, i) => ({
      ...seg,
      items: carryItemOverrides(seg.items, matchSegment(existing.segments, i, seg.productId)?.items ?? []),
    }));
    const result = await computeSet({ quoteId, color: parsed.data.color, qtySets: parsed.data.qtySets, segments, quoteLineId: lineId });

    // Only now that the new version is known to price: keep the old price as a revision, then swap the
    // rows in one step so a failure can never leave the set without its segments.
    await snapshotIfNeeded(quoteId, req.user!.userId);
    const line = await prisma.quoteLine.update({
      where: { id: lineId },
      data: {
        color: parsed.data.color,
        articleRef: parsed.data.articleRef ?? null,
        qtySets: parsed.data.qtySets,
        targetPrice: parsed.data.targetPrice ?? null,
        costBreakupJson: JSON.stringify({ ratePerSet: result.ratePerSet }),
        segments: { deleteMany: {}, create: buildSegmentsCreateInput(result.segments) },
      },
      include: lineFull,
    });
    await markEdited(quoteId);

    res.json({ line: sanitizeLine(line, req.user!), warnings: result.warnings });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

quotesRouter.delete('/:id/lines/:lineId', ...mayEdit, async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const line = await prisma.quoteLine.findUnique({ where: { id: lineId }, select: { quoteId: true } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });

  await snapshotIfNeeded(quoteId, req.user!.userId);

  await prisma.quoteLine.delete({ where: { id: lineId } });
  await markEdited(quoteId);
  res.status(204).send();
});

// Saves this line's segments/yarn/items/accessories/packaging as a named, reusable
// template tied to the quote's customer - no pricing is copied, since applying the
// template later recomputes it fresh off current rates and customer terms.
const saveAsTemplateSchema = z.object({ name: z.string().min(1) });

type LineWithSegmentsForTemplate = {
  color: string;
  articleRef: string | null;
  qtySets: number;
  segments: {
    productId: number;
    sortOrder: number;
    yarnComponents: { slot: string; rawMaterialId: number; mixingPct: number; dyeingCostPerKg: number; dyeVariant: string | null }[];
    items: {
      itemTypeId: number;
      lengthCm: number;
      widthCm: number;
      fabricConsumptionSqm: number | null;
      gsm: number;
      qtyPerSet: number;
      accessoryOverrides: { accessoryTypeId: number; costPerPiece: number }[];
      packagingCharges: { description: string; ratePerPiece: number }[];
    }[];
  }[];
};

function segmentsCreateInputForTemplate(line: LineWithSegmentsForTemplate) {
  return line.segments.map((seg, i) => ({
    productId: seg.productId,
    sortOrder: i,
    yarnComponents: {
      create: seg.yarnComponents.map((y) => ({ slot: y.slot, rawMaterialId: y.rawMaterialId, mixingPct: y.mixingPct, dyeingCostPerKg: y.dyeingCostPerKg, dyeVariant: y.dyeVariant })),
    },
    items: {
      create: seg.items.map((item) => ({
        itemTypeId: item.itemTypeId,
        lengthCm: item.lengthCm,
        widthCm: item.widthCm,
        fabricConsumptionSqm: item.fabricConsumptionSqm,
        gsm: item.gsm,
        qtyPerSet: item.qtyPerSet,
        accessoryOverrides: item.accessoryOverrides.length
          ? { create: item.accessoryOverrides.map((a) => ({ accessoryTypeId: a.accessoryTypeId, costPerPiece: a.costPerPiece })) }
          : undefined,
        packagingCharges: item.packagingCharges.length
          ? { create: item.packagingCharges.map((p) => ({ description: p.description, ratePerPiece: p.ratePerPiece })) }
          : undefined,
      })),
    },
  }));
}

async function createTemplateFromLine(line: LineWithSegmentsForTemplate, customerId: number, name: string, createdById: number) {
  return prisma.quoteTemplate.create({
    data: {
      customerId,
      name,
      color: line.color,
      articleRef: line.articleRef,
      qtySets: line.qtySets,
      createdById,
      segments: { create: segmentsCreateInputForTemplate(line) },
    },
  });
}

// Replaces an existing template's whole recipe in place (same id, so it keeps showing up in
// the same spot in "Load from template") - this is how a template's content gets "edited":
// build the line correctly in a live quote, then overwrite the saved template with it.
async function overwriteTemplateFromLine(templateId: number, line: LineWithSegmentsForTemplate) {
  await prisma.quoteTemplateSegment.deleteMany({ where: { templateId } });
  return prisma.quoteTemplate.update({
    where: { id: templateId },
    data: {
      color: line.color,
      articleRef: line.articleRef,
      qtySets: line.qtySets,
      segments: { create: segmentsCreateInputForTemplate(line) },
    },
  });
}

quotesRouter.post('/:id/lines/:lineId/save-as-template', requireRight('templates.add'), async (req, res) => {
  const parsed = saveAsTemplateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const overwrite = req.body?.overwrite === true;

  const lineId = Number(req.params.lineId);
  const line = await prisma.quoteLine.findUnique({
    where: { id: lineId },
    include: {
      quote: { select: { customerId: true, createdById: true, assignedToId: true } },
      segments: {
        orderBy: { sortOrder: 'asc' },
        include: {
          yarnComponents: true,
          items: { include: { accessoryOverrides: true, packagingCharges: true } },
        },
      },
    },
  });
  if (!line || line.quoteId !== Number(req.params.id)) return res.status(404).json({ error: 'Line not found' });

  const existing = await prisma.quoteTemplate.findFirst({ where: { customerId: line.quote.customerId, name: parsed.data.name } });
  if (existing && !overwrite) {
    return res.status(409).json({
      error: `A template named "${parsed.data.name}" already exists for this customer`,
      existingTemplateId: existing.id,
    });
  }
  if (existing && !can(req.user!, 'templates.edit')) return res.status(403).json({ error: `Your rights don't include changing the template "${existing.name}". Save this one under another name.` });

  const template = existing
    ? await overwriteTemplateFromLine(existing.id, line)
    : await createTemplateFromLine(line, line.quote.customerId, parsed.data.name, req.user!.userId);

  res.status(existing ? 200 : 201).json(template);
});

// Saves every current line in this quote as a named, reusable group of templates (one
// underlying QuoteTemplate per Set, auto-named "<group name> - Set N") - a repeat order's
// whole recipe, not just one Set. Applying the group later re-creates every line fresh,
// same as applying a single template.
const saveAsTemplateGroupSchema = z.object({ name: z.string().min(1) });

quotesRouter.post('/:id/save-as-template-group', requireRight('templates.add'), async (req, res) => {
  const parsed = saveAsTemplateGroupSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const quote = await prisma.quote.findUnique({
    where: { id: Number(req.params.id) },
    include: {
      lines: {
        include: {
          segments: {
            orderBy: { sortOrder: 'asc' },
            include: {
              yarnComponents: true,
              items: { include: { accessoryOverrides: true, packagingCharges: true } },
            },
          },
        },
      },
    },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.lines.length === 0) return res.status(400).json({ error: 'This quote has no sets to save yet' });

  const overwrite = req.body?.overwrite === true;
  const existingGroup = await prisma.quoteTemplateGroup.findFirst({
    where: { customerId: quote.customerId, name: parsed.data.name },
    include: { members: { orderBy: { sortOrder: 'asc' } } },
  });
  if (existingGroup && !overwrite) {
    return res.status(409).json({
      error: `A recipe named "${parsed.data.name}" already exists for this customer`,
      existingGroupId: existingGroup.id,
    });
  }
  if (existingGroup && !can(req.user!, 'templates.edit')) return res.status(403).json({ error: `Your rights don't include changing the recipe "${existingGroup.name}". Save this one under another name.` });

  if (existingGroup) {
    // Overwrite in place: update each existing member template's recipe from the
    // corresponding (same-position) current quote line, add new member templates if this
    // quote now has more sets than the saved group did, and drop any extra old ones if it
    // has fewer - so the group always ends up matching exactly what's in the quote now.
    for (let i = 0; i < quote.lines.length; i++) {
      const member = existingGroup.members[i];
      if (member) {
        await overwriteTemplateFromLine(member.templateId, quote.lines[i]);
      } else {
        const template = await createTemplateFromLine(quote.lines[i], quote.customerId, `${parsed.data.name} - Set ${i + 1}`, req.user!.userId);
        await prisma.quoteTemplateGroupMember.create({ data: { groupId: existingGroup.id, templateId: template.id, sortOrder: i } });
      }
    }
    if (existingGroup.members.length > quote.lines.length) {
      const extra = existingGroup.members.slice(quote.lines.length);
      await prisma.quoteTemplate.deleteMany({ where: { id: { in: extra.map((m) => m.templateId) } } });
    }
    const group = await prisma.quoteTemplateGroup.findUniqueOrThrow({ where: { id: existingGroup.id } });
    return res.status(200).json(group);
  }

  const memberTemplates = [];
  for (let i = 0; i < quote.lines.length; i++) {
    const template = await createTemplateFromLine(quote.lines[i], quote.customerId, `${parsed.data.name} - Set ${i + 1}`, req.user!.userId);
    memberTemplates.push(template);
  }

  const group = await prisma.quoteTemplateGroup.create({
    data: {
      customerId: quote.customerId,
      name: parsed.data.name,
      createdById: req.user!.userId,
      members: { create: memberTemplates.map((t, i) => ({ templateId: t.id, sortOrder: i })) },
    },
  });

  res.status(201).json(group);
});

// Override one raw material's price for a specific quote-line SEGMENT
// (one-off, notifies Purchase). All items in that segment recost off the new price,
// and the Set's combined rate is recomputed too.
const overrideSchema = z.object({ rawMaterialId: z.number().int().positive(), overridePricePerKg: z.number().positive(), reason: z.string().optional() });

quotesRouter.post('/:id/segments/:segmentId/material-override', ...mayPrice, async (req, res) => {
  const segmentId = Number(req.params.segmentId);
  const parsed = overrideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const segment = await prisma.quoteLineSegment.findUnique({
    where: { id: segmentId },
    include: { quoteLine: { include: { quote: true } } },
  });
  if (!segment || segment.quoteLine.quoteId !== Number(req.params.id)) return res.status(404).json({ error: 'Segment not found' });

  const material = await prisma.rawMaterial.findUnique({ where: { id: parsed.data.rawMaterialId } });
  if (!material) return res.status(404).json({ error: 'Raw material not found' });

  const existingOverride = await prisma.quoteLineSegmentMaterialOverride.findFirst({
    where: { segmentId, rawMaterialId: parsed.data.rawMaterialId },
  });
  const values = { overridePricePerKg: parsed.data.overridePricePerKg, reason: parsed.data.reason ?? null, setById: req.user!.userId };
  let createdId: number | null = null;

  // Re-prices the whole Set - the override affects every item in this segment, and the
  // combined set rate depends on every segment.
  const quoteLineId = segment.quoteLine.id;
  const priced = await changeAndReprice({
    quoteId: segment.quoteLine.quoteId,
    userId: req.user!.userId,
    lineIds: [quoteLineId],
    change: async () => {
      if (existingOverride) await prisma.quoteLineSegmentMaterialOverride.update({ where: { id: existingOverride.id }, data: values });
      else createdId = (await prisma.quoteLineSegmentMaterialOverride.create({ data: { segmentId, rawMaterialId: parsed.data.rawMaterialId, ...values } })).id;
    },
    undo: async () => {
      if (existingOverride) {
        const { overridePricePerKg, reason, setById } = existingOverride;
        await prisma.quoteLineSegmentMaterialOverride.update({ where: { id: existingOverride.id }, data: { overridePricePerKg, reason, setById } });
      } else if (createdId) await prisma.quoteLineSegmentMaterialOverride.delete({ where: { id: createdId } });
    },
  });
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  await tellPurchase(
    'Price override used on a quote',
    `Quote #${segment.quoteLine.quote.quoteNo}: supervisor overrode "${material.code}" to Rs.${parsed.data.overridePricePerKg}/kg for this quote only.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`,
  );

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: quoteLineId }, include: lineFull });

  res.json({ line: sanitizeLine(updatedLine, req.user!), warnings });
});

// Override the customer's margin/commission/WC-interest/LC-interest terms for
// this quote only (never touches the Customer record). Passing null for a field clears that
// override back to the customer's standard value. Every line in the quote is recosted.
// Fractions (0.12 = 12%). 100% and above can't be priced: the price is cost / (1 - margin - commission).
const marginFraction = z.number().gt(-1).lt(1);
const costFraction = z.number().min(0).lt(1);
const termsOverrideSchema = z.object({
  marginPctOverride: marginFraction.nullable().optional(),
  commissionPctOverride: marginFraction.nullable().optional(),
  wcInterestPctOverride: costFraction.nullable().optional(),
  lcInterestPctOverride: costFraction.nullable().optional(),
});

quotesRouter.post('/:id/terms-override', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = termsOverrideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { lines: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const { marginPctOverride, commissionPctOverride, wcInterestPctOverride, lcInterestPctOverride } = quote;
  const priced = await changeAndReprice({
    quoteId,
    userId: req.user!.userId,
    lineIds: quote.lines.map((l) => l.id),
    change: () => prisma.quote.update({ where: { id: quoteId }, data: parsed.data, select: { id: true } }),
    undo: () => prisma.quote.update({ where: { id: quoteId }, data: { marginPctOverride, commissionPctOverride, wcInterestPctOverride, lcInterestPctOverride }, select: { id: true } }),
  });
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  const updated = await prisma.quote.findUniqueOrThrow({
    where: { id: quoteId },
    select: { ...quoteColumns, customer: true, createdBy: { select: { name: true } }, approvedBy: { select: { name: true } }, lines: { include: lineFull } },
  });

  res.json({ ...updated, lines: updated.lines.map((l) => sanitizeLine(l, req.user!)), warnings });
});

function setLineMargin(quoteId: number, line: { id: number; marginPctOverride: number | null }, marginPctOverride: number | null, userId: number) {
  const put = (value: number | null) => prisma.quoteLine.update({ where: { id: line.id }, data: { marginPctOverride: value } });
  return changeAndReprice({ quoteId, userId, lineIds: [line.id], change: () => put(marginPctOverride), undo: () => put(line.marginPctOverride) });
}

// Set this Set's own margin override so its combined price exactly hits the
// merchandiser's target price - only this Set's price moves, nothing else in the quote.
//
// Combined price scales as C / (1 - (margin + commission)) for a fixed C (everything else
// in the cost stack held constant), so given the CURRENT combined price and CURRENT
// effective margin, C = currentTotal * (1 - (currentMargin + commission)), and solving for
// the margin that makes the combined price equal targetPrice:
//   requiredMargin = 1 - commission - C / targetPrice
quotesRouter.post('/:id/lines/:lineId/match-target-price', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { customer: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const line = await prisma.quoteLine.findUnique({ where: { id: lineId } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });
  if (!line.targetPrice || line.targetPrice <= 0) return res.status(422).json({ error: 'This set has no target price set' });

  const setRollup: { ratePerSet: Record<string, number> } | null = line.costBreakupJson ? JSON.parse(line.costBreakupJson) : null;
  const currentTotal = setRollup?.ratePerSet?.[quote.currency];
  if (currentTotal == null) return res.status(422).json({ error: 'This set has not been priced yet' });

  const commission = quote.commissionPctOverride ?? quote.customer.commissionPct;
  const currentMargin = line.marginPctOverride ?? quote.marginPctOverride ?? quote.customer.marginPct;

  const c = currentTotal * (1 - (currentMargin + commission));
  const requiredMargin = 1 - commission - c / line.targetPrice;

  const priced = await setLineMargin(quoteId, line, requiredMargin, req.user!.userId);
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: lineId }, include: lineFull });
  res.json({ line: sanitizeLine(updatedLine, req.user!), marginPctOverride: requiredMargin, warnings });
});

// Set this Set's margin directly, without needing a target price first - the
// straightforward "just tell me the margin" counterpart to match-target-price above.
const marginOverrideSchema = z.object({ marginPctOverride: marginFraction });

quotesRouter.post('/:id/lines/:lineId/margin-override', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const parsed = marginOverrideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const line = await prisma.quoteLine.findUnique({ where: { id: lineId } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });

  const priced = await setLineMargin(quoteId, line, parsed.data.marginPctOverride, req.user!.userId);
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: lineId }, include: lineFull });
  res.json({ line: sanitizeLine(updatedLine, req.user!), warnings });
});

quotesRouter.post('/:id/lines/:lineId/clear-margin-override', ...mayPrice, async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const line = await prisma.quoteLine.findUnique({ where: { id: lineId } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });

  const priced = await setLineMargin(quoteId, line, null, req.user!.userId);
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: lineId }, include: lineFull });
  res.json({ line: sanitizeLine(updatedLine, req.user!), warnings });
});

// --- Workflow ---

quotesRouter.post('/:id/submit', requireRight('quotes.edit'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { lines: true, createdBy: { select: ownerFields }, assignedTo: { select: ownerFields } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (ownerIdOf(quote) !== req.user!.userId) return res.status(403).json({ error: 'Not your quote' });
  if (!OWNER_EDITABLE_STATUSES.includes(quote.status)) return res.status(409).json({ error: `Quote is already ${quote.status}` });
  if (quote.lines.length === 0) return res.status(422).json({ error: 'Add at least one line before submitting' });

  const wasReturned = quote.status === 'RETURNED';
  const now = new Date();
  const [updated] = await prisma.$transaction([
    prisma.quote.update({ where: { id: quoteId }, data: { status: 'PENDING_APPROVAL', submittedAt: now }, select: quoteColumns }),
    // Close the open correction round(s): the merchandiser has answered them.
    prisma.quoteReturn.updateMany({ where: { quoteId, resubmittedAt: null }, data: { resubmittedAt: now } }),
  ]);
  const owner = ownerOf(quote);
  const who = owner.name;
  const title = wasReturned ? 'Quote resubmitted after correction' : 'Quote pending approval';
  const approvers = await notifyWhoever(
    (u) => can(u, 'quotes.approve') && sees(quote, u),
    'quoteSubmitted',
    title,
    wasReturned
      ? `Quote #${quote.quoteNo} was corrected by ${who} and resubmitted for approval.`
      : `Quote #${quote.quoteNo} submitted by merchandiser for approval.`,
    { orAdmin: true },
  );
  // Their manager (if any) is told too, so they can follow their team's quotes through.
  const fromWhom = `Quote #${quote.quoteNo} from ${who} is ${wasReturned ? 'resubmitted' : 'submitted'} for approval.`;
  if (owner.managerId && !approvers.includes(owner.managerId)) {
    await notifyUser(owner.managerId, 'quoteSubmitted', wasReturned ? 'Team quote resubmitted' : 'Team quote submitted', fromWhom);
  }
  await emailOthers('quoteSubmitted', title, fromWhom);
  res.json(updated);
});

// Send a pending quote back to its merchandiser to correct, with remarks. Unlike Reject (final),
// the quote stays alive: it goes to RETURNED, the owner can edit it again, and re-submitting puts
// it straight back in the approval queue. Whoever sees every quote can return any pending one; a
// manager, who sees their team's, can return a team member's (a review before it reaches whoever
// approves it) but not their own.
const returnSchema = z.object({ remarks: z.string().trim().min(1, 'Add remarks so the merchandiser knows what to correct').max(2000, 'Remarks are too long (2000 characters max)') });

quotesRouter.post('/:id/return', requireRight('quotes.return'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = returnSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { createdBy: { select: ownerFields }, assignedTo: { select: ownerFields } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const owner = ownerOf(quote);
  if (req.user!.rights['quotes.view'] !== 'all' && owner.id === req.user!.userId) {
    return res.status(403).json({ error: "You can only send back quotes from your own team" });
  }
  if (quote.status !== 'PENDING_APPROVAL') return res.status(409).json({ error: `Quote is ${quote.status}, only a quote pending approval can be sent back` });

  const { remarks } = parsed.data;
  const actor = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { name: true } });
  const [, updated] = await prisma.$transaction([
    prisma.quoteReturn.create({ data: { quoteId, remarks, returnedById: req.user!.userId } }),
    prisma.quote.update({ where: { id: quoteId }, data: { status: 'RETURNED' }, select: quoteColumns }),
  ]);

  const message = `Quote #${quote.quoteNo} was sent back for correction by ${actor?.name ?? 'a reviewer'}. Remarks: ${remarks}`;
  await notifyUser(ownerIdOf(quote), 'quoteReturned', 'Quote sent back for correction', message);
  const managerId = owner.managerId;
  const fromWhom = `${owner.name}'s quote #${quote.quoteNo} was sent back for correction by ${actor?.name ?? 'a reviewer'}. Remarks: ${remarks}`;
  if (managerId && managerId !== req.user!.userId && managerId !== owner.id) {
    await notifyUser(managerId, 'quoteReturned', 'Team quote sent back', fromWhom);
  }
  await emailOthers('quoteReturned', 'Quote sent back for correction', fromWhom);
  // A manager's send-back takes the quote out of the approvers' queue - tell them why it moved.
  if (!can(req.user!, 'quotes.approve')) {
    await notifyWhoever((u) => can(u, 'quotes.approve') && sees(quote, u), 'quoteReturned', 'Quote sent back by manager', `Quote #${quote.quoteNo} (${owner.name}) was sent back for correction by ${actor?.name ?? 'their manager'}. Remarks: ${remarks}`);
  }
  res.json(updated);
});

quotesRouter.post('/:id/approve', requireRight('quotes.approve'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.status !== 'PENDING_APPROVAL') return res.status(409).json({ error: `Quote is ${quote.status}, not pending approval` });

  const quoteNo = quote.quoteNo.startsWith('DRAFT-') ? `Q-${new Date().getFullYear()}-${quoteId.toString().padStart(4, '0')}` : quote.quoteNo;

  const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks : undefined;
  const updated = await prisma.quote.update({
    where: { id: quoteId },
    data: { status: 'APPROVED', approvedById: req.user!.userId, approvedAt: new Date(), quoteNo, remarks },
    select: quoteColumns,
  });
  await notifyUser(ownerIdOf(quote), 'quoteApproved', 'Quote approved', `Quote #${quoteNo} was approved.`);
  // Whoever locks quotes without approving them hears that one is on its way.
  await notifyWhoever((u) => can(u, 'quotes.lock') && !can(u, 'quotes.approve') && sees(quote, u), 'quoteApproved', 'Quote approved', `Quote #${quoteNo} was approved and is pending conversion to order / CVN.`);
  await emailOthers('quoteApproved', 'Quote approved', `Quote #${quoteNo} was approved.`);
  res.json(updated);
});

quotesRouter.post('/:id/reject', requireRight('quotes.approve'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.status !== 'PENDING_APPROVAL') return res.status(409).json({ error: `Quote is ${quote.status}, not pending approval` });

  const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks : undefined;
  const updated = await prisma.quote.update({
    where: { id: quoteId },
    data: { status: 'REJECTED', approvedById: req.user!.userId, approvedAt: new Date(), remarks },
    select: quoteColumns,
  });
  const message = `Quote #${quote.quoteNo} was rejected.${remarks ? ` Reason: ${remarks}` : ''}`;
  await notifyUser(ownerIdOf(quote), 'quoteRejected', 'Quote rejected', message);
  await emailOthers('quoteRejected', 'Quote rejected', message);
  res.json(updated);
});

quotesRouter.post('/:id/mark-sent', ...mayFollowUp, async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.status !== 'APPROVED') return res.status(409).json({ error: 'Only approved quotes can be marked sent' });
  res.json(await prisma.quote.update({ where: { id: quoteId }, data: { status: 'SENT', sentAt: new Date() }, select: quoteColumns }));
});

// The customer's Purchase Order, once the enquiry is converted to an order: up to three files, added or
// removed one by one. Required before "Lock & Finalize" can generate the CVN (enforced there, not here).
const MAX_PURCHASE_ORDERS = 3;
const uploadPurchaseOrders = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: MAX_PURCHASE_ORDERS } });

/** Once the quote is locked, its CVN stands on the purchase order it was locked with. */
async function untilLocked(req: Request, res: Response, next: NextFunction) {
  const quote = await prisma.quote.findUnique({ where: { id: Number(req.params.id) }, select: { locked: true } });
  return quote?.locked ? res.status(409).json({ error: 'This quote is already locked - the Purchase Order can no longer be changed' }) : next();
}

quotesRouter.post('/:id/purchase-orders', ...mayFollowUp, untilLocked, uploadPurchaseOrders.array('files'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const files = ((req.files ?? []) as Express.Multer.File[]).map((f) => ({ quoteId, fileName: uploadedFileName(f.originalname), mimeType: f.mimetype, data: f.buffer, uploadedById: req.user!.userId }));
  if (!files.length) return res.status(400).json({ error: 'Choose a file first.' });
  const wrongKind = files.find((f) => !/\.(pdf|jpe?g|png)$/i.test(f.fileName));
  if (wrongKind) return res.status(400).json({ error: `"${wrongKind.fileName}" can't be used. A purchase order has to be a PDF, JPG or PNG file.` });
  const empty = files.find((f) => !f.data.length);
  if (empty) return res.status(400).json({ error: `"${empty.fileName}" is empty.` });

  // Counted after writing them, so that two uploads at the same moment can't both see room for theirs.
  const added = await prisma.purchaseOrderFile.createManyAndReturn({ data: files, select: { id: true } });
  if ((await prisma.purchaseOrderFile.count({ where: { quoteId } })) > MAX_PURCHASE_ORDERS) {
    await prisma.purchaseOrderFile.deleteMany({ where: { id: { in: added.map((f) => f.id) } } });
    return res.status(409).json({ error: `A quote can have up to ${MAX_PURCHASE_ORDERS} purchase order files. Remove one to make room.` });
  }
  await markEdited(quoteId);
  res.status(201).json(await prisma.purchaseOrderFile.findMany({ where: { quoteId }, ...purchaseOrders }));
});

// Anyone who can see this quote can download its Purchase Order - that
// includes Finance Manager, who needs it to review before Lock & Finalize.
quotesRouter.get('/:id/purchase-orders/:fileId', async (req, res) => {
  const file = await prisma.purchaseOrderFile.findFirst({ where: { id: Number(req.params.fileId), quoteId: Number(req.params.id) } });
  if (!file) return res.status(404).json({ error: 'This purchase order is no longer on the quote. Refresh the page.' });
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', attachmentHeader(file.fileName));
  res.send(file.data);
});

quotesRouter.delete('/:id/purchase-orders/:fileId', ...mayFollowUp, untilLocked, async (req, res) => {
  const quoteId = Number(req.params.id);
  const { count } = await prisma.purchaseOrderFile.deleteMany({ where: { id: Number(req.params.fileId), quoteId } });
  if (!count) return res.status(404).json({ error: 'This purchase order is no longer on the quote. Refresh the page.' });
  await markEdited(quoteId);
  res.status(204).send();
});

// Final approval of the negotiated price - generates the irrevocable finalReferenceNo (quoteNo itself
// keeps working through every negotiation round) and freezes the quote for its owner (see whileEditable).
quotesRouter.post('/:id/lock', requireRight('quotes.lock'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.locked) return res.status(409).json({ error: 'Quote is already locked' });
  if (!['SENT', 'CONVERTED_TO_ORDER'].includes(quote.status)) {
    return res.status(409).json({ error: 'Only a quote that has been sent to the customer (or converted to an order) can be locked' });
  }
  if (!(await prisma.purchaseOrderFile.count({ where: { quoteId } }))) {
    return res.status(422).json({ error: 'Upload the Purchase Order before locking & finalizing this quote.' });
  }

  // One last snapshot capturing the price exactly as it stood the moment before lock.
  await snapshotIfNeeded(quoteId, req.user!.userId);

  // CVN = Cost Verification Number - the irrevocable reference generated only at lock time.
  const finalReferenceNo = `CVN-${new Date().getFullYear()}-${quoteId.toString().padStart(4, '0')}`;
  const updated = await prisma.quote.update({
    where: { id: quoteId },
    data: { locked: true, lockedAt: new Date(), lockedById: req.user!.userId, finalReferenceNo },
    select: quoteColumns,
  });
  const message = `Quote #${quote.quoteNo} finalized. Reference #: ${finalReferenceNo}.`;
  await notifyUser(ownerIdOf(quote), 'quoteLocked', 'Quote locked & finalized', message);
  await emailOthers('quoteLocked', 'Quote locked & finalized', message);
  res.json(updated);
});

quotesRouter.get('/:id/revisions', async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, select: { createdById: true, assignedToId: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const revisions = await prisma.quoteRevision.findMany({
    where: { quoteId },
    orderBy: { revisionNo: 'asc' },
    include: { createdBy: { select: { name: true } } },
  });
  res.json(
    revisions.map(({ snapshotJson, ...r }) => {
      const snapshot = JSON.parse(snapshotJson) as { quote: Record<string, unknown>; lines: Record<string, unknown>[] };
      // Same rule as the live quote: the prices, not the margin and terms behind them.
      if (!canSeeCosts(req.user!)) {
        snapshot.quote = { currency: snapshot.quote.currency };
        snapshot.lines = snapshot.lines.map((l) => ({ ...l, marginPctOverride: null }));
      }
      return { ...r, snapshot };
    }),
  );
});

const enquiryStatuses = ['CONVERTED_TO_ORDER', 'LOST_PRICE', 'LOST_MOQ', 'LOST_LEAD_TIME'];

quotesRouter.post('/:id/status', ...mayFollowUp, async (req, res) => {
  const quoteId = Number(req.params.id);
  const status = req.body?.status;
  if (!enquiryStatuses.includes(status)) {
    return res.status(400).json({ error: `status must be one of ${enquiryStatuses.join(', ')}` });
  }

  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.status !== 'SENT') return res.status(409).json({ error: 'Only a quote that has been sent to the customer can get an outcome' });

  res.json(await prisma.quote.update({ where: { id: quoteId }, data: { status, outcomeAt: new Date() }, select: quoteColumns }));
});
