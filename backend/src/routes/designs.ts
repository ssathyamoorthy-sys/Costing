import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { recordAuditLog } from '../lib/auditLog';
import { buildWorkbook, parseWorkbookSheet } from '../xlsx/helpers';
import {
  DESIGN_STATUSES,
  MAX_PHOTOS_PER_DESIGN,
  MAX_SIZE_LABEL_LENGTH,
  detectImageType,
  formatColorways,
  isGarmentDesign,
  matchPhotoFileToCode,
  formatSizes,
  parseColorways,
  parseSizes,
  type Colorway,
  type SizeSpec,
} from '../lib/designSpec';

// The product library: designs (photos + specification). A Designer ADDS to it - new designs (always
// Drafts), and photos on a Draft - but cannot change, publish or delete anything already saved: only a
// Supervisor or Admin changes a design, removes or reorders its photos, publishes it, or deletes it.
// Merchandisers read what's PUBLISHED. Nothing here carries a cost, and a Designer is locked out of
// every other part of the API (see designerLockout).
export const designsRouter = Router();
designsRouter.use(requireAuth);

const VIEWERS = ['DESIGNER', 'MERCHANDISER', 'SENIOR_MERCHANDISER', 'SUPERVISOR', 'ADMIN'] as const;
const EDITORS = ['DESIGNER', 'SUPERVISOR', 'ADMIN'] as const; // may add designs and photos
const canSeeDrafts = (role: string) => (EDITORS as readonly string[]).includes(role);
const isManager = (role: string) => role === 'SUPERVISOR' || role === 'ADMIN'; // may change and delete
const managersOnly = (what: string) => (req: Request, res: Response, next: NextFunction) =>
  isManager(req.user!.role) ? next() : res.status(403).json({ error: `Only a Supervisor or Admin can ${what}.` });

const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
// Each picture arrives already shrunk by the browser (full + thumbnail); this is only a ceiling.
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 2 } });

