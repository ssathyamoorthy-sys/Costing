import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { generateCataloguePdf, type CatalogueDesign } from '../pdf/cataloguePdf';
import { CATALOGUE_FIELDS, CATALOGUE_LAYOUTS, DEFAULT_CATALOGUE_FIELDS, MAX_DETAILS_SIX_UP, detailCount, type CatalogueField, type CatalogueLayout, type Colorway } from '../lib/designSpec';

// Catalogues: a saved selection of PUBLISHED designs for a customer, exported as a PDF. They carry
// no prices by construction (the library has none). Anyone who can quote can build one; everyone
// among them can read the others' (they're shared sales material), but only the owner or a
// Supervisor/Admin changes or deletes one.
export const cataloguesRouter = Router();
cataloguesRouter.use(requireAuth);
const USERS = ['MERCHANDISER', 'SENIOR_MERCHANDISER', 'SUPERVISOR', 'ADMIN'] as const;
cataloguesRouter.use(requireRole(...USERS));

const isPrivileged = (role: string) => role === 'SUPERVISOR' || role === 'ADMIN';

function parseFields(json: string): CatalogueField[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((f): f is CatalogueField => (CATALOGUE_FIELDS as readonly string[]).includes(f)) : [];
  } catch {
    return [];
  }
}

const include = {
  customer: { select: { id: true, name: true } },
  createdBy: { select: { name: true } },
  items: { orderBy: { sortOrder: 'asc' }, select: { designId: true } },
} as const;

function toDto(c: Awaited<ReturnType<typeof loadCatalogue>>) {
  if (!c) return null;
  return {
    id: c.id,
    name: c.name,
    customerId: c.customerId,
    customer: c.customer,
    layout: c.layout,
    fields: parseFields(c.fieldsJson),
    designIds: c.items.map((i) => i.designId),
    createdById: c.createdById,
    createdByName: c.createdBy.name,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}
const loadCatalogue = (id: number) => prisma.catalogue.findUnique({ where: { id }, include });

cataloguesRouter.get('/', async (_req, res) => {
  const list = await prisma.catalogue.findMany({ include, orderBy: { updatedAt: 'desc' } });
  res.json(list.map((c) => toDto(c)));
});

cataloguesRouter.get('/:id', async (req, res) => {
  const c = await loadCatalogue(Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'Catalogue not found' });
  res.json(toDto(c));
});

// Shared by create and update.
function layoutProblem(layout: string, fields: readonly string[]): string | null {
  if (layout === 'SIX_UP' && detailCount(fields) > MAX_DETAILS_SIX_UP) {
    return `6 designs per page has room for at most ${MAX_DETAILS_SIX_UP} details under each photo (you picked ${detailCount(fields)}). Pick fewer details, or use 4 per page.`;
  }
  return null;
}

const catalogueSchema = z.object({
  name: z.string().trim().min(1, 'Give the catalogue a name').max(120),
  customerId: z.number().int().nullish().transform((v) => v ?? null),
  layout: z.enum(CATALOGUE_LAYOUTS).default('FOUR_UP'),
  fields: z.array(z.enum(CATALOGUE_FIELDS)).default([...DEFAULT_CATALOGUE_FIELDS]),
  designIds: z.array(z.number().int()).max(500).default([]),
});

// Only published designs can be ADDED (a draft isn't ready to show a customer). A design that was
// already in the catalogue and has since been un-published may stay in it - the PDF just skips it.
async function checkNewDesigns(designIds: number[], alreadyIn: number[]): Promise<string | null> {
  const unique = new Set(designIds);
  if (unique.size !== designIds.length) return 'A design is listed twice.';
  const found = await prisma.design.findMany({ where: { id: { in: designIds } }, select: { id: true, code: true, status: true } });
  if (found.length !== designIds.length) return 'One of the designs no longer exists.';
  const bad = found.filter((d) => d.status !== 'PUBLISHED' && !alreadyIn.includes(d.id));
  if (bad.length) return `Only published designs can go in a catalogue (not published: ${bad.map((d) => d.code).join(', ')}).`;
  return null;
}

cataloguesRouter.post('/', async (req, res) => {
  const parsed = catalogueSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const d = parsed.data;
  const fit = layoutProblem(d.layout, d.fields);
  if (fit) return res.status(400).json({ error: fit });
  const problem = await checkNewDesigns(d.designIds, []);
  if (problem) return res.status(400).json({ error: problem });

  const created = await prisma.catalogue.create({
    data: {
      name: d.name,
      customerId: d.customerId,
      layout: d.layout,
      fieldsJson: JSON.stringify(d.fields),
      createdById: req.user!.userId,
      items: { create: d.designIds.map((designId, i) => ({ designId, sortOrder: i })) },
    },
    include,
  });
  res.status(201).json(toDto(created));
});

