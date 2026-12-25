import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAuth, requireRole } from '../middleware/auth';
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
import { computeFreightAllocation } from '../costing/freightAllocation';
import { resolveCurrentRate } from '../lib/rates';
import { notifyRole, notifyUser } from '../lib/notify';
import { generateQuotePdf } from '../pdf/quotePdf';
import { buildWorkbook, dumpWorkbookAsText } from '../xlsx/helpers';
import { buildDetailedQuoteWorkbook } from '../xlsx/buildDetailedQuoteWorkbook';
import { parseCostSheetWorkbook } from '../xlsx/importCostSheet';
import type { CostingBreakup } from '../costing/engine';
import Anthropic from '@anthropic-ai/sdk';
import { extractQuoteFromInput, AiExtractNotConfiguredError, type MasterDataContext } from '../lib/aiExtract';
import { MERCHANDISING_ROLES, isOnTeamOf, teamMemberIds } from '../lib/team';
import { ownedBy, ownerIdOf, ownerOf, type Owned } from '../lib/quoteOwner';
import { figuresAtFixedPrice, GREIGE_MATERIAL_LABEL, greigeVariantInputs, solveBreakEven } from '../costing/greigeScenario';
import { effectiveSourcingType, sourcingOverrides } from '../costing/sourcing';
import { carryItemOverrides, matchSegment } from '../costing/carryOver';
import { itemSizeText } from '../lib/itemSize';
import { canSeeCosts, customerForRole } from '../lib/costVisibility';
import { attachmentHeader, uploadedFileName } from '../lib/fileNames';
import { buildGreigeComparisonWorkbook } from '../xlsx/buildGreigeComparisonWorkbook';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export const quotesRouter = Router();
quotesRouter.use(requireAuth);

// Every column of a quote except the attached Purchase Order's bytes (up to 10 MB), which only the
// download route needs - anything that answers with a quote selects these instead.
const quoteColumns = Object.fromEntries(
  Object.values(Prisma.QuoteScalarFieldEnum)
    .filter((f) => f !== 'purchaseOrderData')
    .map((f) => [f, true]),
) as Omit<Record<Prisma.QuoteScalarFieldEnum, true>, 'purchaseOrderData'>;

// What is sent about the people on a quote. managerId lets the page know whether the viewer is its owner's
// manager (they may send it back for correction, but not edit or approve it).
const ownerFields = { id: true, name: true, managerId: true } as const;

/** A change to a quote's sets counts as an edit of the quote itself (its "Last edited" date). */
function markEdited(quoteId: number) {
  return prisma.quote.update({ where: { id: quoteId }, data: { updatedAt: new Date() }, select: { id: true } });
}

// The margin, commission and interest a customer is priced at are cost data as well: they are
// removed from the customer and the quote's own overrides for anyone who can't see the breakup.
function sanitizeQuoteTerms<T extends object>(quote: T, role: string): T {
  if (canSeeCosts(role)) return quote;
  const copy = { ...quote } as Record<string, unknown>;
  for (const k of ['marginPctOverride', 'commissionPctOverride', 'wcInterestPctOverride', 'lcInterestPctOverride', 'freightExportPerKgOverride']) {
    if (k in copy) copy[k] = null;
  }
  if (copy.customer && typeof copy.customer === 'object') copy.customer = customerForRole(copy.customer as Parameters<typeof customerForRole>[0], role);
  return copy as T;
}

// Merchandisers see only the final rates, never the underlying cost build-up (yarn cost,
// weaving/velour/processing charges, margin, etc.) - those stay Supervisor/Admin-only.
// The Set's own costBreakupJson only ever holds { ratePerSet }, which is just the final
// combined price, so it's safe to leave as-is; only each Item's detailed breakup is stripped.
function sanitizeItemBreakup(costBreakupJson: string | null, role: string): string | null {
  if (role === 'SUPERVISOR' || role === 'ADMIN' || role === 'FINANCE_MANAGER') return costBreakupJson;
  if (!costBreakupJson) return costBreakupJson;
  const full: CostingBreakup = JSON.parse(costBreakupJson);
  return JSON.stringify({ ratePerKg: full.ratePerKg, ratePerPiece: full.ratePerPiece });
}
// costInputsJson (resolved raw material/processing/FX rates an item was priced against - see
// computeSet.ts's ResolvedCostInputs) is strictly for the cost-revision-drift feature, itself
// restricted to SUPERVISOR/ADMIN/FINANCE_MANAGER (see .../cost-check below) - never sent to
// any other role at all, same allow-list as the breakup above.
function sanitizeItemInputs(costInputsJson: string | null, role: string): string | null {
  if (role === 'SUPERVISOR' || role === 'ADMIN' || role === 'FINANCE_MANAGER') return costInputsJson;
  return null;
}
function sanitizeLineForRole<T extends { segments: { items: { costBreakupJson: string | null; costInputsJson?: string | null }[] }[] }>(
  line: T,
  role: string,
): T {
  return {
    ...line,
    ...('marginPctOverride' in line && !canSeeCosts(role) ? { marginPctOverride: null } : {}),
    segments: line.segments.map((seg) => ({
      ...seg,
      // The greige purchase price is cost data like the breakup: other roles only learn that this
      // segment's fabric is bought in, never what it costs.
      ...('greigePricePerKg' in seg && role !== 'SUPERVISOR' && role !== 'ADMIN' && role !== 'FINANCE_MANAGER'
        ? { greigePricePerKg: null, greigeBought: (seg as { greigePricePerKg: number | null }).greigePricePerKg != null }
        : {}),
      items: seg.items.map((item) => ({
        ...item,
        costBreakupJson: sanitizeItemBreakup(item.costBreakupJson, role),
        ...('costInputsJson' in item ? { costInputsJson: sanitizeItemInputs(item.costInputsJson ?? null, role) } : {}),
      })),
    })),
  };
}
function sanitizeLinesForRole<T extends { segments: { items: { costBreakupJson: string | null; costInputsJson?: string | null }[] }[] }>(
  lines: T[],
  role: string,
): T[] {
  return lines.map((l) => sanitizeLineForRole(l, role));
}