const designInclude = {
  sizes: { orderBy: { sortOrder: 'asc' } },
  photos: { select: { id: true, sortOrder: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.DesignInclude;
type DesignWithParts = Prisma.DesignGetPayload<{ include: typeof designInclude }>;

function parseColorwaysJson(json: string): Colorway[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function toDto(d: DesignWithParts) {
  return {
    id: d.id,
    code: d.code,
    name: d.name,
    category: d.category,
    collection: d.collection,
    construction: d.construction,
    composition: d.composition,
    finish: d.finish,
    packing: d.packing,
    care: d.care,
    certifications: d.certifications,
    tags: d.tags,
    moqPcs: d.moqPcs,
    leadTimeDays: d.leadTimeDays,
    colorways: parseColorwaysJson(d.colorwaysJson),
    status: d.status,
    productId: d.productId,
    itemTypeId: d.itemTypeId,
    sizes: d.sizes.map((s) => ({ label: s.label, widthCm: s.widthCm, lengthCm: s.lengthCm, gsm: s.gsm })),
    // Ids only - the pictures themselves are fetched one at a time (GET /:id/photos/:photoId), so
    // a list of a hundred designs never drags a hundred images along with it.
    photoIds: d.photos.map((p) => p.id),
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

// Plain scalar view of a design for the audit log (relations/blobs excluded).
function auditShape(d: DesignWithParts) {
  return {
    code: d.code,
    name: d.name,
    category: d.category,
    collection: d.collection,
    construction: d.construction,
    composition: d.composition,
    finish: d.finish,
    packing: d.packing,
    care: d.care,
    certifications: d.certifications,
    tags: d.tags,
    moqPcs: d.moqPcs,
    leadTimeDays: d.leadTimeDays,
    status: d.status,
    productId: d.productId,
    itemTypeId: d.itemTypeId,
    sizes: formatSizes(d.sizes),
    colorways: formatColorways(parseColorwaysJson(d.colorwaysJson)),
  };
}

// ---- Lookups the Designer needs without being allowed to read the Product/Item Type masters ----
designsRouter.get('/lookups', requireRole(...EDITORS), async (_req, res) => {
  const [products, itemTypes, designs] = await Promise.all([
    prisma.product.findMany({ select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } }),
    prisma.itemType.findMany({ select: { id: true, name: true, sizingMethod: true }, orderBy: { name: 'asc' } }),
    prisma.design.findMany({ select: { category: true, collection: true } }),
  ]);
  const distinct = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
  res.json({
    products,
    itemTypes,
    categories: distinct(designs.map((d) => d.category)),
    collections: distinct(designs.map((d) => d.collection)),
  });
});

// ---- Excel export / import ----
const TEXT_COLUMNS = ['category', 'collection', 'construction', 'composition', 'finish', 'packing', 'care', 'certifications', 'tags'] as const;

designsRouter.get('/export.xlsx', requireRole(...EDITORS), async (_req, res) => {
  const designs = await prisma.design.findMany({
    include: { ...designInclude, product: { select: { code: true } }, itemType: { select: { name: true } } },
    orderBy: { code: 'asc' },
  });
  const rows = designs.map((d) => ({
    code: d.code,
    name: d.name,
    category: d.category ?? '',
    collection: d.collection ?? '',
    construction: d.construction ?? '',
    composition: d.composition ?? '',
    finish: d.finish ?? '',
    packing: d.packing ?? '',
    care: d.care ?? '',
    certifications: d.certifications ?? '',
    tags: d.tags ?? '',
    moqPcs: d.moqPcs ?? '',
    leadTimeDays: d.leadTimeDays ?? '',
    sizes: formatSizes(d.sizes),
    colorways: formatColorways(parseColorwaysJson(d.colorwaysJson)),
    itemType: d.itemType?.name ?? '',
    linkedProduct: d.product?.code ?? '',
    status: d.status,
    photos: d.photos.length,
  }));
  const wb = buildWorkbook([
    {
      name: 'Designs',
      columns: [
        { header: 'code', key: 'code', width: 16 },
        { header: 'name', key: 'name', width: 30 },
        { header: 'category', key: 'category', width: 16 },
        { header: 'collection', key: 'collection', width: 22 },
        { header: 'construction', key: 'construction', width: 22 },
        { header: 'composition', key: 'composition', width: 24 },
        { header: 'finish', key: 'finish', width: 22 },
        { header: 'packing', key: 'packing', width: 22 },
        { header: 'care', key: 'care', width: 22 },
        { header: 'certifications', key: 'certifications', width: 20 },
        { header: 'tags', key: 'tags', width: 22 },
        { header: 'moqPcs', key: 'moqPcs', width: 10 },
        { header: 'leadTimeDays', key: 'leadTimeDays', width: 12 },
        { header: 'sizes', key: 'sizes', width: 34 },
        { header: 'colorways', key: 'colorways', width: 34 },
        { header: 'itemType', key: 'itemType', width: 18 },
        { header: 'linkedProduct', key: 'linkedProduct', width: 16 },
        { header: 'status (info only)', key: 'status', width: 16 },
        { header: 'photos (info only)', key: 'photos', width: 16 },
      ],
      rows,
    },
    {
      name: 'Help',
      columns: [
        { header: 'column', key: 'column', width: 20 },
        { header: 'how to fill it', key: 'help', width: 100 },
      ],
      rows: [
        { column: 'code', help: 'Required, unique. An existing code updates that design (Supervisor/Admin only - a Designer\'s rows for existing codes are skipped); a new code creates it (as a Draft).' },
        { column: 'name', help: 'Required for a new design.' },
        { column: 'blank cells', help: 'A blank cell leaves the design\'s current value unchanged - it never clears it. Clear a field in the app.' },
        { column: 'sizes', help: 'Towels and other flat items: width x length in cm, optional GSM after @, separated by commas. Example: 70x140@500, 50x90@450, 30x30. Bathrobes (garments - length and width do not apply): the size and optional GSM, e.g. S@400, M@400, L@400, XL@400 or Free size@380. A filled cell replaces the whole list.' },
        { column: 'colorways', help: 'Name with an optional colour code, separated by ; or commas. Example: Teal:#2f6f8f; Wine:#8a2d3b; Ivory. A filled cell replaces the whole list.' },
        { column: 'itemType', help: 'Must match an Item Type name (e.g. Bath Towel). Used to pre-fill a quote. A garment item type (Bathrobe) makes the sizes column read as sizes + GSM instead of width x length.' },
        { column: 'linkedProduct', help: 'Must match a Product (quality) code, e.g. PDD. Used to pre-fill a quote. The Designer never sees its costs.' },
        { column: 'status / photos', help: 'Information only - ignored on import. New designs always arrive as Draft; publish them in the app once their photos are in.' },
        { column: 'photos', help: 'Photos are not in this file. Upload them in bulk from the import screen: name each file after the design code (ALI-BT-0412.jpg, ALI-BT-0412-2.jpg).' },
      ],
    },
  ]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="design-library.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

// Header text is matched ignoring case and spaces, so "Lead Time Days" or "MOQPcs" still work.
function cell(row: Record<string, string>, key: string): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = norm(key);
  for (const k of Object.keys(row)) if (norm(k) === want) return String(row[k] ?? '').trim();
  return '';
}

interface PlannedRow {
  rowNo: number;
  code: string;
  name: string;
  action: 'new' | 'update';
  warnings: string[];
  data: Prisma.DesignUncheckedCreateInput | null;
  sizes: SizeSpec[] | null;
  colorways: Colorway[] | null;
}

// importDesigns?dryRun=true only reports what WOULD happen; without it the same plan is applied.
designsRouter.post('/import', requireRole(...EDITORS), importUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });
  const dryRun = req.query.dryRun === 'true';

  let sheetRows: Record<string, string>[];
  try {
    sheetRows = await parseWorkbookSheet(req.file.buffer, 'Designs');
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : 'Could not read the Excel file' });
  }

  const [products, itemTypes, existingDesigns] = await Promise.all([
    prisma.product.findMany({ select: { id: true, code: true } }),
    prisma.itemType.findMany({ select: { id: true, name: true, sizingMethod: true } }),
    prisma.design.findMany({ select: { id: true, code: true, category: true, itemTypeId: true } }),
  ]);
  const productByCode = new Map(products.map((p) => [p.code.toLowerCase(), p.id]));
  const itemTypeByName = new Map(itemTypes.map((t) => [t.name.toLowerCase(), t.id]));
  const sizingByItemType = new Map(itemTypes.map((t) => [t.id, t.sizingMethod]));
  const existingByCode = new Map(existingDesigns.map((d) => [d.code.toLowerCase(), d.id]));
  const existingDetail = new Map(existingDesigns.map((d) => [d.code.toLowerCase(), d]));

  const plan: PlannedRow[] = [];
  const seen = new Set<string>();
  sheetRows.forEach((row, idx) => {
    const rowNo = idx + 2; // row 1 is the header
    const code = cell(row, 'code');
    if (!code) return;
    const warnings: string[] = [];
    if (seen.has(code.toLowerCase())) {
      plan.push({ rowNo, code, name: cell(row, 'name'), action: 'update', warnings: [`Row ${rowNo}: "${code}" appears more than once in the file - only its first row is used.`], data: null, sizes: null, colorways: null });
      return;
    }
    seen.add(code.toLowerCase());

    const exists = existingByCode.has(code.toLowerCase());
    const name = cell(row, 'name');
    // An import can add designs; changing one that is already saved is a Supervisor/Admin's call.
    if (exists && !isManager(req.user!.role)) {
      plan.push({ rowNo, code, name, action: 'update', warnings: [`Row ${rowNo}: "${code}" is already in the library - only a Supervisor or Admin can change an existing design, so this row was skipped.`], data: null, sizes: null, colorways: null });
      return;
    }
    if (!exists && !name) {
      plan.push({ rowNo, code, name: '', action: 'new', warnings: [`Row ${rowNo}: new design "${code}" has no name - skipped.`], data: null, sizes: null, colorways: null });
      return;
    }

    // Blank cell = leave as is (never wipes data); only filled cells are written.
    const data: Record<string, unknown> = {};
    if (name) data.name = name.slice(0, 120);
    for (const col of TEXT_COLUMNS) {
      const v = cell(row, col);
      if (v) data[col] = v.slice(0, 300);
    }
    for (const [col, key] of [['moqPcs', 'moqPcs'], ['leadTimeDays', 'leadTimeDays']] as const) {
      const v = cell(row, col);
      if (!v) continue;
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0) data[key] = n;
      else warnings.push(`Row ${rowNo} (${code}): ${col} "${v}" is not a whole number - left unchanged.`);
    }

    // A garment (bathroom robe) is sized by a label + GSM, a towel by width x length. Which one this
    // row is follows its item type (this row's, else the design's current one), else its category.
    const itemTypeCell = cell(row, 'itemType');
    const itemTypeCellId = itemTypeCell ? itemTypeByName.get(itemTypeCell.toLowerCase()) : undefined;
    const current = existingDetail.get(code.toLowerCase());
    const effectiveItemTypeId = itemTypeCellId ?? current?.itemTypeId ?? null;
    const garment = isGarmentDesign(effectiveItemTypeId != null ? sizingByItemType.get(effectiveItemTypeId) : null, cell(row, 'category') || current?.category);

    let sizes: SizeSpec[] | null = null;
    const sizesText = cell(row, 'sizes');
    if (sizesText) {
      const parsed = parseSizes(sizesText, { garment });
      for (const bad of parsed.invalid) {
        warnings.push(
          garment
            ? `Row ${rowNo} (${code}): size "${bad}" not understood - a bathrobe is sized by size and GSM, with no length or width (use e.g. M@400 or Free size) - skipped.`
            : `Row ${rowNo} (${code}): size "${bad}" not understood (use e.g. 70x140@500) - skipped.`,
        );
      }
      if (parsed.sizes.length > 0) sizes = parsed.sizes;
    }
    let colorways: Colorway[] | null = null;
    const colorwaysText = cell(row, 'colorways');
    if (colorwaysText) {
      const parsed = parseColorways(colorwaysText);
      for (const bad of parsed.invalid) warnings.push(`Row ${rowNo} (${code}): colourway "${bad}" not understood (use e.g. Teal:#2f6f8f) - skipped.`);
      if (parsed.colorways.length > 0) colorways = parsed.colorways;
    }

    if (itemTypeCell) {
      if (itemTypeCellId) data.itemTypeId = itemTypeCellId;
      else warnings.push(`Row ${rowNo} (${code}): item type "${itemTypeCell}" not found - left unchanged.`);
    }
    const productCode = cell(row, 'linkedProduct');
    if (productCode) {
      const id = productByCode.get(productCode.toLowerCase());
      if (id) data.productId = id;
      else warnings.push(`Row ${rowNo} (${code}): linked product "${productCode}" not found - left unchanged.`);
    }

    plan.push({ rowNo, code, name: name || '', action: exists ? 'update' : 'new', warnings, data: data as Prisma.DesignUncheckedCreateInput, sizes, colorways });
  });

  const applicable = plan.filter((p) => p.data);
  const summary = {
    created: applicable.filter((p) => p.action === 'new').length,
    updated: applicable.filter((p) => p.action === 'update').length,
    totalRows: plan.length,
    warnings: plan.flatMap((p) => p.warnings),
    rows: plan.map((p) => ({ rowNo: p.rowNo, code: p.code, name: p.name, action: p.data ? p.action : 'skipped', warnings: p.warnings })),
  };
  if (dryRun) return res.json({ ...summary, dryRun: true });

  const userId = req.user!.userId;
  await prisma.$transaction(async (tx) => {
    for (const p of applicable) {
      const common = {
        ...p.data!,
        ...(p.colorways ? { colorwaysJson: JSON.stringify(p.colorways) } : {}),
        updatedById: userId,
      };
      const existing = await tx.design.findUnique({ where: { code: p.code } });
      let designId: number;
      if (existing) {
        const { code: _ignored, ...updateData } = common as Record<string, unknown>;
        void _ignored;
        await tx.design.update({ where: { id: existing.id }, data: updateData as Prisma.DesignUncheckedUpdateInput });
        designId = existing.id;
      } else {
        const created = await tx.design.create({ data: { ...(common as Prisma.DesignUncheckedCreateInput), code: p.code, name: p.name, status: 'DRAFT', createdById: userId } });
        designId = created.id;
      }
      if (p.sizes) {
        await tx.designSize.deleteMany({ where: { designId } });
        await tx.designSize.createMany({ data: p.sizes.map((s, i) => ({ designId, ...sizeColumns(s), sortOrder: i })) });
      }
      await tx.auditLog.create({
        data: { entityType: 'Design', entityId: designId, entityLabel: p.code, action: existing ? 'UPDATE' : 'CREATE', changesJson: JSON.stringify([{ field: 'import', oldValue: null, newValue: 'Excel import' }]), changedById: userId },
      });
    }
  });
  res.json({ ...summary, dryRun: false });
});

// Bulk photo upload, step 1: which design does each picture belong to? (The browser then uploads
// each matched picture to that design.) Matching rules live in matchPhotoFileToCode.
designsRouter.post('/photos/match', requireRole(...EDITORS), async (req, res) => {
  const parsed = z.object({ fileNames: z.array(z.string().max(300)).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'fileNames is required (at most 500)' });
  const designs = await prisma.design.findMany({ select: { id: true, code: true, name: true, _count: { select: { photos: true } } } });
  const codes = designs.map((d) => d.code);
  res.json(
    parsed.data.fileNames.map((fileName) => {
      const code = matchPhotoFileToCode(fileName, codes);
      const d = code ? designs.find((x) => x.code === code)! : null;
      return { fileName, designId: d?.id ?? null, code: d?.code ?? null, name: d?.name ?? null, existingPhotos: d?._count.photos ?? 0 };
    }),
  );
});

// ---- Library list / detail ----
designsRouter.get('/', requireRole(...VIEWERS), async (req, res) => {
  const designs = await prisma.design.findMany({
    where: canSeeDrafts(req.user!.role) ? undefined : { status: 'PUBLISHED' },
    include: designInclude,
    orderBy: { code: 'asc' },
  });
  res.json(designs.map(toDto));
});

designsRouter.get('/:id', requireRole(...VIEWERS), async (req, res) => {
  const design = await prisma.design.findUnique({ where: { id: Number(req.params.id) }, include: designInclude });
  // A draft doesn't exist as far as a merchandiser is concerned.
  if (!design || (design.status !== 'PUBLISHED' && !canSeeDrafts(req.user!.role))) return res.status(404).json({ error: 'Design not found' });
  res.json(toDto(design));
});

// ---- Create / update / delete ----
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const optInt = z.number().int().min(0).max(10_000_000).nullish().transform((v) => v ?? null);

// A size is a garment size (a label like "M"; no length or width) or a flat one (width AND length) -
// never both, never neither. GSM is optional for either.
const optDimension = z.number().positive().max(1000).nullish().transform((v) => v ?? null);
const sizeSchema = z
  .object({
    label: z
      .string()
      .trim()
      .max(MAX_SIZE_LABEL_LENGTH, `A size name can be at most ${MAX_SIZE_LABEL_LENGTH} characters`)
      .nullish()
      .transform((v) => v || null),
    widthCm: optDimension,
    lengthCm: optDimension,
    gsm: z.number().positive().max(2000).nullish().transform((v) => v ?? null),
  })
  .superRefine((s, ctx) => {
    if (s.label) {
      if (s.widthCm != null || s.lengthCm != null) ctx.addIssue({ code: 'custom', message: 'A garment size is a size name and GSM - leave length and width out' });
    } else if (s.widthCm == null || s.lengthCm == null) {
      ctx.addIssue({ code: 'custom', message: 'Enter both width and length (cm), or a size name such as M for a garment' });
    }
  });
// What goes into the DesignSize table for one validated/parsed size.
const sizeColumns = (s: SizeSpec) => ({ label: s.label?.trim() || null, widthCm: s.widthCm, lengthCm: s.lengthCm, gsm: s.gsm });

// The first problem in a request, worded for a person: a problem inside a size row says which row.
function firstIssue(issues: z.ZodIssue[]): string {
  const i = issues[0];
  const row = i.path[0] === 'sizes' && typeof i.path[1] === 'number' ? `Size row ${i.path[1] + 1}: ` : '';
  return row + i.message;
}

const designSchema = z.object({
  code: z.string().trim().min(1, 'Design code is required').max(40),
  name: z.string().trim().min(1, 'Design name is required').max(120),
  category: optText(60),
  collection: optText(80),
  construction: optText(120),
  composition: optText(120),
  finish: optText(120),
  packing: optText(120),
  care: optText(160),
  certifications: optText(120),
  tags: optText(160),
  moqPcs: optInt,
  leadTimeDays: optInt,
  colorways: z
    .array(z.object({ name: z.string().trim().min(1).max(40), hex: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour code must look like #2f6f8f').optional().or(z.literal('')) }))
    .max(24)
    .default([]),
  sizes: z.array(sizeSchema).max(20).default([]),
  status: z.enum(DESIGN_STATUSES).optional(),
  productId: z.number().int().nullish().transform((v) => v ?? null),
  itemTypeId: z.number().int().nullish().transform((v) => v ?? null),
});

function scalarData(d: z.infer<typeof designSchema>) {
  return {
    code: d.code,
    name: d.name,
    category: d.category,
    collection: d.collection,
    construction: d.construction,
    composition: d.composition,
    finish: d.finish,
    packing: d.packing,
    care: d.care,
    certifications: d.certifications,
    tags: d.tags,
    moqPcs: d.moqPcs,
    leadTimeDays: d.leadTimeDays,
    colorwaysJson: JSON.stringify(d.colorways.map((c) => (c.hex ? { name: c.name, hex: c.hex.toLowerCase() } : { name: c.name }))),
    productId: d.productId,
    itemTypeId: d.itemTypeId,
  };
}

designsRouter.post('/', requireRole(...EDITORS), async (req, res) => {
  const parsed = designSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: firstIssue(parsed.error.issues) });
  const d = parsed.data;
  if (d.status === 'PUBLISHED') return res.status(400).json({ error: 'Add at least one photo first, then publish the design.' });

  const created = await prisma.design.create({
    data: {
      ...scalarData(d),
      status: 'DRAFT',
      createdById: req.user!.userId,
      updatedById: req.user!.userId,
      sizes: { create: d.sizes.map((s, i) => ({ ...sizeColumns(s), sortOrder: i })) },
    },
    include: designInclude,
  });
  await recordAuditLog({ entityType: 'Design', entityId: created.id, entityLabel: created.code, action: 'CREATE', before: null, after: auditShape(created), changedById: req.user!.userId });
  res.status(201).json(toDto(created));
});

designsRouter.put('/:id', managersOnly('change a saved design'), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = designSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: firstIssue(parsed.error.issues) });
  const d = parsed.data;

  const before = await prisma.design.findUnique({ where: { id }, include: designInclude });
  if (!before) return res.status(404).json({ error: 'Design not found' });
  if (d.status === 'PUBLISHED' && before.photos.length === 0) {
    return res.status(400).json({ error: 'Add at least one photo before publishing this design.' });
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.designSize.deleteMany({ where: { designId: id } });
    return tx.design.update({
      where: { id },
      data: {
        ...scalarData(d),
        ...(d.status ? { status: d.status } : {}),
        updatedById: req.user!.userId,
        sizes: { create: d.sizes.map((s, i) => ({ ...sizeColumns(s), sortOrder: i })) },
      },
      include: designInclude,
    });
  });
  await recordAuditLog({ entityType: 'Design', entityId: id, entityLabel: updated.code, action: 'UPDATE', before: auditShape(before), after: auditShape(updated), changedById: req.user!.userId });
  res.json(toDto(updated));
});

