import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAll, requireAny, requireAuth, requireRight } from '../middleware/auth';
import { addRemoval, anyLinked } from '../lib/masterRemoval';
import { validateMixing } from '../costing/engine';
import { SOURCING_TYPES, type SourcingType } from '../costing/sourcing';
import { buildWorkbook, parseWorkbookSheet } from '../xlsx/helpers';
import { recordAuditLog } from '../lib/auditLog';
import { asPercent, numberCell, percentCell, textCell } from '../xlsx/importValues';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export const productsRouter = Router();
productsRouter.use(requireAuth);

// Quotes are made from products, and a scenario rule or a report can be about one, so whoever works on those reads
// them as well.
const readers = requireAny('products.view', 'quotes.view', 'scenarioRules.view', 'reports.view');

productsRouter.get('/', readers, async (_req, res) => {
  const products = await prisma.product.findMany({
    include: {
      yarnComponents: { include: { rawMaterial: true } },
      accessories: { include: { accessoryType: true } },
    },
    orderBy: { code: 'asc' },
  });
  res.json(products);
});

// Dashboard notification count: active products that can't actually be costed yet - no
// yarn recipe at all, or one whose mixing % doesn't add up to 100 (the same tolerance
// computeSet warns about when a quote is built off this product).
// NOTE: this fixed-path route (and export.xlsx below) must stay registered before GET
// /:id, otherwise Express matches them as the :id param.
productsRouter.get('/incomplete-count', requireRight('products.edit'), async (_req, res) => {
  const products = await prisma.product.findMany({
    where: { active: true },
    include: { yarnComponents: true },
  });
  const count = products.filter((p) => p.yarnComponents.length === 0 || !validateMixing(p.yarnComponents).ok).length;
  res.json({ count });
});

