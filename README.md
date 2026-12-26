# Terry Towel Costing - Adwaith Lakshmi Industries

Web app that replaces the Price Working / Costing module framework spreadsheets:
raw material rate management, product/customer/general masters, a merchandiser
quote builder with live costing, and a supervisor approval workflow that
produces a customer-ready PDF/Excel quotation.

## Stack

- **Backend**: Node.js + Express + TypeScript + Prisma + SQLite (`backend/`)
- **Frontend**: React + TypeScript + Vite (`frontend/`)
- Designed to run as a **single Node process** in production (the backend
  serves the built frontend), backed by a single SQLite file - no separate
  database server to install or manage.

## First-time setup

```bash
cd backend
npm install
npx prisma migrate deploy   # creates/updates dev.db
npx tsx prisma/seed.ts      # seeds 4 users + starter masters - CHANGE PASSWORDS AFTER
cd ../frontend
npm install
```

Seeded users (username / password, all `ChangeMe123!`): `admin`, `supervisor`,
`purchase`, `merchandiser`. Change every password after first login - there's
no UI for that yet, so for now update `backend/prisma/seed.ts` or add a
"change password" endpoint before going live.

## Local development

Two terminals:

```bash
cd backend && npm run dev     # API on http://localhost:4000, auto-reloads
cd frontend && npm run dev    # UI on http://localhost:5173, proxies /api to :4000
```

## Production deployment (single process, on your own server)

```bash
cd backend && npm run build          # compiles to backend/dist
cd ../frontend && npm run build      # builds to frontend/dist
cd ../backend
NODE_ENV=production PORT=4000 node dist/server.js
```

The backend detects `frontend/dist` and serves the whole app (API + UI) on
one port - point your reverse proxy (nginx/IIS) or firewall at that port and
you're done. No separate frontend server needed.

**Before going live**, set real values in `backend/.env`:

- `JWT_SECRET` - change from the placeholder
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` - optional:
  the mailbox for email alerts, only used until an Admin saves one under
  Administration, Email alerts.
- `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY`) - optional: turns on AI filling of quotes
  from a screenshot, an Excel file or an email. See `deploy/README.md`.
- `DATABASE_URL` - defaults to a local `dev.db` file; point it at wherever you
  want the SQLite file to live on the server (back this file up regularly -
  it's the entire database).

## What's implemented

- **Raw Material Master**: Purchase submits a rate + validity window,
  Supervisor approves/rejects. Expired rates fall back to the last approved
  price with a warning rather than blocking costing. Supervisor can also
  override a material's price for one specific quote line, which notifies
  Purchase (in-app + email).
- **Product/Quality Master**: process parameters (weaving wastage, velour
  charges/loss, weight loss, transport, rejection), a 4-slot yarn recipe with
  mixing-% validation (warns if it doesn't total 100%), and default
  accessory costs per piece (overridable per quote line).
- **Customer Master**: payment/freight terms, W.C./LC interest, margin,
  commission.
- **General Mapping**: currency exchange rates (INR/USD/GBP/EUR, updated
  weekly), export freight rate, and per-item-type stitching/packing cost
  (Bath Towel, Hand Towel, Bath Sheet, Face Towel, Bathrobe).
- **Costing engine** (`backend/src/costing/engine.ts`): a direct port of the
  BOM waste-compounding chain and cost stack from `Price Working .xlsx`,
  unit-tested against the workbook's own cached values.
- **Quotes**: multi-line, multi-currency, full cost breakup per line,
  Draft -> Pending Approval -> Approved/Rejected -> Sent -> Won/Lost workflow,
  PDF and Excel export with the company letterhead.
- **xlsx import/export** for Raw Materials, Products, and Customers, for
  bulk onboarding of existing spreadsheet data and for backups.
- **Product Library & Catalogues**: a visual library of designs (photos,
  sizes/GSM, composition, colourways, packing, MOQ, lead time) kept by a
  **Designer** - who is locked out of everything else, costs included - one at
  a time or in bulk through Excel (export, edit, preview, import; photos are
  matched to designs by file name, e.g. `ALI-BT-0412-2.jpg`). Designs start as
  Drafts and only **Published** ones are visible to merchandisers, who tick
  designs into a **catalogue** (2/4/6 per A4 page, choice of details, no
  prices) exported as a branded PDF, or start a quote from a design
  ("Quote this design" / "Pick from library" fills product, item type, size and
  GSM). Photos are shrunk in the browser and stored **inside the database**, so
  the DB file (and each nightly backup of it) grows with the library - see
  `backend/scripts/backup-db.js` to adjust how many backups are kept. The
  Designer account is not seeded: create it under Users and rights. Towels are sized
  by width x length; a bathrobe (item type Bathrobe, or - with no item type
  linked - a "robe" category) is sized by **size name and GSM** only, as length
  and width don't apply to a garment (Excel: `S@400, M@400, XL@420`).
  **Who can change what** (as the rights stand at first): only a Supervisor or Admin can change, publish or
  delete a saved design (one at a time, or tick several for a bulk delete),
  remove or reorder its photos, and change or delete a saved catalogue. The
  Designer adds new designs (always Drafts - an Excel import can add designs but
  skips codes already in the library) and adds photos to a Draft; a merchandiser
  builds catalogues but, once saved, cannot change or delete them.
- **Purchase order**: up to 3 files per quote (PDF, JPG or PNG, 10 MB each),
  dropped onto the quote or chosen. At least one is needed before "Lock &
  finalize"; after that they can't be changed.
- **Email alerts** (Administration, Admin only): the mailbox alerts are sent from,
  with a test email, everyone's email ID, and for each of the nine kinds of alert
  whether it is emailed and to which other addresses (`lib/alerts.ts`). Alerts
  always show in the app. Emails go out one after the other in the background
  (`lib/mailer.ts`), so a mail server that is slow or down never holds anyone up;
  when one can't be sent, the Admins get a notification that says why. The mailbox
  password is encrypted (`lib/secret.ts`) and never sent to the browser.
- **User rights** (Users and rights, tab "Rights", Admin only): what each role may
  view, add, edit and delete in every module, plus "special rights" such as seeing
  costs, approving, locking and assigning. A person can be given rights that differ
  from their role; changing somebody's role removes those. A change applies at once
  (an open page follows within half a minute) and is written to the change log.
  The rights the app starts with are in `backend/src/lib/rights.ts` (`BUILT_IN`);
  only what differs from them is stored. Managing users and rights itself can't be
  given away, and an Admin always has every right.
- **Deleting from a master**: a raw material, product, customer, item type,
  processing charge, accessory type or HSN code that was never used is removed; one
  that is in use is hidden ("Show hidden" brings it back), so that old quotes stay
  as they are.
- **Assigning a quote**: a Supervisor or Admin can hand any quote to an active
  Merchandiser or Senior Merchandiser ("Change" next to "Assigned to" on the
  quote, or "Assign to" when creating one). That person then edits, submits
  and is notified about it, and their manager sees it; the merchandiser it was
  with no longer does. "Created by" stays as a record.
- **Teams and send-back**: a Senior Merchandiser manages up to 3
  merchandisers and sees their quotes (read-only); a Supervisor - or the
  owner's manager - can send a pending quote back for correction with remarks
  instead of rejecting it, and the merchandiser edits and resubmits.

## Known gaps / next steps

- Reverse-import of a legacy `Price Working.xlsx`-style file to auto-create a
  Product master entry (deferred per discussion - forward export/import of
  the app's own templates is done, this is the harder reverse direction).
- The CIF/freight container-fill factor and the market-benchmark comparison
  cells seen on the original Summary sheet were flagged as "resolve later"
  and are not modeled yet.
- No password-change UI yet - change the seeded passwords via a direct DB
  update or add that screen before go-live.
- Mobile app - the web UI is usable on a phone browser today; a native/PWA
  wrapper reusing this same backend API is the planned next phase once the
  web app is validated in daily use.