// The Pile slot carries the towel's loop/terry yarn - shown by its master description (e.g.
// "16s Ring Spun Combed") on customer-facing downloads, falling back to the code if no
// description is set in Raw Material Master. A yarn-dyed product can split "Pile" across
// several rows with different dyeing costs/shades (see dyeVariant on ProductYarnComponent) -
// pick the one with the highest mixing % as the representative one for this summary line.
function pileYarnDescription(seg: { yarnComponents: { slot: string; mixingPct: number; rawMaterial: { code: string; description: string | null } }[] }) {
  const pileRows = seg.yarnComponents.filter((c) => c.slot.trim().toLowerCase() === 'pile');
  if (pileRows.length === 0) return '';
  const pile = pileRows.reduce((a, b) => (b.mixingPct > a.mixingPct ? b : a));
  return pile.rawMaterial.description || pile.rawMaterial.code;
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

// Once locked, no price-mutating action is allowed for anyone except Admin (an emergency
// escape hatch) - the whole point of "Lock & Finalize" is that the negotiated price is
// irrevocable from here on.
async function assertNotLocked(quoteId: number, role: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, select: { locked: true } });
  if (!quote) return { ok: false, status: 404, error: 'Quote not found' };
  if (quote.locked && role !== 'ADMIN' && role !== 'SUPERVISOR') {
    return { ok: false, status: 423, error: 'This quote is locked and finalized - pricing can no longer be changed' };
  }
  return { ok: true };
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

// Shared by every single-quote read endpoint (detail, PDF, xlsx) - same rule as the list
// above: Merchandiser can only read their own quote, a Senior Merchandiser their own plus their
// team's, Purchase can't read quotes at all, Supervisor/Admin can read any. Returns the error to
// send, or null if the read is allowed.
async function visibilityError(quote: Owned, user: { role: string; userId: number }): Promise<{ status: number; error: string } | null> {
  if (user.role === 'PURCHASE' || user.role === 'DESIGNER') return { status: 403, error: 'Quotes are not visible to this role' };
  const ownerId = ownerIdOf(quote);
  if (user.role === 'MERCHANDISER' && ownerId !== user.userId) return { status: 403, error: 'Not your quote' };
  if (user.role === 'SENIOR_MERCHANDISER' && ownerId !== user.userId && !(await isOnTeamOf(user.userId, ownerId))) {
    return { status: 403, error: "Not your quote or your team's" };
  }
  return null;
}

// Visibility: a Merchandiser sees only their own quotes (created by them, or assigned to them -
// see lib/quoteOwner.ts); Supervisor and Admin see everything; Purchase has no business reason to see quote data at all (it isn't
// in their nav either - see Layout.tsx) so it's blocked outright.
quotesRouter.get('/', async (req, res) => {
  if (req.user!.role === 'PURCHASE' || req.user!.role === 'DESIGNER') return res.status(403).json({ error: 'Quotes are not visible to this role' });

  const mine = req.query.mine === 'true';
  const { role, userId } = req.user!;
  // Merchandiser: own only. Senior Merchandiser: own + their team's (unless they ask for just
  // their own with ?mine=true). Everyone else who can see quotes at all sees all of them.
  let where: Prisma.QuoteWhereInput | undefined;
  if (role === 'MERCHANDISER' || mine) where = ownedBy([userId]);
  else if (role === 'SENIOR_MERCHANDISER') where = ownedBy([userId, ...(await teamMemberIds(userId))]);
  const quotes = await prisma.quote.findMany({
    where,
    select: { ...quoteColumns, customer: true, createdBy: { select: ownerFields }, assignedTo: { select: ownerFields }, lines: { include: lineFull } },
    orderBy: { createdAt: 'desc' },
  });
  res.json(quotes.map((q) => ({ ...sanitizeQuoteTerms(q, role), owner: ownerOf(q), lines: sanitizeLinesForRole(q.lines, role) })));
});

// Who a quote can be assigned to. Before /:id, which would otherwise take "assignees" for an id.
quotesRouter.get('/assignees', requireRole('SUPERVISOR', 'ADMIN'), async (_req, res) => {
  res.json(await prisma.user.findMany({ where: { active: true, role: { in: [...MERCHANDISING_ROLES] } }, select: { id: true, name: true, role: true }, orderBy: { name: 'asc' } }));
});

// Dashboard notification counts - cheap counts only (no nested lines/segments/items).
quotesRouter.get('/counts', requireRole('SUPERVISOR', 'ADMIN'), async (_req, res) => {
  const pendingApproval = await prisma.quote.count({ where: { status: 'PENDING_APPROVAL' } });
  res.json({ pendingApproval });
});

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
      purchaseOrderUploadedBy: { select: { name: true } },
      returns: { orderBy: { returnedAt: 'desc' }, include: { returnedBy: { select: { name: true } } } },
      lines: { include: lineFull },
    },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });
  res.json({ ...sanitizeQuoteTerms(quote, req.user!.role), owner: ownerOf(quote), lines: sanitizeLinesForRole(quote.lines, req.user!.role) });
});

