import { Router } from 'express';
import { Prisma, type ProformaInvoice, type ProformaInvoiceItem } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { recordAuditLog } from '../lib/auditLog';
import { parseDay } from '../lib/dates';
import { computeFreightAllocation } from '../costing/freightAllocation';
import { itemKey, nextPiNo, quantitiesByItem, quotedItems, totalOf, type ItemFacts, type QuotedItem } from '../lib/proforma';
import type { CurrentUser } from '../lib/currentUser';
import { mayHandle, NOT_VISIBLE, sees } from '../lib/quoteAccess';
import { can } from '../lib/rights';
import { STANDARD_TERMS } from '../lib/standardTerms';
import { validationMessage } from '../lib/validationMessage';
import { requireAuth, requireRight } from '../middleware/auth';
import { generateProformaPdf, proformaNumber } from '../pdf/proformaPdf';

export const proformasRouter = Router();
proformasRouter.use(requireAuth);
proformasRouter.use(requireRight('proformas.view'));

// A proforma follows a quotation the customer already holds.
const AFTER_SENDING = ['SENT', 'CONVERTED_TO_ORDER'];
const NOT_SENT = 'A proforma invoice can be made once the quote has been marked as sent to the customer.';
const NOT_ALLOWED = "This quote is with someone else, and your rights don't include working on other people's quotes.";