productsRouter.get('/export.xlsx', requireRight('products.edit'), async (_req, res) => {
  const products = await prisma.product.findMany({
    where: { active: true },
    include: { yarnComponents: { include: { rawMaterial: true } } },
    orderBy: { code: 'asc' },
  });

  const productRows = products.map((p) => ({
    code: p.code,
    name: p.name ?? '',
    sourcingType: p.sourcingType,
    weavingWastagePct: asPercent(p.weavingWastagePct),
    weavingSizingCostPerKg: p.weavingSizingCostPerKg,
    firstVelourCharges: p.firstVelourCharges,
    firstVelourLossPct: asPercent(p.firstVelourLossPct),
    secondVelourCharges: p.secondVelourCharges,
    secondVelourLossPct: asPercent(p.secondVelourLossPct),
    weightLossPct: asPercent(p.weightLossPct),
    transportLocalPerKg: p.transportLocalPerKg,
    rejectionPct: asPercent(p.rejectionPct),
    secondRejectionPct: asPercent(p.secondRejectionPct),
    colorMethod: p.colorMethod,
    yarnDyeingProcessLossPct: asPercent(p.yarnDyeingProcessLossPct),
    washingCostPerKg: p.washingCostPerKg,
    washingLossPct: asPercent(p.washingLossPct),
  }));

  const yarnRows = products.flatMap((p) =>
    p.yarnComponents.map((c) => ({
      productCode: p.code,
      slot: c.slot,
      rawMaterialCode: c.rawMaterial.code,
      mixingPct: c.mixingPct,
      dyeingCostPerKg: c.dyeingCostPerKg,
      dyeVariant: c.dyeVariant ?? '',
    })),
  );

  const wb = buildWorkbook([
    {
      name: 'Products',
      columns: [
        { header: 'code', key: 'code' },
        { header: 'name', key: 'name', width: 26 },
        { header: 'sourcingType', key: 'sourcingType', width: 22 },
        { header: 'weavingWastagePct', key: 'weavingWastagePct', width: 16 },
        { header: 'weavingSizingCostPerKg', key: 'weavingSizingCostPerKg', width: 20 },
        { header: 'firstVelourCharges', key: 'firstVelourCharges', width: 16 },
        { header: 'firstVelourLossPct', key: 'firstVelourLossPct', width: 16 },
        { header: 'secondVelourCharges', key: 'secondVelourCharges', width: 16 },
        { header: 'secondVelourLossPct', key: 'secondVelourLossPct', width: 16 },
        { header: 'weightLossPct', key: 'weightLossPct', width: 14 },
        { header: 'transportLocalPerKg', key: 'transportLocalPerKg', width: 16 },
        { header: 'rejectionPct', key: 'rejectionPct', width: 14 },
        { header: 'secondRejectionPct', key: 'secondRejectionPct', width: 18 },
        { header: 'colorMethod', key: 'colorMethod', width: 14 },
        { header: 'yarnDyeingProcessLossPct', key: 'yarnDyeingProcessLossPct', width: 24 },
        { header: 'washingCostPerKg', key: 'washingCostPerKg', width: 18 },
        { header: 'washingLossPct', key: 'washingLossPct', width: 16 },
      ],
      rows: productRows,
    },
    {
      name: 'YarnComponents',
      columns: [
        { header: 'productCode', key: 'productCode', width: 16 },
        { header: 'slot', key: 'slot', width: 14 },
        { header: 'rawMaterialCode', key: 'rawMaterialCode', width: 18 },
        { header: 'mixingPct', key: 'mixingPct', width: 12 },
        { header: 'dyeingCostPerKg', key: 'dyeingCostPerKg', width: 16 },
        { header: 'dyeVariant', key: 'dyeVariant', width: 16 },
      ],
      rows: yarnRows,
    },
  ]);

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="products.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

productsRouter.post('/import', requireAll('products.add', 'products.edit'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });
  try {
    const productRows = await parseWorkbookSheet(req.file.buffer, 'Products');
    const yarnRows = await parseWorkbookSheet(req.file.buffer, 'YarnComponents');

    const rawMaterials = await prisma.rawMaterial.findMany();
    const rawMaterialByCode = new Map(rawMaterials.map((m) => [m.code.toLowerCase(), m]));

    const existingByCode = new Map((await prisma.product.findMany({ include: { yarnComponents: true } })).map((p) => [p.code, p]));

    interface YarnRow {
      slot: string;
      rawMaterialId: number;
      mixingPct: number;
      dyeingCostPerKg?: number;
      dyeVariant?: string;
    }
    const yarnByProductCode = new Map<string, YarnRow[]>();
    for (const row of yarnRows) {
      const code = textCell(row, 'productCode');
      if (!code) continue;
      const material = rawMaterialByCode.get((row.rawMaterialCode || '').trim().toLowerCase());
      if (!material) throw new Error(`YarnComponents row for "${code}": raw material "${row.rawMaterialCode}" not found`);
      const at = `YarnComponents row for "${code}"`;
      const slot = textCell(row, 'slot') ?? '';
      const dyeVariant = textCell(row, 'dyeVariant');
      // A sheet exported before the dyeing columns existed keeps the dyeing cost already on file.
      const onFile = existingByCode.get(code)?.yarnComponents.find((c) => c.slot === slot && c.rawMaterialId === material.id && (!dyeVariant || c.dyeVariant === dyeVariant));
      const list = yarnByProductCode.get(code) ?? [];
      list.push({
        slot,
        rawMaterialId: material.id,
        mixingPct: numberCell(row, 'mixingPct', at) ?? 0,
        dyeingCostPerKg: numberCell(row, 'dyeingCostPerKg', at) ?? onFile?.dyeingCostPerKg ?? undefined,
        dyeVariant: dyeVariant ?? onFile?.dyeVariant ?? undefined,
      });
      yarnByProductCode.set(code, list);
    }

    const warnings: string[] = [];
    // The whole workbook is read and checked first, so a mistake half way down can't leave some products
    // imported and others not.
    const ready = productRows.flatMap((row) => {
      const code = textCell(row, 'code');
      if (!code) return [];
      const at = `Product "${code}"`;

      const yarnComponents = yarnByProductCode.get(code) ?? [];
      if (yarnComponents.length > 0) {
        const mixing = validateMixing(yarnComponents);
        if (!mixing.ok) warnings.push(`${at}: yarn mixing % totals ${mixing.total}, expected 100.`);
      }

      // Blank/missing column (e.g. a workbook exported before that column existed) leaves an
      // existing product's value untouched rather than resetting it.
      const oneOf = <T extends string>(column: string, options: readonly T[]): T | undefined => {
        const v = textCell(row, column)?.toUpperCase();
        if (!v) return undefined;
        if ((options as readonly string[]).includes(v)) return v as T;
        warnings.push(`${at}: unknown ${column} "${row[column]}" - left unchanged.`);
        return undefined;
      };
      const data = {
        name: textCell(row, 'name'),
        sourcingType: oneOf<SourcingType>('sourcingType', SOURCING_TYPES),
        colorMethod: oneOf('colorMethod', ['PIECE_DYED', 'YARN_DYED'] as const),
        weavingWastagePct: percentCell(row, 'weavingWastagePct', at),
        weavingSizingCostPerKg: numberCell(row, 'weavingSizingCostPerKg', at),
        firstVelourCharges: numberCell(row, 'firstVelourCharges', at),
        firstVelourLossPct: percentCell(row, 'firstVelourLossPct', at),
        secondVelourCharges: numberCell(row, 'secondVelourCharges', at),
        secondVelourLossPct: percentCell(row, 'secondVelourLossPct', at),
        weightLossPct: percentCell(row, 'weightLossPct', at),
        transportLocalPerKg: numberCell(row, 'transportLocalPerKg', at),
        rejectionPct: percentCell(row, 'rejectionPct', at),
        secondRejectionPct: percentCell(row, 'secondRejectionPct', at),
        yarnDyeingProcessLossPct: percentCell(row, 'yarnDyeingProcessLossPct', at),
        washingCostPerKg: numberCell(row, 'washingCostPerKg', at),
        washingLossPct: percentCell(row, 'washingLossPct', at),
      };
      return [{ code, data, yarnComponents }];
    });

    let created = 0;
    let updated = 0;
    for (const { code, data, yarnComponents } of ready) {
      const existing = existingByCode.get(code);
      const recipe = yarnComponents.length > 0 ? { create: yarnComponents } : undefined;
      let productId: number;
      if (existing) {
        // One step: the old recipe is never gone without the new one in its place.
        await prisma.product.update({ where: { id: existing.id }, data: { ...data, active: true, ...(recipe ? { yarnComponents: { deleteMany: {}, ...recipe } } : {}) } });
        productId = existing.id;
        updated++;
      } else {
        const required = {
          weavingWastagePct: data.weavingWastagePct ?? 0,
          weavingSizingCostPerKg: data.weavingSizingCostPerKg ?? 0,
          firstVelourCharges: data.firstVelourCharges ?? 0,
          firstVelourLossPct: data.firstVelourLossPct ?? 0,
          secondVelourCharges: data.secondVelourCharges ?? 0,
          secondVelourLossPct: data.secondVelourLossPct ?? 0,
          weightLossPct: data.weightLossPct ?? 0,
          transportLocalPerKg: data.transportLocalPerKg ?? 0,
          rejectionPct: data.rejectionPct ?? 0,
        };
        productId = (await prisma.product.create({ data: { ...data, ...required, code, yarnComponents: recipe } })).id;
        created++;
      }
      await recordAuditLog({
        entityType: 'Product',
        entityId: productId,
        entityLabel: code,
        action: existing ? 'UPDATE' : 'CREATE',
        before: existing ?? null,
        after: Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
        changedById: req.user!.userId,
      });
    }

    res.json({ created, updated, totalRows: productRows.length, warnings });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

productsRouter.get('/:id', readers, async (req, res) => {
  const product = await prisma.product.findUnique({
    where: { id: Number(req.params.id) },
    include: {
      yarnComponents: { include: { rawMaterial: true } },
      accessories: { include: { accessoryType: true } },
    },
  });
  if (!product) return res.status(404).json({ error: 'Not found' });
  res.json(product);
});

const yarnComponentSchema = z.object({
  slot: z.string().min(1),
  rawMaterialId: z.number().int().positive(),
  mixingPct: z.number().positive(),
  // Yarn-dyed only: cost/kg to dye this slot.
  dyeingCostPerKg: z.number().nonnegative().optional(),
  // Yarn-dyed only: dye batch/shade label when this slot has multiple rows - see schema.prisma.
  dyeVariant: z.string().trim().min(1).optional().nullable(),
});

const productSchema = z.object({
  code: z.string().min(1),
  name: z.string().optional(),
  weavingWastagePct: z.number().min(0).lt(1),
  weavingSizingCostPerKg: z.number().nonnegative(),
  firstVelourCharges: z.number().nonnegative(),
  firstVelourLossPct: z.number().min(0).lt(1),
  secondVelourCharges: z.number().nonnegative(),
  secondVelourLossPct: z.number().min(0).lt(1),
  weightLossPct: z.number().min(0).lt(1),
  transportLocalPerKg: z.number().nonnegative(),
  rejectionPct: z.number().min(0).lt(1),
  // Optional second, sequential rejection stage (garment items, e.g. bathrobes).
  secondRejectionPct: z.number().min(0).lt(1).optional(),
  // Color method: PIECE_DYED (default) or YARN_DYED - see schema.prisma.
  colorMethod: z.enum(['PIECE_DYED', 'YARN_DYED']).optional(),
  sourcingType: z.enum(SOURCING_TYPES).optional(),
  // Superseded by ScenarioRule (a PRODUCT-scoped rule does this job now) - see
  // schema.prisma's comment on this field. Kept accepted here only so old payloads don't
  // 400; no UI writes it anymore.
  yarnDyedMoqKgOverride: z.number().positive().optional().nullable(),
  yarnDyeingProcessLossPct: z.number().min(0).lt(1).optional(),
  washingCostPerKg: z.number().nonnegative().optional(),
  washingLossPct: z.number().min(0).lt(1).optional(),
  yarnComponents: z.array(yarnComponentSchema).min(1),
  force: z.boolean().optional(), // bypass the mixing-% == 100 warning
});

productsRouter.post('/', requireRight('products.add'), async (req, res) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const { force, yarnComponents, ...productData } = parsed.data;
  const mixing = validateMixing(yarnComponents);
  if (!mixing.ok && !force) {
    return res.status(422).json({
      warning: `Yarn mixing % totals ${mixing.total}, expected 100. Resubmit with force=true to save anyway.`,
      total: mixing.total,
    });
  }

  const product = await prisma.product.create({
    data: {
      ...productData,
      yarnComponents: { create: yarnComponents },
    },
    include: { yarnComponents: true },
  });
  await recordAuditLog({
    entityType: 'Product',
    entityId: product.id,
    entityLabel: product.code,
    action: 'CREATE',
    before: null,
    after: productData,
    changedById: req.user!.userId,
  });
  res.status(201).json(product);
});

productsRouter.put('/:id', requireRight('products.edit'), async (req, res) => {
  const parsed = productSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const id = Number(req.params.id);
  const { force, yarnComponents, ...productData } = parsed.data;

  const before = await prisma.product.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });

  if (yarnComponents) {
    const mixing = validateMixing(yarnComponents);
    if (!mixing.ok && !force) {
      return res.status(422).json({
        warning: `Yarn mixing % totals ${mixing.total}, expected 100. Resubmit with force=true to save anyway.`,
        total: mixing.total,
      });
    }
  }

  const product = await prisma.product.update({
    where: { id },
    data: {
      ...productData,
      ...(yarnComponents ? { yarnComponents: { deleteMany: {}, create: yarnComponents } } : {}),
    },
    include: { yarnComponents: true },
  });
  await recordAuditLog({
    entityType: 'Product',
    entityId: product.id,
    entityLabel: product.code,
    action: 'UPDATE',
    before,
    after: productData,
    changedById: req.user!.userId,
  });
  res.json(product);
});