// --- Cost-revision drift: diff each line's resolved master-data inputs (yarn rate, weaving
// cost, processing charge, FX rate, etc.) against what's stored, and let the accepted ones be
// selectively re-priced. Strictly Supervisor/Admin/Finance-Manager-only - same allow-list as
// sanitizeItemBreakup/sanitizeItemInputs above - any other role gets an inert empty response,
// mirroring how the item breakup itself is already hidden from them.
const COST_CHECK_ALLOWED_ROLES = ['SUPERVISOR', 'ADMIN', 'FINANCE_MANAGER'];
// Quotes still being worked on by their merchandiser - nothing here has been quoted to a
// customer, so it never counts as "pricing history" or toward reports.
const NOT_YET_QUOTED_STATUSES = ['DRAFT', 'RETURNED'];
const COST_CHECK_EXCLUDED_STATUSES = ['REJECTED', 'LOST_PRICE', 'LOST_MOQ', 'LOST_LEAD_TIME'];
const EMPTY_COST_CHECK = { hasChanged: false, currency: '', oldTotal: 0, newTotal: 0, deltaAbs: 0, deltaPct: 0, lines: [] as unknown[] };

quotesRouter.get('/:id/cost-check', async (req, res) => {
  if (!COST_CHECK_ALLOWED_ROLES.includes(req.user!.role)) {
    return res.json(EMPTY_COST_CHECK);
  }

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

// Lets a Supervisor/Admin/Finance Manager see what this same customer was quoted before, for
// the same product(s) as this quote, right on the quote page - a quick reference for the
// approval decision instead of a separate report. Same allow-list as the cost breakup/drift
// above: any other role gets an empty array, never a leak of another quote's pricing.
const PRICING_HISTORY_LIMIT = 25;

quotesRouter.get('/:id/customer-pricing-history', async (req, res) => {
  if (!COST_CHECK_ALLOWED_ROLES.includes(req.user!.role)) return res.json([]);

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
// costing/sourcing.ts and costing/greigeScenario.ts). Cost data, so Supervisor/Admin/Finance only.
const greigeScenarioSchema = z.object({
  prices: z
    .array(z.object({ segmentId: z.number().int().positive(), greigePricePerKg: z.number().positive('Enter a price above 0').max(100000, 'That price looks too high') }))
    .max(20)
    .default([]),
});

quotesRouter.post('/:id/lines/:lineId/greige-scenario', async (req, res) => {
  if (!COST_CHECK_ALLOWED_ROLES.includes(req.user!.role)) {
    return res.status(403).json({ error: 'Cost scenarios are only visible to Supervisor, Admin and Finance Manager' });
  }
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
quotesRouter.get('/:id/lines/:lineId/greige-scenario.xlsx', async (req, res) => {
  if (!COST_CHECK_ALLOWED_ROLES.includes(req.user!.role)) {
    return res.status(403).json({ error: 'Cost scenarios are only visible to Supervisor, Admin and Finance Manager' });
  }
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, select: { quoteNo: true, createdById: true, assignedToId: true, lines: { select: { id: true } } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });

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

// --- Apply the greige decision to the Set (Supervisor/Admin) - or take it back. Stores the purchase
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

quotesRouter.post('/:id/segments/:segmentId/greige', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const segmentId = Number(req.params.segmentId);
  const parsed = greigeApplySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  const segment = await loadSegmentForGreige(segmentId);
  if (!segment || segment.quoteLine.quoteId !== quoteId) return res.status(404).json({ error: 'Segment not found' });
  if (segment.product.sourcingType !== 'MANUFACTURED') {
    return res.status(422).json({ error: 'This product is already bought in, so there is no in-house weaving to replace.' });
  }
  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

  await notifyRole(
    'PURCHASE',
    'Greige to be bought for a quote',
    `Quote #${quote.quoteNo}: ${segment.product.code} is now costed as bought fabric at Rs.${parsed.data.greigePricePerKg}/kg instead of being woven in-house.`,
  );

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: quoteLineId }, include: lineFull });
  const after = updatedLine.costBreakupJson ? (JSON.parse(updatedLine.costBreakupJson).ratePerSet ?? {}) : {};
  res.json({ line: sanitizeLineForRole(updatedLine, req.user!.role), warnings, ratePerSetBefore: before, ratePerSetAfter: after, currency: quote.currency });
});

quotesRouter.delete('/:id/segments/:segmentId/greige', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const segmentId = Number(req.params.segmentId);

  const segment = await loadSegmentForGreige(segmentId);
  if (!segment || segment.quoteLine.quoteId !== quoteId) return res.status(404).json({ error: 'Segment not found' });
  if (segment.greigePricePerKg == null) return res.status(409).json({ error: 'This product is not set to buy greige.' });
  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

  await notifyRole(
    'PURCHASE',
    'Greige purchase withdrawn from a quote',
    `Quote #${quote.quoteNo}: ${segment.product.code} is costed as woven in-house again (the Rs.${previousPrice}/kg greige purchase no longer applies).`,
  );

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: quoteLineId }, include: lineFull });
  const after = updatedLine.costBreakupJson ? (JSON.parse(updatedLine.costBreakupJson).ratePerSet ?? {}) : {};
  res.json({ line: sanitizeLineForRole(updatedLine, req.user!.role), warnings, ratePerSetBefore: before, ratePerSetAfter: after, currency: quote.currency });
});

