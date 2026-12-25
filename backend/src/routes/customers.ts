import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validationMessage } from '../lib/validationMessage';
import { requireAll, requireAny, requireAuth, requireRight } from '../middleware/auth';
import { addRemoval, anyLinked } from '../lib/masterRemoval';
import { buildWorkbook, parseWorkbookSheet } from '../xlsx/helpers';
import { recordAuditLog } from '../lib/auditLog';
import { canSeeCosts, customerFor } from '../lib/costVisibility';
import { asPercent, percentCell, textCell } from '../xlsx/importValues';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export const REGIONS = ['Asia', 'Europe', 'UK', 'US', 'Oceania', 'Far East', 'Domestic (India)'] as const;
export const CURRENCIES = ['INR', 'USD', 'GBP', 'EUR'] as const;

export const customersRouter = Router();
customersRouter.use(requireAuth);

// Quotes, templates and catalogues are made for a customer, and reports are filtered by one, so whoever works on
// those reads the list as well.
const readers = requireAny('customers.view', 'quotes.view', 'templates.view', 'catalogues.view', 'reports.view');

customersRouter.get('/', readers, async (req, res) => {
  const customers = await prisma.customer.findMany({ orderBy: { name: 'asc' } });
  res.json(customers.map((c) => customerFor(c, req.user!)));
});

