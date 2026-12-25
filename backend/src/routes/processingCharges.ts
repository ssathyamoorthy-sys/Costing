import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAny, requireAuth, requireRight } from '../middleware/auth';
import { addRemoval } from '../lib/masterRemoval';
import { recordAuditLog } from '../lib/auditLog';

export const processingChargesRouter = Router();
processingChargesRouter.use(requireAuth);

processingChargesRouter.get('/', requireAny('processingCharges.view', 'quotes.view'), async (_req, res) => {
  res.json(await prisma.processingCharge.findMany({ orderBy: { color: 'asc' } }));
});

const schema = z.object({ color: z.string().min(1), ratePerKg: z.number().nonnegative() });

processingChargesRouter.post('/', requireRight('processingCharges.add'), async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const charge = await prisma.processingCharge.create({ data: parsed.data });
  await recordAuditLog({
    entityType: 'ProcessingCharge',
    entityId: charge.id,
    entityLabel: charge.color,
    action: 'CREATE',
    before: null,
    after: parsed.data,
    changedById: req.user!.userId,
  });
  res.status(201).json(charge);
});

processingChargesRouter.put('/:id', requireRight('processingCharges.edit'), async (req, res) => {
  const parsed = schema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const id = Number(req.params.id);
  const before = await prisma.processingCharge.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });

  const charge = await prisma.processingCharge.update({ where: { id }, data: parsed.data });
  await recordAuditLog({
    entityType: 'ProcessingCharge',
    entityId: charge.id,
    entityLabel: charge.color,
    action: 'UPDATE',
    before,
    after: parsed.data,
    changedById: req.user!.userId,
  });
  res.json(charge);
});

// A set names its colour, and is priced with the charge of that name.
addRemoval(processingChargesRouter, {
  right: 'processingCharges.delete',
  entityType: 'ProcessingCharge',
  label: (c: { color: string }) => c.color,
  find: (id) => prisma.processingCharge.findUnique({ where: { id } }),
  inUse: async (_id, { color }: { color: string }) => !!((await prisma.quoteLine.findFirst({ where: { color }, select: { id: true } })) ?? (await prisma.quoteTemplate.findFirst({ where: { color }, select: { id: true } }))),
  remove: (id) => prisma.processingCharge.delete({ where: { id } }),
  setActive: (id, active) => prisma.processingCharge.update({ where: { id }, data: { active } }),
});