const applyRevisedCostsSchema = z.object({
  accepted: z.array(z.object({ segmentId: z.number().int().positive(), keys: z.array(z.string()) })),
});

quotesRouter.post('/:id/apply-revised-costs', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  if (!COST_CHECK_ALLOWED_ROLES.includes(req.user!.role)) {
    return res.status(403).json({ error: 'Not visible to this role' });
  }

  const quoteId = Number(req.params.id);
  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  const check = await assertEditableByOwner(quoteId, req.user!.userId, isSupervisor);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });

  const currency = quote.currency;
  const freight = computeFreightAllocation({
    incoterm: quote.incoterm,
    containerCostTotal: quote.containerCostTotal,
    freightTerms: quote.freightTerms,
    lines: quote.lines,
  });
  const columns = [
    { header: 'Set #', key: 'setNo', width: 8 },
    { header: 'Item', key: 'item', width: 16 },
    { header: 'Quality', key: 'quality', width: 20 },
    { header: 'Pile Yarn', key: 'pileYarn', width: 24 },
    { header: 'Width (cm)', key: 'width', width: 12 },
    { header: 'Length (cm)', key: 'length', width: 12 },
    { header: 'GSM', key: 'gsm', width: 8 },
    { header: 'Color', key: 'color', width: 14 },
    { header: 'Article Ref#', key: 'articleRef', width: 16 },
    { header: 'Qty/Set', key: 'qtyPerSet', width: 10 },
    { header: `Rate/Pc (${currency})`, key: 'ratePc', width: 14, numFmt: '#,##0.0000' },
    ...(freight.applies ? [{ header: `Freight/Pc (${currency})`, key: 'freightPc', width: 14, numFmt: '#,##0.0000' }] : []),
  ];

  const rows: Record<string, unknown>[] = [];
  quote.lines.forEach((line, li) => {
    // "Single" means truly one simple piece per set (1 segment, 1 item, 1 pc/set) - a single
    // item type with qtyPerSet > 1 (e.g. a 4-pack sold as one set) is still a bundle-style
    // quantity structure and must keep its own Qty/Set column, not collapse into "N pcs".
    const isSingle = line.segments.length === 1 && line.segments[0].items.length === 1 && line.segments[0].items[0].qtyPerSet === 1;
    for (const seg of line.segments) {
      for (const item of seg.items) {
        const breakup: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
        rows.push({
          setNo: li + 1,
          item: item.itemType.name,
          quality: seg.product.name || seg.product.code,
          pileYarn: pileYarnDescription(seg),
          // A garment (bathrobe) has no width or length to print.
          width: item.fabricConsumptionSqm ? '' : item.widthCm,
          length: item.fabricConsumptionSqm ? '' : item.lengthCm,
          gsm: item.gsm,
          color: line.color,
          articleRef: line.articleRef || '',
          qtyPerSet: isSingle ? `${line.qtySets} pcs` : item.qtyPerSet,
          ratePc: breakup?.ratePerPiece?.[currency] ?? '',
          ...(freight.applies ? { freightPc: freight.perPiece(item.pieceWeightGrams) } : {}),
        });
      }
    }
    // A single-item set's own row above already is the "combined" rate - no need for a
    // second summary row repeating the same number.
    if (!isSingle) {
      const setRollup: { ratePerSet: Record<string, number> } | null = line.costBreakupJson ? JSON.parse(line.costBreakupJson) : null;
      rows.push({
        item: `Combined rate / set (Set #${li + 1})`,
        ratePc: setRollup?.ratePerSet?.[currency] ?? '',
        qtyPerSet: `${line.qtySets} sets ordered`,
      });
    }
    rows.push({});
  });

  const wb = buildWorkbook([{ name: 'Price List', columns, rows }]);
  const ws = wb.getWorksheet('Price List')!;
  const titleParts = [`Quote ${quote.quoteNo}`, quote.customer.name, quote.createdAt.toDateString()];
  if (quote.customerEnquiryNo) titleParts.splice(1, 0, `Enquiry No ${quote.customerEnquiryNo}`);
  ws.spliceRows(1, 0, [titleParts.join(' - ')]);
  ws.spliceRows(2, 0, []);
  ws.getRow(1).font = { bold: true, size: 13 };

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
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${quote.quoteNo}.pdf"`);
  const doc = generateQuotePdf(quote);
  doc.pipe(res);
  doc.end();
});

