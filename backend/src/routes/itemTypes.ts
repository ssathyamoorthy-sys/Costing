import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAny, requireAuth, requireRight } from '../middleware/auth';
import { recordAuditLog } from '../lib/auditLog';
import { addRemoval, anyLinked } from '../lib/masterRemoval';

export const itemTypesRouter = Router();
itemTypesRouter.use(requireAuth);

itemTypesRouter.get('/', requireAny('itemTypes.view', 'quotes.view'), async (_req, res) => {
  res.json(await prisma.itemType.findMany({ orderBy: { name: 'asc' } }));
});

const schema = z.object({
  name: z.string().min(1),
  stitchingCostPerKg: z.number().nonnegative(),
  packingCostPerKg: z.number().nonnegative(),
  // How items of this type are sized: DIMENSIONS (default, towels) or FABRIC_CONSUMPTION
  // (garments, e.g. bathrobes) - see schema.prisma.
  sizingMethod: z.enum(['DIMENSIONS', 'FABRIC_CONSUMPTION']).optional(),
  // Alternative to stitchingCostPerKg for garments - a flat per-piece labor cost.
  stitchingCostPerPiece: z.number().nonnegative().optional(),
});

itemTypesRouter.post('/', requireRight('itemTypes.add'), async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const itemType = await prisma.itemType.create({ data: parsed.data });
  await recordAuditLog({ entityType: 'ItemType', entityId: itemType.id, entityLabel: itemType.name, action: 'CREATE', before: null, after: parsed.data, changedById: req.user!.userId });
  res.status(201).json(itemType);
});

itemTypesRouter.put('/:id', requireRight('itemTypes.edit'), async (req, res) => {
  const parsed = schema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const id = Number(req.params.id);
  const before = await prisma.itemType.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });
  const itemType = await prisma.itemType.update({ where: { id }, data: parsed.data });
  await recordAuditLog({ entityType: 'ItemType', entityId: id, entityLabel: itemType.name, action: 'UPDATE', before, after: parsed.data, changedById: req.user!.userId });
  res.json(itemType);
});

addRemoval(itemTypesRouter, {
  right: 'itemTypes.delete',
  entityType: 'ItemType',
  label: (t: { name: string }) => t.name,
  find: (id) => prisma.itemType.findUnique({ where: { id } }),
  inUse: async (id) => anyLinked(await prisma.itemType.findUnique({ where: { id }, select: { _count: { select: { quoteLineItems: true, templateItems: true, designs: true } } } })),
  remove: (id) => prisma.itemType.delete({ where: { id } }),
  setActive: (id, active) => prisma.itemType.update({ where: { id }, data: { active } }),
});
