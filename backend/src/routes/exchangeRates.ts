import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAny, requireAuth, requireRight } from '../middleware/auth';
import { endOfDay, parseDay } from '../lib/dates';
import { getCurrentExchangeRates } from '../lib/exchangeRates';
import { recordAuditLog } from '../lib/auditLog';

export const exchangeRatesRouter = Router();
exchangeRatesRouter.use(requireAuth);

const readers = requireAny('exchangeRates.view', 'quotes.view');

exchangeRatesRouter.get('/', readers, async (_req, res) => {
  res.json(await prisma.exchangeRate.findMany({ orderBy: [{ currency: 'asc' }, { validFrom: 'desc' }] }));
});

exchangeRatesRouter.get('/current', readers, async (_req, res) => {
  res.json(await getCurrentExchangeRates());
});

const schema = z.object({
  currency: z.enum(['USD', 'GBP', 'EUR']),
  ratePerInr: z.number().positive(),
  validFrom: z.string().min(1),
});

exchangeRatesRouter.post('/', requireRight('exchangeRates.add'), async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const validFrom = parseDay(parsed.data.validFrom);
  if (!validFrom) return res.status(400).json({ error: 'Pick a valid date for this rate.' });
  const rate = await prisma.exchangeRate.create({
    data: {
      currency: parsed.data.currency,
      ratePerInr: parsed.data.ratePerInr,
      validFrom,
      enteredById: req.user!.userId,
    },
  });
  // A change of rate is normally a new row. enteredById already captures who, but logging here too keeps
  // it in the one unified change-log report alongside the other masters.
  await recordAuditLog({
    entityType: 'ExchangeRate',
    entityId: rate.id,
    entityLabel: rate.currency,
    action: 'CREATE',
    before: null,
    after: { currency: rate.currency, ratePerInr: rate.ratePerInr, validFrom: rate.validFrom },
    changedById: req.user!.userId,
  });
  res.status(201).json(rate);
});

// --- Correcting or removing a rate entered by mistake. Saved quotes keep the rate they were priced with. ---

/** Would this currency be left without a rate in use today? Then its quotes couldn't be priced. */
async function leavesNoRate(currency: string, changedId: number, startsOn?: Date): Promise<boolean> {
  const today = endOfDay(new Date());
  if (startsOn && startsOn <= today) return false;
  return !(await prisma.exchangeRate.findFirst({ where: { currency, id: { not: changedId }, validFrom: { lte: today } }, select: { id: true } }));
}

exchangeRatesRouter.put('/:id', requireRight('exchangeRates.edit'), async (req, res) => {
  const parsed = schema.pick({ ratePerInr: true, validFrom: true }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const validFrom = parseDay(parsed.data.validFrom);
  if (!validFrom) return res.status(400).json({ error: 'Pick a valid date for this rate.' });
  const id = Number(req.params.id);
  const before = await prisma.exchangeRate.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });
  if (await leavesNoRate(before.currency, id, validFrom)) return res.status(409).json({ error: `${before.currency} would have no rate in use today. Pick today or an earlier day, or add another rate first.` });

  const after = { ratePerInr: parsed.data.ratePerInr, validFrom };
  const rate = await prisma.exchangeRate.update({ where: { id }, data: after });
  await recordAuditLog({ entityType: 'ExchangeRate', entityId: id, entityLabel: rate.currency, action: 'UPDATE', before, after, changedById: req.user!.userId });
  res.json(rate);
});

exchangeRatesRouter.delete('/:id', requireRight('exchangeRates.delete'), async (req, res) => {
  const id = Number(req.params.id);
  const before = await prisma.exchangeRate.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });
  if (await leavesNoRate(before.currency, id)) return res.status(409).json({ error: `This is the only ${before.currency} rate in use. Add another one before deleting it.` });
  await prisma.exchangeRate.delete({ where: { id } });
  await recordAuditLog({ entityType: 'ExchangeRate', entityId: id, entityLabel: before.currency, action: 'DELETE', before, after: null, changedById: req.user!.userId });
  res.json({ message: `The ${before.currency} rate was deleted.` });
});