// NOTE: these two fixed-path routes must stay registered before GET /:id,
// otherwise Express matches "export.xlsx" as the :id param.
// The sheet carries every customer's margin, commission and interest.
customersRouter.get('/export.xlsx', requireAll('customers.edit', 'quotes.costs'), async (_req, res) => {
  const customers = await prisma.customer.findMany({ where: { active: true }, orderBy: { name: 'asc' } });
  const wb = buildWorkbook([
    {
      name: 'Customers',
      columns: [
        { header: 'name', key: 'name', width: 24 },
        { header: 'region', key: 'region', width: 16 },
        { header: 'countries', key: 'countries', width: 30 },
        { header: 'currency', key: 'currency', width: 10 },
        { header: 'paymentTerms', key: 'paymentTerms', width: 35 },
        { header: 'freightTerms', key: 'freightTerms', width: 30 },
        { header: 'wcInterestPct', key: 'wcInterestPct', width: 14 },
        { header: 'lcInterestPct', key: 'lcInterestPct', width: 14 },
        { header: 'marginPct', key: 'marginPct', width: 12 },
        { header: 'commissionPct', key: 'commissionPct', width: 14 },
      ],
      rows: customers.map((c) => ({
        name: c.name,
        region: c.region,
        countries: c.countries,
        currency: c.currency,
        paymentTerms: c.paymentTerms ?? '',
        freightTerms: c.freightTerms ?? '',
        wcInterestPct: asPercent(c.wcInterestPct),
        lcInterestPct: asPercent(c.lcInterestPct),
        marginPct: asPercent(c.marginPct),
        commissionPct: asPercent(c.commissionPct),
      })),
    },
  ]);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="customers.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

customersRouter.post('/import', requireAll('customers.add', 'customers.edit', 'quotes.costs'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name must be "file")' });
  try {
    const rows = await parseWorkbookSheet(req.file.buffer, 'Customers');
    // The whole sheet is checked first, so a mistake in row 40 doesn't leave the first 39 imported.
    const existingByName = new Map((await prisma.customer.findMany()).map((c) => [c.name, c]));
    const ready = rows.flatMap((row) => {
      const name = textCell(row, 'name');
      if (!name) return [];
      const at = `Customer "${name}"`;
      const oneOf = <T extends string>(column: string, options: readonly T[]): T | undefined => {
        const v = textCell(row, column);
        if (v === undefined) return undefined;
        const match = options.find((o) => o.toLowerCase() === v.toLowerCase());
        if (!match) throw new Error(`${at}: ${column} "${v}" is not one of ${options.join(', ')}. Nothing was imported.`);
        return match;
      };
      const existing = existingByName.get(name);
      const region = oneOf('region', REGIONS) ?? (existing ? undefined : 'Domestic (India)');
      const countries = textCell(row, 'countries')
        ?.split(',')
        .map((c) => c.trim())
        .filter(Boolean)
        .join(',');
      // Blank or missing columns are left out, so an existing customer keeps what it has.
      const data = {
        region,
        countries: countries ?? (existing ? undefined : ''),
        // Domestic is always INR, as on the form.
        currency: (region ?? existing?.region) === 'Domestic (India)' ? 'INR' : (oneOf('currency', CURRENCIES) ?? (existing ? undefined : 'INR')),
        paymentTerms: textCell(row, 'paymentTerms'),
        freightTerms: textCell(row, 'freightTerms'),
        wcInterestPct: percentCell(row, 'wcInterestPct', at),
        lcInterestPct: percentCell(row, 'lcInterestPct', at),
        marginPct: percentCell(row, 'marginPct', at, { min: -99 }),
        commissionPct: percentCell(row, 'commissionPct', at, { min: -99 }),
      };
      return [{ name, existing, data }];
    });

    let created = 0;
    let updated = 0;
    for (const { name, existing, data } of ready) {
      let id: number;
      if (existing) {
        await prisma.customer.update({ where: { id: existing.id }, data: { ...data, active: true } });
        id = existing.id;
        updated++;
      } else {
        const { region = 'Domestic (India)', countries = '', currency = 'INR', wcInterestPct = 0, lcInterestPct = 0, marginPct = 0, commissionPct = 0, ...terms } = data;
        id = (await prisma.customer.create({ data: { name, region, countries, currency, wcInterestPct, lcInterestPct, marginPct, commissionPct, ...terms } })).id;
        created++;
      }
      await recordAuditLog({
        entityType: 'Customer',
        entityId: id,
        entityLabel: name,
        action: existing ? 'UPDATE' : 'CREATE',
        before: existing ?? null,
        after: Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
        changedById: req.user!.userId,
      });
    }
    res.json({ created, updated, totalRows: rows.length });
  } catch (err: any) {
    res.status(422).json({ error: err.message });
  }
});

customersRouter.get('/:id', readers, async (req, res) => {
  const customer = await prisma.customer.findUnique({ where: { id: Number(req.params.id) } });
  if (!customer) return res.status(404).json({ error: 'Not found' });
  res.json(customerFor(customer, req.user!));
});

const schema = z.object({
  name: z.string().min(1),
  region: z.enum(REGIONS),
  countries: z.array(z.string().min(1)).min(1),
  currency: z.enum(CURRENCIES),
  paymentTerms: z.string().optional(),
  freightTerms: z.string().optional(),
  wcInterestPct: z.number().min(0).max(1),
  lcInterestPct: z.number().min(0).max(1),
  marginPct: z.number().min(-1).max(1),
  commissionPct: z.number().min(-1).max(1),
});

// The terms a customer is priced at are cost data. Whoever can't see them can't set them: a new customer
// starts without any, and an existing one keeps what it has.
const HIDDEN_TERMS = { wcInterestPct: 0, lcInterestPct: 0, marginPct: 0, commissionPct: 0 };
const withoutTerms = (body: Record<string, unknown>) => Object.fromEntries(Object.entries(body ?? {}).filter(([k]) => !(k in HIDDEN_TERMS)));

customersRouter.post('/', requireRight('customers.add'), async (req, res) => {
  const parsed = schema.safeParse(canSeeCosts(req.user!) ? req.body : { ...req.body, ...HIDDEN_TERMS });
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const { countries, ...rest } = parsed.data;
  const data = { ...rest, countries: countries.join(',') };
  const customer = await prisma.customer.create({ data });
  await recordAuditLog({
    entityType: 'Customer',
    entityId: customer.id,
    entityLabel: customer.name,
    action: 'CREATE',
    before: null,
    after: data,
    changedById: req.user!.userId,
  });
  res.status(201).json(customerFor(customer, req.user!));
});

customersRouter.put('/:id', requireRight('customers.edit'), async (req, res) => {
  const parsed = schema.partial().safeParse(canSeeCosts(req.user!) ? req.body : withoutTerms(req.body));
  if (!parsed.success) return res.status(400).json({ error: validationMessage(parsed.error) });
  const { countries, ...rest } = parsed.data;

  const id = Number(req.params.id);
  const before = await prisma.customer.findUnique({ where: { id } });
  if (!before) return res.status(404).json({ error: 'Not found' });

  const data = { ...rest, ...(countries ? { countries: countries.join(',') } : {}) };
  const customer = await prisma.customer.update({ where: { id }, data });
  await recordAuditLog({
    entityType: 'Customer',
    entityId: customer.id,
    entityLabel: customer.name,
    action: 'UPDATE',
    before,
    after: data,
    changedById: req.user!.userId,
  });
  res.json(customerFor(customer, req.user!));
});

addRemoval(customersRouter, {
  right: 'customers.delete',
  entityType: 'Customer',
  label: (c: { name: string }) => c.name,
  find: (id) => prisma.customer.findUnique({ where: { id } }),
  inUse: async (id) => anyLinked(await prisma.customer.findUnique({ where: { id }, select: { _count: { select: { quotes: true, quoteTemplates: true, quoteTemplateGroups: true, catalogues: true } } } })),
  remove: (id) => prisma.customer.delete({ where: { id } }),
  setActive: (id, active) => prisma.customer.update({ where: { id }, data: { active } }),
});
