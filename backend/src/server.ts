import 'dotenv/config';
// Patches Express so a rejected promise inside an async route handler is forwarded to the
// error-handling middleware below, instead of becoming an unhandled rejection that crashes
// the whole process (and every other user's request with it). Must load before any router
// below handles a request - importing it first guarantees that.
import 'express-async-errors';
import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { Prisma } from '@prisma/client';
import { authRouter } from './routes/auth';
import { rawMaterialsRouter } from './routes/rawMaterials';
import { productsRouter } from './routes/products';
import { itemTypesRouter } from './routes/itemTypes';
import { processingChargesRouter } from './routes/processingCharges';
import { accessoryTypesRouter } from './routes/accessoryTypes';
import { hsnCodesRouter } from './routes/hsnCodes';
import { customersRouter } from './routes/customers';
import { exchangeRatesRouter } from './routes/exchangeRates';
import { quotesRouter } from './routes/quotes';
import { quoteTemplatesRouter } from './routes/quoteTemplates';
import { proformasRouter } from './routes/proformas';
import { quoteTemplateGroupsRouter } from './routes/quoteTemplateGroups';
import { reportsRouter } from './routes/reports';
import { notificationsRouter } from './routes/notifications';
import { generalSettingsRouter } from './routes/generalSettings';
import { scenarioRulesRouter } from './routes/scenarioRules';
import { usersRouter } from './routes/users';
import { designsRouter } from './routes/designs';
import { cataloguesRouter } from './routes/catalogues';
import { rightsRouter } from './routes/rights';
import { emailAlertsRouter } from './routes/emailAlerts';

// Masters whose records are hidden rather than deleted while something uses them (lib/masterRemoval.ts).
const CAN_BE_HIDDEN = new Set(['RawMaterial', 'Product', 'Customer', 'ItemType', 'ProcessingCharge', 'AccessoryType', 'HsnCode']);

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.use('/api/auth', authRouter);
app.use('/api/raw-materials', rawMaterialsRouter);
app.use('/api/products', productsRouter);
app.use('/api/item-types', itemTypesRouter);
app.use('/api/processing-charges', processingChargesRouter);
app.use('/api/accessory-types', accessoryTypesRouter);
app.use('/api/hsn-codes', hsnCodesRouter);
app.use('/api/customers', customersRouter);
app.use('/api/exchange-rates', exchangeRatesRouter);
app.use('/api/quotes', quotesRouter);
app.use('/api/proformas', proformasRouter);
app.use('/api/quote-templates', quoteTemplatesRouter);
app.use('/api/quote-template-groups', quoteTemplateGroupsRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/general-settings', generalSettingsRouter);
app.use('/api/scenario-rules', scenarioRulesRouter);
app.use('/api/users', usersRouter);
app.use('/api/rights', rightsRouter);
app.use('/api/email-alerts', emailAlertsRouter);
app.use('/api/designs', designsRouter);
app.use('/api/catalogues', cataloguesRouter);

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use('/api', (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Problems with the request itself, from express.json(), multer or a malformed id in the URL.
  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'That file is too large to upload.' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request could not be read.' });
  if (err?.name === 'MulterError') return res.status(400).json({ error: `Upload failed: ${err.message}.` });
  if (err instanceof Prisma.PrismaClientValidationError) {
    // Almost always /quotes/abc - an id that isn't a number. Logged in case it is a real mistake.
    console.error(err);
    return res.status(400).json({ error: 'That address or value is not valid.' });
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      const fields = ((err.meta?.target as string[] | undefined) ?? []).join(', ') || 'this value';
      const hidden = CAN_BE_HIDDEN.has(String(err.meta?.modelName)) ? ' If it is not in the list, it was hidden: tick "Show hidden" to find and restore it.' : '';
      return res.status(409).json({ error: `${fields} already exists - choose a different value.${hidden}` });
    }
    if (err.code === 'P2025') {
      return res.status(404).json({ error: 'Not found' });
    }
    if (err.code === 'P2003') {
      return res.status(409).json({ error: 'This is linked to other records (or refers to one that no longer exists), so it could not be saved or removed.' });
    }
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

// Single-process deployment: if the frontend has been built (frontend/dist),
// serve it here so the whole app runs as one Node process on one port.
// In local dev, frontend/dist won't exist yet - run the Vite dev server
// separately instead (see frontend/package.json "dev" script).
const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 4000);
app.listen(PORT, () => {
  console.log(`Terry towel costing API listening on http://localhost:${PORT}`);
});