// Supervisor/Admin only: the full cost build-up as live Excel formulas, one sheet per
// item (mirrors "Price Working.xlsx") - this is the one export that exposes the
// underlying cost stack, so it stays out of the Merchandiser-facing PDF/summary xlsx.
quotesRouter.get('/:id/xlsx-detailed', requireRole('SUPERVISOR', 'FINANCE_MANAGER', 'ADMIN'), async (req, res) => {
  const quote = await prisma.quote.findUnique({ where: { id: Number(req.params.id) }, select: { quoteNo: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const wb = await buildDetailedQuoteWorkbook(Number(req.params.id));
  if (!wb) return res.status(404).json({ error: 'Not found' });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${quote.quoteNo}-detailed.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// Supervisor/Admin: re-upload a previously downloaded "Download Excel (with formulas)"
// cost sheet after editing it, applying any changed yarn prices, per-Set margin, and
// (if consistent across every sheet) quote-wide commission/WC/LC interest. Everything else
// in the sheet - the BOM chain, cost stack, final price formulas - is read-only and
// ignored; the server always recomputes the price fresh through the normal costing engine,
// so an edited formula cell or a reordered row can never feed a stale number back in.
quotesRouter.post('/:id/import-costsheet', requireRole('SUPERVISOR', 'ADMIN'), upload.single('file'), async (req, res) => {
  const quoteId = Number(req.params.id);
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { customer: true, lines: { include: lineFull } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

// Supervisor/Admin only: permanently remove a quote (cascades to its lines/segments/items).
quotesRouter.delete('/:id', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quote = await prisma.quote.findUnique({ where: { id: Number(req.params.id) } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  await prisma.quote.delete({ where: { id: quote.id } });
  res.status(204).send();
});

const createQuoteSchema = z.object({
  customerId: z.number().int().positive(),
  validityDate: z.string().optional(),
  customerEnquiryNo: z.string().optional(),
  // Supervisor/Admin only: whose quote it is from the start, instead of their own.
  assignToId: z.number().int().positive().optional(),
});

quotesRouter.post('/', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const parsed = createQuoteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const customer = await prisma.customer.findUnique({ where: { id: parsed.data.customerId } });
  if (!customer) return res.status(404).json({ error: 'Customer not found' });

  let assignee: { id: number } | null = null;
  if (parsed.data.assignToId && parsed.data.assignToId !== req.user!.userId) {
    if (req.user!.role !== 'SUPERVISOR' && req.user!.role !== 'ADMIN') return res.status(403).json({ error: 'Only a Supervisor can assign a quote to someone else' });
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

// --- Handing a quote over (Supervisor/Admin) ---
// Allowed at every stage, locked quotes included: it changes who looks after the quote, never its price.
const NOT_ASSIGNABLE = 'A quote can only be assigned to an active Merchandiser or Senior Merchandiser';

function findAssignee(userId: number) {
  return prisma.user.findFirst({ where: { id: userId, active: true, role: { in: [...MERCHANDISING_ROLES] } }, select: { id: true, name: true } });
}

async function notifyAssigned(quote: { quoteNo: string }, customerName: string, userId: number, byId: number) {
  const by = await prisma.user.findUnique({ where: { id: byId }, select: { name: true } });
  await notifyUser(userId, 'Quote assigned to you', `Quote #${quote.quoteNo} for ${customerName} was assigned to you by ${by?.name ?? 'a Supervisor'}.`);
}

const assignSchema = z.object({ userId: z.number().int().positive() });

quotesRouter.post('/:id/assign', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const quoteId = Number(req.params.id);
  const { userId } = parsed.data;

  const quote = await prisma.quote.findUnique({
    where: { id: quoteId },
    select: { quoteNo: true, createdById: true, assignedToId: true, customer: { select: { name: true } }, createdBy: { select: { ...ownerFields, active: true, role: true } }, assignedTo: { select: { ...ownerFields, active: true, role: true } } },
  });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const before = ownerOf(quote);
  if (before.id === userId) return res.status(409).json({ error: `This quote is already with ${before.name}` });

  // Back to whoever created it is always possible, so a Supervisor can undo assigning their own quote.
  const creator = quote.createdBy;
  const backToCreator = creator.id === userId && creator.active && (creator.role === 'SUPERVISOR' || creator.role === 'ADMIN');
  const target = backToCreator ? creator : await findAssignee(userId);
  if (!target) return res.status(400).json({ error: NOT_ASSIGNABLE });

  await prisma.quote.update({ where: { id: quoteId }, data: { assignedToId: target.id === quote.createdById ? null : target.id }, select: { id: true } });

  const actorId = req.user!.userId;
  if (target.id !== actorId) await notifyAssigned(quote, quote.customer.name, target.id, actorId);
  if (before.id !== actorId && before.active) {
    await notifyUser(before.id, 'Quote handed over', `Quote #${quote.quoteNo} for ${quote.customer.name} is now with ${target.name}.`);
  }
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
quotesRouter.post('/:id/duplicate', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const source = await prisma.quote.findUnique({
    where: { id: Number(req.params.id) },
    include: { lines: { include: lineFull } },
  });
  if (!source) return res.status(404).json({ error: 'Not found' });
  const visErr = await visibilityError(source, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });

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
    includeCustomers ? prisma.customer.findMany({ select: { id: true, name: true } }) : Promise.resolve(undefined),
    prisma.product.findMany({ select: { id: true, code: true, name: true } }),
    prisma.rawMaterial.findMany({ select: { id: true, code: true, description: true } }),
    prisma.itemType.findMany({ select: { id: true, name: true } }),
    prisma.hsnCode.findMany({ select: { id: true, hsCode: true, description: true } }),
  ]);
  return { customers, products, rawMaterials, itemTypes, hsnCodes };
}

// AI-assisted extraction: reads an uploaded screenshot/Excel/CSV file or pasted email text and
// proposes a best-effort quote draft (customer/product/yarn/item matches against existing
// master data, or a raw guess when nothing matches confidently). This never touches the
// database - the file is processed in memory and discarded. The frontend pre-fills the normal
// quote line form with the result for the merchandiser to review and correct before anything is
// saved through the existing POST /:id/lines -> computeSet() path.
quotesRouter.post('/ai-extract', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), upload.single('file'), async (req, res) => {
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

// Owner (while still DRAFT) or Supervisor/Admin: edit quote metadata. customerEnquiryNo/
// validityDate are purely informational (never touch pricing, allowed even on a locked
// quote); freightTerms/incoterm/containerCostTotal drive the landed-price freight
// allocation (see freightAllocation.ts) and are blocked once the quote is locked, same as
// any other price-affecting change.
const detailsSchema = z.object({
  customerEnquiryNo: z.string().nullable().optional(),
  validityDate: z.string().nullable().optional(),
  freightTerms: z.string().nullable().optional(),
  incoterm: z.enum(['FOB', 'CFR', 'CIF', 'DOOR_DELIVERY']).nullable().optional(),
  containerCostTotal: z.number().nonnegative().nullable().optional(),
});

quotesRouter.put('/:id/details', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = detailsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  const check = await assertEditableByOwner(quoteId, req.user!.userId, isSupervisor);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  if (parsed.data.incoterm !== undefined || parsed.data.containerCostTotal !== undefined || parsed.data.freightTerms !== undefined) {
    const lockCheck = await assertNotLocked(quoteId, req.user!.role);
    if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });
  }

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

type EditableCheck =
  | { ok: true; quote: NonNullable<Awaited<ReturnType<typeof prisma.quote.findUnique>>> }
  | { ok: false; error: string; status: number };

// A quote the owner can still change: not yet submitted, or sent back for correction.
const OWNER_EDITABLE_STATUSES = ['DRAFT', 'RETURNED'];

async function assertEditableByOwner(quoteId: number, userId: number, roleAdminOk: boolean): Promise<EditableCheck> {
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return { ok: false, error: 'Quote not found', status: 404 };
  if (!OWNER_EDITABLE_STATUSES.includes(quote.status) && !roleAdminOk) {
    return { ok: false, error: `Quote is ${quote.status}, cannot be edited by the merchandiser anymore`, status: 409 };
  }
  if (ownerIdOf(quote) !== userId && !roleAdminOk) {
    return { ok: false, error: 'Not your quote', status: 403 };
  }
  return { ok: true, quote };
}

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

quotesRouter.post('/:id/lines', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  const check = await assertEditableByOwner(quoteId, req.user!.userId, isSupervisor);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

    res.status(201).json({ line: sanitizeLineForRole(line, req.user!.role), warnings: result.warnings });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

quotesRouter.put('/:id/lines/:lineId', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  const check = await assertEditableByOwner(quoteId, req.user!.userId, isSupervisor);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

    res.json({ line: sanitizeLineForRole(line, req.user!.role), warnings: result.warnings });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

quotesRouter.delete('/:id/lines/:lineId', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  const check = await assertEditableByOwner(quoteId, req.user!.userId, isSupervisor);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

quotesRouter.post('/:id/lines/:lineId/save-as-template', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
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
  const visErr = await visibilityError(line.quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });

  const existing = await prisma.quoteTemplate.findFirst({ where: { customerId: line.quote.customerId, name: parsed.data.name } });
  if (existing && !overwrite) {
    return res.status(409).json({
      error: `A template named "${parsed.data.name}" already exists for this customer`,
      existingTemplateId: existing.id,
    });
  }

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

quotesRouter.post('/:id/save-as-template-group', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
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
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });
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

// Supervisor: override one raw material's price for a specific quote-line SEGMENT
// (one-off, notifies Purchase). All items in that segment recost off the new price,
// and the Set's combined rate is recomputed too.
const overrideSchema = z.object({ rawMaterialId: z.number().int().positive(), overridePricePerKg: z.number().positive(), reason: z.string().optional() });

quotesRouter.post('/:id/segments/:segmentId/material-override', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const segmentId = Number(req.params.segmentId);
  const parsed = overrideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const segment = await prisma.quoteLineSegment.findUnique({
    where: { id: segmentId },
    include: { quoteLine: { include: { quote: true } } },
  });
  if (!segment || segment.quoteLine.quoteId !== Number(req.params.id)) return res.status(404).json({ error: 'Segment not found' });

  const lockCheck = await assertNotLocked(segment.quoteLine.quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

  await notifyRole(
    'PURCHASE',
    'Price override used on a quote',
    `Quote #${segment.quoteLine.quote.quoteNo}: supervisor overrode "${material.code}" to Rs.${parsed.data.overridePricePerKg}/kg for this quote only.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`,
  );

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: quoteLineId }, include: lineFull });

  res.json({ line: sanitizeLineForRole(updatedLine, req.user!.role), warnings });
});

// Supervisor: override the customer's margin/commission/WC-interest/LC-interest terms for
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

quotesRouter.post('/:id/terms-override', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = termsOverrideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { lines: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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

  res.json({ ...updated, lines: sanitizeLinesForRole(updated.lines, req.user!.role), warnings });
});

function setLineMargin(quoteId: number, line: { id: number; marginPctOverride: number | null }, marginPctOverride: number | null, userId: number) {
  const put = (value: number | null) => prisma.quoteLine.update({ where: { id: line.id }, data: { marginPctOverride: value } });
  return changeAndReprice({ quoteId, userId, lineIds: [line.id], change: () => put(marginPctOverride), undo: () => put(line.marginPctOverride) });
}

// Supervisor: set this Set's own margin override so its combined price exactly hits the
// merchandiser's target price - only this Set's price moves, nothing else in the quote.
//
// Combined price scales as C / (1 - (margin + commission)) for a fixed C (everything else
// in the cost stack held constant), so given the CURRENT combined price and CURRENT
// effective margin, C = currentTotal * (1 - (currentMargin + commission)), and solving for
// the margin that makes the combined price equal targetPrice:
//   requiredMargin = 1 - commission - C / targetPrice
quotesRouter.post('/:id/lines/:lineId/match-target-price', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { customer: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });

  const line = await prisma.quoteLine.findUnique({ where: { id: lineId } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });
  if (!line.targetPrice || line.targetPrice <= 0) return res.status(422).json({ error: 'This set has no target price set' });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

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
  res.json({ line: sanitizeLineForRole(updatedLine, req.user!.role), marginPctOverride: requiredMargin, warnings });
});

// Supervisor: set this Set's margin directly, without needing a target price first - the
// straightforward "just tell me the margin" counterpart to match-target-price above.
const marginOverrideSchema = z.object({ marginPctOverride: marginFraction });

quotesRouter.post('/:id/lines/:lineId/margin-override', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const parsed = marginOverrideSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const line = await prisma.quoteLine.findUnique({ where: { id: lineId } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

  const priced = await setLineMargin(quoteId, line, parsed.data.marginPctOverride, req.user!.userId);
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: lineId }, include: lineFull });
  res.json({ line: sanitizeLineForRole(updatedLine, req.user!.role), warnings });
});

quotesRouter.post('/:id/lines/:lineId/clear-margin-override', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const lineId = Number(req.params.lineId);
  const line = await prisma.quoteLine.findUnique({ where: { id: lineId } });
  if (!line || line.quoteId !== quoteId) return res.status(404).json({ error: 'Line not found' });

  const lockCheck = await assertNotLocked(quoteId, req.user!.role);
  if (!lockCheck.ok) return res.status(lockCheck.status).json({ error: lockCheck.error });

  const priced = await setLineMargin(quoteId, line, null, req.user!.userId);
  if (!priced.ok) return res.status(422).json({ error: priced.error });
  const { warnings } = priced;

  const updatedLine = await prisma.quoteLine.findUniqueOrThrow({ where: { id: lineId }, include: lineFull });
  res.json({ line: sanitizeLineForRole(updatedLine, req.user!.role), warnings });
});

// --- Workflow ---

quotesRouter.post('/:id/submit', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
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
  await notifyRole(
    'SUPERVISOR',
    wasReturned ? 'Quote resubmitted after correction' : 'Quote pending approval',
    wasReturned
      ? `Quote #${quote.quoteNo} was corrected by ${who} and resubmitted for approval.`
      : `Quote #${quote.quoteNo} submitted by merchandiser for approval.`,
  );
  // Their manager (if any) is told too, so they can follow their team's quotes through.
  if (owner.managerId) {
    await notifyUser(owner.managerId, wasReturned ? 'Team quote resubmitted' : 'Team quote submitted', `Quote #${quote.quoteNo} from ${who} is ${wasReturned ? 'resubmitted' : 'submitted'} for approval.`);
  }
  res.json(updated);
});

// Send a pending quote back to its merchandiser to correct, with remarks. Unlike Reject (final),
// the quote stays alive: it goes to RETURNED, the owner can edit it again, and re-submitting puts
// it straight back in the approval queue. Supervisor/Admin can return any pending quote; a
// Senior Merchandiser can return one belonging to a merchandiser on their team (a manager's
// review before it reaches the Supervisor) - never anyone else's.
const returnSchema = z.object({ remarks: z.string().trim().min(1, 'Add remarks so the merchandiser knows what to correct').max(2000, 'Remarks are too long (2000 characters max)') });

quotesRouter.post('/:id/return', requireRole('SENIOR_MERCHANDISER', 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const parsed = returnSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { createdBy: { select: ownerFields }, assignedTo: { select: ownerFields } } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const owner = ownerOf(quote);
  if (req.user!.role === 'SENIOR_MERCHANDISER' && owner.managerId !== req.user!.userId) {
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
  await notifyUser(ownerIdOf(quote), 'Quote sent back for correction', message);
  const managerId = owner.managerId;
  if (managerId && managerId !== req.user!.userId && managerId !== owner.id) {
    await notifyUser(managerId, 'Team quote sent back', `${owner.name}'s quote #${quote.quoteNo} was sent back for correction by ${actor?.name ?? 'a reviewer'}. Remarks: ${remarks}`);
  }
  // A manager's send-back takes the quote out of the Supervisor's queue - tell them why it moved.
  if (req.user!.role === 'SENIOR_MERCHANDISER') {
    await notifyRole('SUPERVISOR', 'Quote sent back by manager', `Quote #${quote.quoteNo} (${owner.name}) was sent back for correction by ${actor?.name ?? 'their manager'}. Remarks: ${remarks}`);
  }
  res.json(updated);
});

quotesRouter.post('/:id/approve', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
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
  await notifyUser(ownerIdOf(quote), 'Quote approved', `Quote #${quoteNo} was approved.`);
  await notifyRole('FINANCE_MANAGER', 'Quote approved', `Quote #${quoteNo} was approved and is pending conversion to order / CVN.`);
  res.json(updated);
});

quotesRouter.post('/:id/reject', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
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
  await notifyUser(ownerIdOf(quote), 'Quote rejected', `Quote #${quote.quoteNo} was rejected.${remarks ? ` Reason: ${remarks}` : ''}`);
  res.json(updated);
});

quotesRouter.post('/:id/mark-sent', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  if (ownerIdOf(quote) !== req.user!.userId && !isSupervisor) return res.status(403).json({ error: 'Not your quote' });
  if (quote.status !== 'APPROVED') return res.status(409).json({ error: 'Only approved quotes can be marked sent' });
  res.json(await prisma.quote.update({ where: { id: quoteId }, data: { status: 'SENT', sentAt: new Date() }, select: quoteColumns }));
});

