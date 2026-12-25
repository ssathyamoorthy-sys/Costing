import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAny, requireAuth, requireRight } from '../middleware/auth';
import { recordAuditLog } from '../lib/auditLog';
import { addRemoval, anyLinked } from '../lib/masterRemoval';

export const accessoryTypesRouter = Router();
accessoryTypesRouter.use(requireAuth);

accessoryTypesRouter.get('/', requireAny('accessoryTypes.view', 'products.view', 'quotes.view'), async (_req, res) => {
  res.json(await prisma.accessoryType.findMany({ orderBy: { name: 'asc' } }));
});

const schema = z.object({ name: z.string().min(1) });

accessoryTypesRouter.post('/', requireRight('accessoryTypes.add'), async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const accessoryType = await prisma.accessoryType.create({ data: parsed.data });
  await recordAuditLog({ entityType: 'AccessoryType', entityId: accessoryType.id, entityLabel: accessoryType.name, action: 'CREATE', before: null, after: parsed.data, changedById: req.user!.userId });
  res.status(201).json(accessoryType);
});

accessoryTypesRouter.put('/:id', requireRight('accessoryTypes.edit'), async (req, res) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const id = Number(req.params.id);
  const before = await prisma.accessoryType.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });
  const accessoryType = await prisma.accessoryType.update({ where: { id }, data: parsed.data });
  await recordAuditLog({ entityType: 'AccessoryType', entityId: id, entityLabel: accessoryType.name, action: 'UPDATE', before, after: parsed.data, changedById: req.user!.userId });
  res.json(accessoryType);
});

addRemoval(accessoryTypesRouter, {
  right: 'accessoryTypes.delete',
  entityType: 'AccessoryType',
  label: (a: { name: string }) => a.name,
  find: (id) => prisma.accessoryType.findUnique({ where: { id } }),
  inUse: async (id) => anyLinked(await prisma.accessoryType.findUnique({ where: { id }, select: { _count: { select: { productDefaults: true, quoteLineItemOverrides: true, templateItemOverrides: true } } } })),
  remove: (id) => prisma.accessoryType.delete({ where: { id } }),
  setActive: (id, active) => prisma.accessoryType.update({ where: { id }, data: { active } }),
});