const accessoryDefaultSchema = z.object({
  accessoryTypeId: z.number().int().positive(),
  costPerPiece: z.number().nonnegative(),
});

// Saved right after the product itself, new or not.
productsRouter.put('/:id/accessories', requireAny('products.add', 'products.edit'), async (req, res) => {
  const parsed = z.array(accessoryDefaultSchema).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });

  const productId = Number(req.params.id);
  await prisma.$transaction([
    prisma.productAccessory.deleteMany({ where: { productId } }),
    prisma.productAccessory.createMany({ data: parsed.data.map((a) => ({ ...a, productId })) }),
  ]);
  const accessories = await prisma.productAccessory.findMany({
    where: { productId },
    include: { accessoryType: true },
  });
  res.json(accessories);
});

addRemoval(productsRouter, {
  right: 'products.delete',
  entityType: 'Product',
  label: (p: { code: string }) => p.code,
  find: (id) => prisma.product.findUnique({ where: { id } }),
  inUse: async (id) => anyLinked(await prisma.product.findUnique({ where: { id }, select: { _count: { select: { quoteLineSegments: true, templateSegments: true, scenarioRules: true, designs: true } } } })),
  remove: (id) => prisma.product.delete({ where: { id } }), // its yarn recipe and accessory costs go with it
  setActive: (id, active) => prisma.product.update({ where: { id }, data: { active } }),
});