// Supervisor/Admin: final approval of the negotiated price - generates the irrevocable
// finalReferenceNo (quoteNo itself keeps working through every negotiation round) and
// freezes every price-mutating action from here on (see assertNotLocked above; Admin can
// still bypass it as an emergency escape hatch).
// Merchandiser (owner) / Supervisor / Admin: attach the customer's Purchase Order once the
// enquiry is converted to an order. One file per quote - re-uploading overwrites it. Required
// before "Lock & Finalize" can generate the CVN (enforced there, not here).
quotesRouter.post('/:id/purchase-order', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), upload.single('file'), async (req, res) => {
  const quoteId = Number(req.params.id);
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });

  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  if (ownerIdOf(quote) !== req.user!.userId && !isSupervisor) {
    return res.status(403).json({ error: 'Not your quote' });
  }
  if (quote.locked) {
    return res.status(409).json({ error: 'This quote is already locked - the Purchase Order can no longer be changed' });
  }

  const updated = await prisma.quote.update({
    where: { id: quoteId },
    data: {
      purchaseOrderFileName: uploadedFileName(req.file.originalname),
      purchaseOrderMimeType: req.file.mimetype,
      purchaseOrderData: req.file.buffer,
      purchaseOrderUploadedAt: new Date(),
      purchaseOrderUploadedById: req.user!.userId,
    },
    include: { purchaseOrderUploadedBy: { select: { name: true } } },
  });
  res.status(201).json({
    purchaseOrderFileName: updated.purchaseOrderFileName,
    purchaseOrderUploadedAt: updated.purchaseOrderUploadedAt,
    purchaseOrderUploadedBy: updated.purchaseOrderUploadedBy?.name ?? null,
  });
});