cataloguesRouter.put('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await loadCatalogue(id);
  if (!existing) return res.status(404).json({ error: 'Catalogue not found' });
  if (existing.createdById !== req.user!.userId && !isPrivileged(req.user!.role)) {
    return res.status(403).json({ error: `Only ${existing.createdBy.name} or a Supervisor can change this catalogue.` });
  }
  const parsed = catalogueSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const d = parsed.data;
  const fit = layoutProblem(d.layout, d.fields);
  if (fit) return res.status(400).json({ error: fit });
  const problem = await checkNewDesigns(d.designIds, existing.items.map((i) => i.designId));
  if (problem) return res.status(400).json({ error: problem });

  const updated = await prisma.$transaction(async (tx) => {
    await tx.catalogueItem.deleteMany({ where: { catalogueId: id } });
    return tx.catalogue.update({
      where: { id },
      data: {
        name: d.name,
        customerId: d.customerId,
        layout: d.layout,
        fieldsJson: JSON.stringify(d.fields),
        items: { create: d.designIds.map((designId, i) => ({ designId, sortOrder: i })) },
      },
      include,
    });
  });
  res.json(toDto(updated));
});

cataloguesRouter.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await loadCatalogue(id);
  if (!existing) return res.status(404).json({ error: 'Catalogue not found' });
  if (existing.createdById !== req.user!.userId && !isPrivileged(req.user!.role)) {
    return res.status(403).json({ error: `Only ${existing.createdBy.name} or a Supervisor can delete this catalogue.` });
  }
  await prisma.catalogue.delete({ where: { id } });
  res.status(204).end();
});

cataloguesRouter.get('/:id/pdf', async (req, res) => {
  const c = await prisma.catalogue.findUnique({
    where: { id: Number(req.params.id) },
    include: {
      customer: { select: { name: true } },
      items: { orderBy: { sortOrder: 'asc' }, include: { design: { include: { sizes: { orderBy: { sortOrder: 'asc' } } } } } },
    },
  });
  if (!c) return res.status(404).json({ error: 'Catalogue not found' });

  const layout = (CATALOGUE_LAYOUTS as readonly string[]).includes(c.layout) ? (c.layout as CatalogueLayout) : 'FOUR_UP';
  const fields = parseFields(c.fieldsJson);
  const published = c.items.map((i) => i.design).filter((d) => d.status === 'PUBLISHED');
  const skipped = c.items.length - published.length;
  if (published.length === 0) return res.status(422).json({ error: 'This catalogue has no published designs to print yet.' });

  // Big layouts print the full-size picture; the dense ones use the small one (a 6-up card is
  // only ~250pt wide, and it keeps a 100-design PDF to a sensible size).
  const useFull = layout === 'TWO_UP';
  const designs: CatalogueDesign[] = [];
  for (const d of published) {
    let photo: Buffer | null = null;
    if (fields.includes('photo')) {
      const p = await prisma.designPhoto.findFirst({ where: { designId: d.id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], select: { data: true, thumbData: true } });
      if (p) photo = Buffer.from(useFull ? p.data : p.thumbData);
    }
    let colorways: Colorway[] = [];
    try {
      const v = JSON.parse(d.colorwaysJson);
      if (Array.isArray(v)) colorways = v;
    } catch {
      /* unreadable colourways just print as none */
    }
    designs.push({
      code: d.code,
      name: d.name,
      category: d.category,
      construction: d.construction,
      composition: d.composition,
      finish: d.finish,
      packing: d.packing,
      care: d.care,
      certifications: d.certifications,
      moqPcs: d.moqPcs,
      leadTimeDays: d.leadTimeDays,
      sizes: d.sizes.map((s) => ({ label: s.label, widthCm: s.widthCm, lengthCm: s.lengthCm, gsm: s.gsm })),
      colorways,
      photo,
    });
  }

  const safeName = c.name.replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '-') || 'catalogue';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}.pdf"`);
  res.setHeader('X-Skipped-Designs', String(skipped));
  const doc = generateCataloguePdf({ title: c.name, customerName: c.customer?.name ?? null, layout, fields, designs });
  doc.pipe(res);
  doc.end();
});
