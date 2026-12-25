import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAny, requireAuth, requireRight } from '../middleware/auth';
import { addRemoval, anyLinked } from '../lib/masterRemoval';
import { recordAuditLog } from '../lib/auditLog';

export const hsnCodesRouter = Router();
hsnCodesRouter.use(requireAuth);

hsnCodesRouter.get('/', requireAny('hsnCodes.view', 'quotes.view'), async (_req, res) => {
  res.json(await prisma.hsnCode.findMany({ orderBy: { description: 'asc' } }));
});

const schema = z.object({
  description: z.string().min(1),
  hsCode: z.string().min(1),
  uom: z.string().min(1),
  dbkPct: z.number().nonnegative(),
  rosctlRodepPct: z.number().nonnegative(),
});

hsnCodesRouter.post('/', requireRight('hsnCodes.add'), async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const hsn = await prisma.hsnCode.create({ data: parsed.data });
  await recordAuditLog({
    entityType: 'HsnCode',
    entityId: hsn.id,
    entityLabel: `${hsn.hsCode} - ${hsn.description}`,
    action: 'CREATE',
    before: null,
    after: parsed.data,
    changedById: req.user!.userId,
  });
  res.status(201).json(hsn);
});

hsnCodesRouter.put('/:id', requireRight('hsnCodes.edit'), async (req, res) => {
  const parsed = schema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const id = Number(req.params.id);
  const before = await prisma.hsnCode.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });

  const hsn = await prisma.hsnCode.update({ where: { id }, data: parsed.data });
  await recordAuditLog({
    entityType: 'HsnCode',
    entityId: hsn.id,
    entityLabel: `${hsn.hsCode} - ${hsn.description}`,
    action: 'UPDATE',
    before,
    after: parsed.data,
    changedById: req.user!.userId,
  });
  res.json(hsn);
});

addRemoval(hsnCodesRouter, {
  right: 'hsnCodes.delete',
  entityType: 'HsnCode',
  label: (h: { hsCode: string; description: string }) => `${h.hsCode} - ${h.description}`,
  find: (id) => prisma.hsnCode.findUnique({ where: { id } }),
  inUse: async (id) => anyLinked(await prisma.hsnCode.findUnique({ where: { id }, select: { _count: { select: { quoteLineItems: true } } } })),
  remove: (id) => prisma.hsnCode.delete({ where: { id } }),
  setActive: (id, active) => prisma.hsnCode.update({ where: { id }, data: { active } }),
});
