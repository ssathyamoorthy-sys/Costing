import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAll, requireAny, requireAuth, requireRight } from '../middleware/auth';
import { recordAuditLog } from '../lib/auditLog';
import { addRemoval, anyLinked } from '../lib/masterRemoval';
import { can } from '../lib/rights';
import { resolveCurrentRate } from '../lib/rates';
import { parseDay, startOfDay } from '../lib/dates';
import { emailOthers, notifyUser, notifyWhoever } from '../lib/notify';
import { buildWorkbook, parseWorkbookSheet } from '../xlsx/helpers';
import { numberCell } from '../xlsx/importValues';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export const rawMaterialsRouter = Router();
rawMaterialsRouter.use(requireAuth);

// --- Raw material catalogue (the list of yarn types) ---

// Quotes and products are made from this list, and reports use it, so whoever works on those reads it as well.
const readers = requireAny('rawMaterials.view', 'products.view', 'quotes.view', 'reports.view');

rawMaterialsRouter.get('/', readers, async (_req, res) => {
  const materials = await prisma.rawMaterial.findMany({ orderBy: { code: 'asc' } });
  const withRates = await Promise.all(
    materials.map(async (m) => ({ ...m, currentRate: await resolveCurrentRate(m.id) })),
  );
  res.json(withRates);
});

const materialSchema = z.object({
  code: z.string().min(1),
  description: z.string().optional(),
});

rawMaterialsRouter.post('/', requireRight('rawMaterials.add'), async (req, res) => {
  const parsed = materialSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const material = await prisma.rawMaterial.create({ data: parsed.data });
  await recordAuditLog({ entityType: 'RawMaterial', entityId: material.id, entityLabel: material.code, action: 'CREATE', before: null, after: parsed.data, changedById: req.user!.userId });
  res.status(201).json(material);
});

rawMaterialsRouter.put('/:id', requireRight('rawMaterials.edit'), async (req, res) => {
  const parsed = materialSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const id = Number(req.params.id);
  const before = await prisma.rawMaterial.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });
  const material = await prisma.rawMaterial.update({ where: { id }, data: parsed.data });
  await recordAuditLog({ entityType: 'RawMaterial', entityId: id, entityLabel: material.code, action: 'UPDATE', before, after: parsed.data, changedById: req.user!.userId });
  res.json(material);
});

addRemoval(rawMaterialsRouter, {
  right: 'rawMaterials.delete',
  entityType: 'RawMaterial',
  label: (m: { code: string }) => m.code,
  find: (id) => prisma.rawMaterial.findUnique({ where: { id } }),
  inUse: async (id) => anyLinked(await prisma.rawMaterial.findUnique({ where: { id }, select: { _count: { select: { components: true, segmentYarn: true, overrides: true, templateSegmentYarn: true } } } })),
  remove: (id) => prisma.$transaction([prisma.rawMaterialRate.deleteMany({ where: { rawMaterialId: id } }), prisma.rawMaterial.delete({ where: { id } })]),
  setActive: (id, active) => prisma.rawMaterial.update({ where: { id }, data: { active } }),
});

// --- Bulk import / export (xlsx) ---