designsRouter.delete('/:id', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const id = Number(req.params.id);
  const before = await prisma.design.findUnique({ where: { id }, include: designInclude });
  if (!before) return res.status(404).json({ error: 'Design not found' });
  await prisma.design.delete({ where: { id } }); // sizes, photos and catalogue entries go with it
  await recordAuditLog({ entityType: 'Design', entityId: id, entityLabel: before.code, action: 'DELETE', before: auditShape(before), after: null, changedById: req.user!.userId });
  res.status(204).end();
});

// Supervisor/Admin clean-up of many designs at once (e.g. a bad Excel import): the same as deleting
// each one - sizes, photos and catalogue entries go with it - and each leaves its own audit entry.
designsRouter.post('/bulk-delete', requireRole('SUPERVISOR', 'ADMIN'), async (req, res) => {
  const parsed = z.object({ ids: z.array(z.number().int()).min(1, 'Pick at least one design').max(200, 'Delete at most 200 designs at a time') }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const ids = [...new Set(parsed.data.ids)];
  const found = await prisma.design.findMany({ where: { id: { in: ids } }, include: designInclude });
  await prisma.$transaction(async (tx) => {
    await tx.design.deleteMany({ where: { id: { in: found.map((d) => d.id) } } });
  });
  for (const before of found) {
    await recordAuditLog({ entityType: 'Design', entityId: before.id, entityLabel: before.code, action: 'DELETE', before: auditShape(before), after: null, changedById: req.user!.userId });
  }
  res.json({ deleted: found.length, notFound: ids.length - found.length });
});

// ---- Photos ----
designsRouter.post(
  '/:id/photos',
  requireRole(...EDITORS),
  photoUpload.fields([
    { name: 'photo', maxCount: 1 },
    { name: 'thumb', maxCount: 1 },
  ]),
  async (req, res) => {
    const id = Number(req.params.id);
    const files = req.files as { photo?: Express.Multer.File[]; thumb?: Express.Multer.File[] } | undefined;
    const photo = files?.photo?.[0];
    const thumb = files?.thumb?.[0];
    if (!photo || !thumb) return res.status(400).json({ error: 'Send both "photo" and "thumb" image files.' });

    const photoType = detectImageType(photo.buffer);
    const thumbType = detectImageType(thumb.buffer);
    if (!photoType || !thumbType) return res.status(400).json({ error: 'Only JPEG or PNG pictures can be added.' });

    const design = await prisma.design.findUnique({ where: { id }, select: { id: true, code: true, status: true, photos: { select: { sortOrder: true } } } });
    if (!design) return res.status(404).json({ error: 'Design not found' });
    // A published design is what merchandisers see: adding to it changes it, so that is for a manager.
    if (design.status === 'PUBLISHED' && !isManager(req.user!.role)) {
      return res.status(403).json({ error: 'Only a Supervisor or Admin can add photos to a published design.' });
    }
    if (design.photos.length >= MAX_PHOTOS_PER_DESIGN) return res.status(400).json({ error: `A design can have at most ${MAX_PHOTOS_PER_DESIGN} photos.` });

    const sortOrder = design.photos.reduce((m, p) => Math.max(m, p.sortOrder), -1) + 1;
    const created = await prisma.designPhoto.create({
      data: { designId: id, sortOrder, fileName: typeof req.body?.fileName === 'string' ? req.body.fileName.slice(0, 200) : null, mimeType: photoType, data: photo.buffer, thumbData: thumb.buffer },
      select: { id: true },
    });
    await prisma.design.update({ where: { id }, data: { updatedById: req.user!.userId } });
    res.status(201).json({ id: created.id });
  },
);

// Reorder: the first id becomes the cover. Must list exactly this design's photos.
designsRouter.put('/:id/photos/order', managersOnly('reorder or change the cover photo'), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = z.object({ photoIds: z.array(z.number().int()) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'photoIds is required' });
  const current = await prisma.designPhoto.findMany({ where: { designId: id }, select: { id: true } });
  const want = parsed.data.photoIds;
  if (want.length !== current.length || !current.every((p) => want.includes(p.id))) {
    return res.status(400).json({ error: "The list must contain exactly this design's photos." });
  }
  await prisma.$transaction(want.map((photoId, i) => prisma.designPhoto.update({ where: { id: photoId }, data: { sortOrder: i } })));
  res.json({ ok: true });
});

