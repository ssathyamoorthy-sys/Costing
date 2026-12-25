import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAuth, requireRole } from '../middleware/auth';
import { recordAuditLog } from '../lib/auditLog';

export const generalSettingsRouter = Router();
generalSettingsRouter.use(requireAuth);

generalSettingsRouter.get('/', async (_req, res) => {
  res.json(await prisma.generalSetting.findMany({ orderBy: { key: 'asc' } }));
});

const schema = z.object({ key: z.string().min(1), value: z.string().trim().min(1) });

generalSettingsRouter.put('/:key', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const parsed = schema.pick({ value: true }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const key = req.params.key;
  // Every quote is priced with this figure, so "1O" or "12,5" must never be stored as it.
  if (key === 'freightExportPerKg' && !(Number(parsed.data.value) >= 0)) {
    return res.status(400).json({ error: 'Export freight must be a number, 0 or more.' });
  }

  const before = await prisma.generalSetting.findUnique({ where: { key } });
  const setting = await prisma.generalSetting.upsert({
    where: { key },
    update: { value: parsed.data.value },
    create: { key, value: parsed.data.value },
  });
  await recordAuditLog({
    entityType: 'GeneralSetting',
    entityId: setting.id,
    entityLabel: setting.key,
    action: before ? 'UPDATE' : 'CREATE',
    before: before ? { value: before.value } : null,
    after: { value: setting.value },
    changedById: req.user!.userId,
  });
  res.json(setting);
});