rawMaterialsRouter.get('/export.xlsx', requireRight('rawMaterials.edit'), async (_req, res) => {
  const materials = await prisma.rawMaterial.findMany({ where: { active: true }, orderBy: { code: 'asc' } });
  const rows = await Promise.all(
    materials.map(async (m) => {
      const rate = await resolveCurrentRate(m.id);
      return { code: m.code, description: m.description ?? '', pricePerKg: rate?.pricePerKg ?? '' };
    }),
  );
  const wb = buildWorkbook([
    {
      name: 'RawMaterials',
      columns: [
        { header: 'code', key: 'code', width: 20 },
        { header: 'description', key: 'description', width: 30 },
        { header: 'pricePerKg', key: 'pricePerKg', width: 15 },
      ],
      rows,
    },
  ]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="raw_materials.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

// A price in the sheet becomes the rate in use at once, without a separate approval.
rawMaterialsRouter.post('/import', requireAll('rawMaterials.add', 'rawMaterials.edit', 'rawMaterials.approveRates'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });
  try {
    const rows = await parseWorkbookSheet(req.file.buffer, 'RawMaterials');
    // Read every price first, so a typing mistake stops the import before anything is saved.
    const prices = new Map(rows.map((row) => [row, numberCell(row, 'pricePerKg', `Raw material "${row.code?.trim()}"`)]));
    let created = 0;
    let updated = 0;
    let ratesAdded = 0;
    for (const row of rows) {
      const code = row.code?.trim();
      if (!code) continue;
      const existing = await prisma.rawMaterial.findUnique({ where: { code } });
      const material = existing
        ? await prisma.rawMaterial.update({ where: { code }, data: { description: row.description || existing.description, active: true } })
        : await prisma.rawMaterial.create({ data: { code, description: row.description || undefined } });
      if (existing) updated++;
      else created++;
      await recordAuditLog({
        entityType: 'RawMaterial',
        entityId: material.id,
        entityLabel: code,
        action: existing ? 'UPDATE' : 'CREATE',
        before: existing,
        after: { code, description: material.description, active: true },
        changedById: req.user!.userId,
      });

      const price = prices.get(row) ?? 0;
      if (price > 0) {
        const current = await resolveCurrentRate(material.id);
        if (!current || current.pricePerKg !== price) {
          await prisma.rawMaterialRate.updateMany({
            where: { rawMaterialId: material.id, status: 'APPROVED', validTo: null },
            data: { validTo: new Date() },
          });
          await prisma.rawMaterialRate.create({
            data: {
              rawMaterialId: material.id,
              pricePerKg: price,
              validFrom: new Date(),
              status: 'APPROVED',
              enteredById: req.user!.userId,
              approvedById: req.user!.userId,
              approvedAt: new Date(),
            },
          });
          ratesAdded++;
        }
      }
    }
    res.json({ created, updated, ratesAdded, totalRows: rows.length });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

// --- Rates: whoever may enter them submits, whoever may approve them approves or rejects ---

rawMaterialsRouter.get('/rates/pending', requireRight('rawMaterials.approveRates'), async (_req, res) => {
  const rates = await prisma.rawMaterialRate.findMany({
    where: { status: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    include: { rawMaterial: true, enteredBy: { select: { name: true } } },
  });
  res.json(rates);
});

rawMaterialsRouter.get('/:id/rates', readers, async (req, res) => {
  const rates = await prisma.rawMaterialRate.findMany({
    where: { rawMaterialId: Number(req.params.id) },
    orderBy: { createdAt: 'desc' },
    include: { enteredBy: { select: { name: true } }, approvedBy: { select: { name: true } } },
  });
  res.json(rates);
});

const newRateSchema = z.object({
  pricePerKg: z.number().positive(),
  validFrom: z.string().min(1),
  validTo: z.string().min(1).optional().nullable(),
});

rawMaterialsRouter.post('/:id/rates', requireRight('rawMaterials.enterRates'), async (req, res) => {
  const parsed = newRateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const validFrom = parseDay(parsed.data.validFrom);
  const validTo = parsed.data.validTo ? parseDay(parsed.data.validTo) : null;
  if (!validFrom || (parsed.data.validTo && !validTo)) return res.status(400).json({ error: 'Pick valid dates for this rate.' });
  if (validTo && startOfDay(validTo) < startOfDay(validFrom)) return res.status(400).json({ error: 'Valid to must be on or after valid from.' });

  const rawMaterialId = Number(req.params.id);
  const material = await prisma.rawMaterial.findUnique({ where: { id: rawMaterialId } });
  if (!material) return res.status(404).json({ error: 'Raw material not found' });
  const rate = await prisma.rawMaterialRate.create({
    data: {
      rawMaterialId,
      pricePerKg: parsed.data.pricePerKg,
      validFrom,
      validTo,
      status: 'PENDING',
      enteredById: req.user!.userId,
    },
  });

  await notifyWhoever(
    (u) => can(u, 'rawMaterials.approveRates'),
    'rateSubmitted',
    'Rate approval needed',
    `New rate ₹${parsed.data.pricePerKg}/kg submitted for "${material.code}" - awaiting your approval.`,
    { orAdmin: true },
  );
  await emailOthers('rateSubmitted', 'Rate approval needed', `New rate ₹${parsed.data.pricePerKg}/kg submitted for "${material.code}", waiting for approval.`);

  res.status(201).json(rate);
});

rawMaterialsRouter.post('/rates/:rateId/approve', requireRight('rawMaterials.approveRates'), async (req, res) => {
  const rateId = Number(req.params.rateId);
  const toApprove = await prisma.rawMaterialRate.findUnique({ where: { id: rateId } });
  if (!toApprove) return res.status(404).json({ error: 'Rate not found' });
  if (toApprove.status !== 'PENDING') return res.status(409).json({ error: `This rate was already ${toApprove.status.toLowerCase()}. Refresh to see the latest.` });

  // Close out any still-open approved rate for the same material so "current rate"
  // is never ambiguous between two open-ended APPROVED rows.
  await prisma.rawMaterialRate.updateMany({
    where: {
      rawMaterialId: toApprove.rawMaterialId,
      status: 'APPROVED',
      validTo: null,
      id: { not: rateId },
    },
    data: { validTo: toApprove.validFrom },
  });

  const { rawMaterial, ...rate } = await prisma.rawMaterialRate.update({
    where: { id: rateId },
    data: { status: 'APPROVED', approvedById: req.user!.userId, approvedAt: new Date() },
    include: { rawMaterial: { select: { code: true } } },
  });

  await notifyUser(rate.enteredById, 'rateDecided', 'Rate approved', `Your submitted rate ₹${rate.pricePerKg}/kg was approved.`);
  await emailOthers('rateDecided', 'Rate approved', `The rate ₹${rate.pricePerKg}/kg for "${rawMaterial.code}" was approved.`);
  res.json(rate);
});

rawMaterialsRouter.post('/rates/:rateId/reject', requireRight('rawMaterials.approveRates'), async (req, res) => {
  const rateId = Number(req.params.rateId);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
  const toReject = await prisma.rawMaterialRate.findUnique({ where: { id: rateId } });
  if (!toReject) return res.status(404).json({ error: 'Rate not found' });
  if (toReject.status !== 'PENDING') return res.status(409).json({ error: `This rate was already ${toReject.status.toLowerCase()}. Refresh to see the latest.` });
  const { rawMaterial, ...rate } = await prisma.rawMaterialRate.update({
    where: { id: rateId },
    data: { status: 'REJECTED', approvedById: req.user!.userId, approvedAt: new Date(), rejectReason: reason },
    include: { rawMaterial: { select: { code: true } } },
  });

  const why = reason ? ` Reason: ${reason}` : '';
  await notifyUser(rate.enteredById, 'rateDecided', 'Rate rejected', `Your submitted rate ₹${rate.pricePerKg}/kg was rejected.${why}`);
  await emailOthers('rateDecided', 'Rate rejected', `The rate ₹${rate.pricePerKg}/kg for "${rawMaterial.code}" was rejected.${why}`);
  res.json(rate);
});