const quoteForItems = {
  id: true,
  quoteNo: true,
  status: true,
  currency: true,
  createdById: true,
  assignedToId: true,
  customerId: true,
  paymentTerms: true,
  freightTerms: true,
  incoterm: true,
  containerCostTotal: true,
  customer: { select: { name: true } },
  lines: {
    orderBy: { id: 'asc' },
    select: {
      id: true,
      color: true,
      articleRef: true,
      qtySets: true,
      segments: {
        orderBy: { sortOrder: 'asc' },
        select: {
          product: { select: { code: true, name: true } },
          yarnComponents: { select: { slot: true, mixingPct: true, rawMaterial: { select: { code: true, description: true } } } },
          items: {
            orderBy: { id: 'asc' },
            select: {
              itemType: { select: { name: true } },
              hsnCode: { select: { hsCode: true } },
              lengthCm: true,
              widthCm: true,
              gsm: true,
              qtyPerSet: true,
              qtyKg: true,
              pieceWeightGrams: true,
              costBreakupJson: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.QuoteSelect;

type Quote = Prisma.QuoteGetPayload<{ select: typeof quoteForItems }>;
type Refusal = { status: number; error: string };
const refused = (x: object): x is Refusal => 'error' in x;

async function loadQuote(quoteId: number, user: CurrentUser): Promise<Quote | Refusal> {
  const quote = await prisma.quote.findUnique({ where: { id: quoteId }, select: quoteForItems });
  if (!quote) return { status: 404, error: 'Quote not found' };
  return sees(quote, user) ? quote : { status: 403, error: NOT_VISIBLE };
}

/** Why the proformas of this quote can't be made or changed now by this person, or null if they can. */
function changeRefusal(quote: Quote, user: CurrentUser): Refusal | null {
  if (!mayHandle(quote, user)) return { status: 403, error: NOT_ALLOWED };
  if (!AFTER_SENDING.includes(quote.status)) return { status: 409, error: NOT_SENT };
  return null;
}

/** The quote's items, each with the pieces that proformas other than `exceptId` already cover. */
async function itemsToInvoice(quote: Quote, exceptId?: number): Promise<(QuotedItem & { onOthers: number })[]> {
  const others = await prisma.proformaInvoiceItem.findMany({
    where: { proforma: { quoteId: quote.id, status: 'ACTIVE', ...(exceptId ? { id: { not: exceptId } } : {}) } },
    select: { quoteLineId: true, itemIndex: true, qty: true },
  });
  const taken = quantitiesByItem(others);
  return quotedItems(quote).map((i) => ({ ...i, onOthers: taken.get(itemKey(i)) ?? 0 }));
}

const withItems = {
  items: { orderBy: { sortOrder: 'asc' } },
  createdBy: { select: { name: true } },
  updatedBy: { select: { name: true } },
} satisfies Prisma.ProformaInvoiceInclude;

async function loadProforma(id: number, user: CurrentUser) {
  const proforma = await prisma.proformaInvoice.findUnique({ where: { id }, include: withItems });
  if (!proforma) return { status: 404, error: 'Proforma invoice not found' };
  const quote = await loadQuote(proforma.quoteId, user);
  return refused(quote) ? quote : { proforma, quote };
}

async function forEditing({ proforma, quote }: { proforma: ProformaInvoice & { items: ProformaInvoiceItem[] }; quote: Quote }, user: CurrentUser) {
  return {
    proforma: { ...proforma, number: proformaNumber(proforma), total: totalOf(proforma.items) },
    quote: { id: quote.id, quoteNo: quote.quoteNo, customerName: quote.customer.name },
    quotedItems: await itemsToInvoice(quote, proforma.id),
    mayChange: proforma.status === 'ACTIVE' && can(user, 'proformas.edit') && !changeRefusal(quote, user),
    mayCancel: proforma.status === 'ACTIVE' && can(user, 'proformas.delete') && mayHandle(quote, user),
  };
}

// The proformas of one quote, newest first, and whether this person can add one.
proformasRouter.get('/', async (req, res) => {
  const quote = await loadQuote(Number(req.query.quoteId), req.user!);
  if (refused(quote)) return res.status(quote.status).json({ error: quote.error });
  const proformas = await prisma.proformaInvoice.findMany({ where: { quoteId: quote.id }, include: withItems, orderBy: { id: 'desc' } });
  const items = await itemsToInvoice(quote);
  res.json({
    proformas: proformas.map(({ items: rows, ...p }) => ({ ...p, number: proformaNumber(p), qty: rows.reduce((s, i) => s + i.qty, 0), total: totalOf(rows) })),
    quotedQty: items.reduce((s, i) => s + i.quotedQty, 0),
    leftQty: items.reduce((s, i) => s + Math.max(0, i.quotedQty - i.onOthers), 0),
    mayCreate: can(req.user!, 'proformas.add') && !changeRefusal(quote, req.user!),
  });
});

// A new proforma, filled in with whatever other proformas do not cover yet. Nothing is saved.
proformasRouter.get('/draft', requireRight('proformas.add'), async (req, res) => {
  const quote = await loadQuote(Number(req.query.quoteId), req.user!);
  if (refused(quote)) return res.status(quote.status).json({ error: quote.error });
  const refusal = changeRefusal(quote, req.user!);
  if (refusal) return res.status(refusal.status).json({ error: refusal.error });

  // The customer record holds no address, so the buyer's details come from their last proforma.
  const last = await prisma.proformaInvoice.findFirst({ where: { quote: { customerId: quote.customerId } }, orderBy: { id: 'desc' } });
  const bank = await prisma.generalSetting.findUnique({ where: { key: 'proformaBankDetails' } });
  const items = await itemsToInvoice(quote);
  res.json({
    proforma: {
      currency: quote.currency,
      buyerName: last?.buyerName ?? quote.customer.name,
      buyerAddress: last?.buyerAddress ?? null,
      consignee: last?.consignee ?? null,
      paymentTerms: quote.paymentTerms,
      deliveryTerms: computeFreightAllocation(quote).termsLabel ?? quote.freightTerms,
      portOfLoading: last?.portOfLoading ?? null,
      portOfDischarge: last?.portOfDischarge ?? null,
      otherTerms: STANDARD_TERMS.map(([label, text]) => `${label}: ${text}`).join('\n'),
      bankDetails: bank?.value || null,
      items: items.filter((i) => i.unitPrice != null && i.quotedQty > i.onOthers).map((i) => ({ ...i, delivery: null, qty: i.quotedQty - i.onOthers })),
    },
    quote: { id: quote.id, quoteNo: quote.quoteNo, customerName: quote.customer.name },
    quotedItems: items,
    mayChange: true,
    mayCancel: false,
  });
});

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
const day = (message: string) =>
  z.string().transform((v, ctx) => {
    const d = parseDay(v);
    if (!d) ctx.addIssue({ code: 'custom', message });
    return d as Date;
  });

const proformaSchema = z.object({
  piDate: day('pick a date'),
  validUntil: day('pick a date')
    .nullish()
    .transform((v) => v ?? null),
  buyerName: z.string().trim().min(1).max(200),
  buyerAddress: text(1000),
  consignee: text(1000),
  buyerOrderNo: text(100),
  paymentTerms: text(500),
  deliveryTerms: text(500),
  shipment: text(500),
  portOfLoading: text(200),
  portOfDischarge: text(200),
  otherTerms: text(4000),
  bankDetails: text(2000),
  items: z
    .array(
      z.object({
        // A row of the saved proforma to carry on from (keeps its price), or else an item of the quote.
        fromRowId: z.number().int().positive().nullish(),
        quoteLineId: z.number().int().positive().nullish(),
        itemIndex: z.number().int().nonnegative().nullish(),
        color: z.string().trim().min(1).max(200),
        articleRef: text(200),
        delivery: text(200),
        qty: z.number().int().positive().max(100_000_000),
      }),
    )
    .min(1, 'add at least one item')
    .max(500),
});
type ProformaInput = z.infer<typeof proformaSchema>;

// Prices, sizes and qualities are never taken from the browser: they come from the quote, or from the row
// as it was saved before.
function buildRows(input: ProformaInput['items'], quoted: QuotedItem[], saved: ProformaInvoiceItem[]) {
  const facts = ({ quoteLineId, itemIndex, itemName, quality, pileYarn, size, gsm, hsnCode, pieceWeightGrams, unitPrice }: ItemFacts): ItemFacts => ({
    quoteLineId,
    itemIndex,
    itemName,
    quality,
    pileYarn,
    size,
    gsm,
    hsnCode,
    pieceWeightGrams,
    unitPrice,
  });
  return input.map((row, sortOrder) => {
    const from = row.fromRowId
      ? saved.find((s) => s.id === row.fromRowId)
      : quoted.find((q) => q.quoteLineId === row.quoteLineId && q.itemIndex === row.itemIndex);
    if (!from) throw new RowError(`Item ${sortOrder + 1} is no longer in the quote or on this proforma. Refresh the page and try again.`);
    const { unitPrice } = from;
    if (unitPrice == null) throw new RowError(`Item ${sortOrder + 1} (${from.itemName}) has no price in the quote yet.`);
    return { ...facts({ ...from, unitPrice }), sortOrder, color: row.color, articleRef: row.articleRef, delivery: row.delivery, qty: row.qty };
  });
}
class RowError extends Error {}

// What the change history shows for the items: one line, readable, so a changed quantity stands out.
const itemsText = (rows: { itemName: string; size: string; color: string; qty: number; unitPrice: number }[]) =>
  rows.map((r) => `${r.itemName} ${r.size} ${r.color}: ${r.qty} at ${r.unitPrice.toFixed(2)}`).join('; ');

proformasRouter.post('/', requireRight('proformas.add'), async (req, res) => {
  const quote = await loadQuote(Number(req.body?.quoteId), req.user!);
  if (refused(quote)) return res.status(quote.status).json({ error: quote.error });
  const refusal = changeRefusal(quote, req.user!);
  if (refusal) return res.status(refusal.status).json({ error: refusal.error });
  const parsed = proformaSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const { items: input, ...fields } = parsed.data;
  let rows;
  try {
    rows = buildRows(input, quotedItems(quote), []);
  } catch (e) {
    if (e instanceof RowError) return res.status(409).json({ error: e.message });
    throw e;
  }

  const year = new Date().getFullYear();
  const userId = req.user!.userId;
  for (let attempt = 1; ; attempt++) {
    const used = await prisma.proformaInvoice.findMany({ where: { piNo: { startsWith: `PI-${year}-` } }, select: { piNo: true } });
    try {
      const proforma = await prisma.proformaInvoice.create({
        data: { ...fields, piNo: nextPiNo(year, used.map((u) => u.piNo)), quoteId: quote.id, currency: quote.currency, createdById: userId, updatedById: userId, items: { create: rows } },
        include: withItems,
      });
      await recordAuditLog({
        entityType: 'ProformaInvoice',
        entityId: proforma.id,
        entityLabel: `${proforma.piNo} (${quote.quoteNo})`,
        action: 'CREATE',
        before: null,
        after: { buyerName: proforma.buyerName, items: itemsText(proforma.items) },
        changedById: userId,
      });
      return res.status(201).json(await forEditing({ proforma, quote }, req.user!));
    } catch (e) {
      // Two people saving at the same moment were given the same number: take the next one.
      if (attempt < 5 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
      throw e;
    }
  }
});

proformasRouter.get('/:id', async (req, res) => {
  const found = await loadProforma(Number(req.params.id), req.user!);
  if (refused(found)) return res.status(found.status).json({ error: found.error });
  res.json(await forEditing(found, req.user!));
});

proformasRouter.put('/:id', requireRight('proformas.edit'), async (req, res) => {
  const found = await loadProforma(Number(req.params.id), req.user!);
  if (refused(found)) return res.status(found.status).json({ error: found.error });
  const { proforma: before, quote } = found;
  const refusal = changeRefusal(quote, req.user!);
  if (refusal) return res.status(refusal.status).json({ error: refusal.error });
  if (before.status === 'CANCELLED') return res.status(409).json({ error: 'This proforma invoice is cancelled. Create a new one instead.' });
  // Someone else saved it after this page was opened: their change must not disappear unseen.
  if (req.body?.updatedAt && new Date(req.body.updatedAt).getTime() !== before.updatedAt.getTime()) {
    return res.status(409).json({ error: `${before.updatedBy.name} has changed this proforma invoice since you opened it. Refresh the page to see it, then make your change again.` });
  }
  const parsed = proformaSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const { items: input, ...fields } = parsed.data;
  let rows;
  try {
    rows = buildRows(input, quotedItems(quote), before.items);
  } catch (e) {
    if (e instanceof RowError) return res.status(409).json({ error: e.message });
    throw e;
  }
  const userId = req.user!.userId;
  const proforma = await prisma.proformaInvoice.update({
    where: { id: before.id },
    data: {
      ...fields,
      updatedById: userId,
      ...(before.issuedAt ? { revision: before.revision + 1, issuedAt: null } : {}),
      items: { deleteMany: {}, create: rows },
    },
    include: withItems,
  });
  const logged = (p: typeof proforma) => ({ ...Object.fromEntries(Object.keys(fields).map((k) => [k, p[k as keyof typeof fields]])), items: itemsText(p.items) });
  await recordAuditLog({
    entityType: 'ProformaInvoice',
    entityId: proforma.id,
    entityLabel: `${proforma.piNo} (${quote.quoteNo})`,
    action: 'UPDATE',
    before: logged(before),
    after: logged(proforma),
    changedById: userId,
  });
  res.json(await forEditing({ proforma, quote }, req.user!));
});

// Cancelled, not deleted: the buyer may hold the paper, and its number is never used again.
proformasRouter.post('/:id/cancel', requireRight('proformas.delete'), async (req, res) => {
  const found = await loadProforma(Number(req.params.id), req.user!);
  if (refused(found)) return res.status(found.status).json({ error: found.error });
  const { proforma: before, quote } = found;
  if (!mayHandle(quote, req.user!)) return res.status(403).json({ error: NOT_ALLOWED });
  if (before.status === 'CANCELLED') return res.status(409).json({ error: 'This proforma invoice is already cancelled.' });
  const userId = req.user!.userId;
  const proforma = await prisma.proformaInvoice.update({ where: { id: before.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), updatedById: userId }, include: withItems });
  await recordAuditLog({
    entityType: 'ProformaInvoice',
    entityId: proforma.id,
    entityLabel: `${proforma.piNo} (${quote.quoteNo})`,
    action: 'UPDATE',
    before: { status: before.status },
    after: { status: proforma.status },
    changedById: userId,
  });
  res.json(await forEditing({ proforma, quote }, req.user!));
});

proformasRouter.get('/:id/pdf', async (req, res) => {
  const found = await loadProforma(Number(req.params.id), req.user!);
  if (refused(found)) return res.status(found.status).json({ error: found.error });
  const { proforma, quote } = found;
  const company = await prisma.generalSetting.findUnique({ where: { key: 'companyDetails' } });
  const { customerEnquiryNo } = await prisma.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { customerEnquiryNo: true } });
  // From here on this version may be with the buyer: the next change makes a new revision. Taking the PDF
  // is not an edit, so "updatedAt" stays as it is.
  if (!proforma.issuedAt) await prisma.proformaInvoice.update({ where: { id: proforma.id }, data: { issuedAt: new Date(), updatedAt: proforma.updatedAt } });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${proformaNumber(proforma)}.pdf"`);
  const doc = generateProformaPdf({ ...proforma, quote: { quoteNo: quote.quoteNo, customerEnquiryNo } }, company?.value ?? null);
  doc.pipe(res);
  doc.end();
});