// Anyone who can see this quote (see visibilityError) can download its Purchase Order - that
// includes Finance Manager, who needs it to review before Lock & Finalize.
quotesRouter.get('/:id/purchase-order', async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });
  if (!quote.purchaseOrderData) return res.status(404).json({ error: 'No Purchase Order on file for this quote' });

  res.setHeader('Content-Type', quote.purchaseOrderMimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', attachmentHeader(quote.purchaseOrderFileName || 'purchase-order'));
  res.send(quote.purchaseOrderData);
});

quotesRouter.post('/:id/lock', requireRole('SUPERVISOR', 'FINANCE_MANAGER', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (quote.locked) return res.status(409).json({ error: 'Quote is already locked' });
  if (!['SENT', 'CONVERTED_TO_ORDER'].includes(quote.status)) {
    return res.status(409).json({ error: 'Only a quote that has been sent to the customer (or converted to an order) can be locked' });
  }
  if (!quote.purchaseOrderData) {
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
  await notifyUser(ownerIdOf(quote), 'Quote locked & finalized', `Quote #${quote.quoteNo} finalized. Reference #: ${finalReferenceNo}.`);
  res.json(updated);
});

quotesRouter.get('/:id/revisions', async (req, res) => {
  const quoteId = Number(req.params.id);
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, select: { createdById: true, assignedToId: true } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  const visErr = await visibilityError(quote, req.user!);
  if (visErr) return res.status(visErr.status).json({ error: visErr.error });

  const revisions = await prisma.quoteRevision.findMany({
    where: { quoteId },
    orderBy: { revisionNo: 'asc' },
    include: { createdBy: { select: { name: true } } },
  });
  res.json(
    revisions.map(({ snapshotJson, ...r }) => {
      const snapshot = JSON.parse(snapshotJson) as { quote: Record<string, unknown>; lines: Record<string, unknown>[] };
      // Same rule as the live quote: the prices, not the margin and terms behind them.
      if (!canSeeCosts(req.user!.role)) {
        snapshot.quote = { currency: snapshot.quote.currency };
        snapshot.lines = snapshot.lines.map((l) => ({ ...l, marginPctOverride: null }));
      }
      return { ...r, snapshot };
    }),
  );
});

const enquiryStatuses = ['CONVERTED_TO_ORDER', 'LOST_PRICE', 'LOST_MOQ', 'LOST_LEAD_TIME'];

quotesRouter.post('/:id/status', requireRole(...MERCHANDISING_ROLES, 'SUPERVISOR', 'ADMIN'), async (req, res) => {
  const quoteId = Number(req.params.id);
  const status = req.body?.status;
  if (!enquiryStatuses.includes(status)) {
    return res.status(400).json({ error: `status must be one of ${enquiryStatuses.join(', ')}` });
  }

  const isSupervisor = req.user!.role === 'SUPERVISOR' || req.user!.role === 'ADMIN';
  const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  if (!quote) return res.status(404).json({ error: 'Not found' });
  if (ownerIdOf(quote) !== req.user!.userId && !isSupervisor) return res.status(403).json({ error: 'Not your quote' });
  if (quote.status !== 'SENT') return res.status(409).json({ error: 'Only a quote that has been sent to the customer can get an outcome' });

  res.json(await prisma.quote.update({ where: { id: quoteId }, data: { status, outcomeAt: new Date() }, select: quoteColumns }));
});