designsRouter.delete('/:id/photos/:photoId', managersOnly('remove a photo'), async (req, res) => {
  const id = Number(req.params.id);
  const photo = await prisma.designPhoto.findFirst({ where: { id: Number(req.params.photoId), designId: id }, select: { id: true } });
  if (!photo) return res.status(404).json({ error: 'Photo not found' });
  const design = await prisma.design.findUnique({ where: { id }, select: { status: true, photos: { select: { id: true } } } });
  // Removing the last picture of a published design would leave a blank card in catalogues.
  if (design?.status === 'PUBLISHED' && design.photos.length <= 1) {
    return res.status(409).json({ error: 'A published design needs a photo. Set it back to Draft first, or add another photo before removing this one.' });
  }
  await prisma.designPhoto.delete({ where: { id: photo.id } });
  res.status(204).end();
});

designsRouter.get('/:id/photos/:photoId', requireRole(...VIEWERS), async (req, res) => {
  const photo = await prisma.designPhoto.findFirst({
    where: { id: Number(req.params.photoId), designId: Number(req.params.id) },
    include: { design: { select: { status: true } } },
  });
  if (!photo || (photo.design.status !== 'PUBLISHED' && !canSeeDrafts(req.user!.role))) return res.status(404).json({ error: 'Photo not found' });
  const buf = req.query.size === 'thumb' ? photo.thumbData : photo.data;
  res.setHeader('Content-Type', photo.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // A photo's bytes never change (a replacement is a new row), so it can be cached for good.
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.send(Buffer.from(buf));
});
