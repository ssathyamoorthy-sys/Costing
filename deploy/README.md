# Deploying to the company server (Windows, LAN-only)

This app runs as a single Node.js process that serves both the API and the
built frontend, so no reverse proxy or second server is needed. It's meant
to run on the office network only — not exposed to the public internet.

## One-time setup

1. **Install Node.js** (LTS, v20 or v22) from nodejs.org.

2. **Install Git for Windows** and clone the repo. The path below is just an
   example — clone it anywhere (e.g. `Documents\GitHub\Costing` works fine
   too); `deploy\redeploy.bat` and `deploy\rollback.bat` figure out their
   own location automatically, so there's no path to hardcode:
   ```
   git clone https://github.com/ssathyamoorthy-sys/Costing.git D:\CostingApp
   cd D:\CostingApp
   ```

3. **Install dependencies and build both halves:**
   ```
   cd backend
   npm install
   npm run build
   cd ..\frontend
   npm install
   npm run build
   ```

4. **Create `backend\.env`** (not committed to git):
   ```
   DATABASE_URL="file:./prod.db"
   JWT_SECRET="<a long random string - do not reuse the dev default>"
   PORT=4000
   NODE_ENV=production
   ```
   Generate `JWT_SECRET` with `openssl rand -hex 32`, or:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   It signs login sessions, so it should be unique to this server and kept
   secret. `NODE_ENV=production` isn't optional - with it set, the app
   refuses to start if `JWT_SECRET` is missing or still the dev default,
   instead of silently running with a guessable secret.

   **To also get the alerts by email** (quote waiting for approval, approved,
   sent back, yarn rates, etc.), nothing is needed in this file: once the app
   runs, sign in as an Admin, open **Email alerts** under Administration, enter
   the mailbox the alerts should come from and press "Send a test email". The
   same page has everyone's email ID and which alerts go out. It takes effect
   at once, without a restart.
   - Google: turn on 2-Step Verification for that account and create an
     [app password](https://support.google.com/accounts/answer/185833); the
     normal password is refused.
   - Microsoft 365: "Authenticated SMTP" has to be allowed for the mailbox (admin
     center: the user, Mail, Manage email apps).
   - The server must be allowed to reach the mail server on port 587 (or 465).

   The password is stored encrypted with `JWT_SECRET`, so after changing
   `JWT_SECRET` it has to be entered again. A mailbox set up earlier with
   `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` lines in this
   file keeps working until one is saved on the page.

   **To enable AI filling** (merchandisers upload a screenshot or an Excel file,
   or paste an email, and get the quote form filled in to check), add one line
   to the same `backend\.env`, with a key from Google AI Studio
   (aistudio.google.com/apikey):
   ```
   GEMINI_API_KEY="<the key>"
   ```
   Then restart the service, or just re-run `deploy\redeploy.bat`. The server
   must be allowed to reach generativelanguage.googleapis.com.
   - Use a key from a Google Cloud project **with billing switched on**. What is
     sent includes the enquiry and the names of your customers, products and
     yarns. Google's terms let it use what is sent with a free key to improve its
     products, but not with a paid one.
   - Never put the key in the code, on GitHub or in a chat. Whoever has it can use
     it at your cost.
   - It uses Gemini Flash-Lite. `GEMINI_MODEL="..."` picks another model.
   - Claude can be used instead: leave GEMINI_API_KEY out and add
     `ANTHROPIC_API_KEY="..."` with a key from console.anthropic.com.

   Without either key the button still shows, but answers that AI filling is not
   set up; nothing else is affected.

5. **Set up the production database:**
   ```
   cd backend
   npx prisma migrate deploy
   npx prisma generate
   npx tsx prisma/seed.ts
   ```
   This creates the initial accounts, including an `admin` login - change
   its password immediately after first login (Change password page), and
   from then on create new users from the **User Rights** panel in the app.

6. **Install NSSM** (nssm.cc) and register the app as a Windows Service so
   it survives reboots and restarts automatically if it crashes:
   ```
   nssm install TerryTowelCosting
   ```
   In the dialog that opens:
   - Path: full path to `node.exe` (e.g. `C:\Program Files\nodejs\node.exe`)
   - Startup directory: full path to wherever you cloned it, plus `\backend`
   - Arguments: `dist\server.js`

   Then start it:
   ```
   nssm start TerryTowelCosting
   ```
   If `nssm` isn't on the system PATH, use its full path instead (e.g.
   `C:\nssm\win64\nssm.exe install TerryTowelCosting`) for this one-time setup.
   `redeploy.bat` and `rollback.bat` don't need `nssm.exe` at all day to day -
   they stop and start the service with Windows' own built-in `net stop`/
   `net start`, which work on any registered service by name regardless of
   whether `nssm.exe` itself is reachable from a given terminal.

7. **Open the firewall to the office network only:**
   Add a Windows Firewall inbound rule for TCP port 4000, scoped to the
   office's local subnet (not "Any address"). Other PCs on the network can
   then reach the app at `http://<this-server's-hostname-or-IP>:4000`.

8. **Set up nightly automated backups** (Task Scheduler):

   There is no backup of your data without this step. `redeploy.bat`'s
   pre-migration snapshot (see below) only protects against a bad update -
   it lives on this same disk, so a disk failure or accidental delete still
   loses everything without a real backup schedule.

   - Open **Task Scheduler** → **Create Task...** (not "Create Basic Task",
     so you get the full options below).
   - **General** tab: name it `Terry Towel Costing Backup`; select "Run
     whether user is logged on or not"; tick "Run with highest privileges".
   - **Triggers** tab → **New...**: Daily, at a quiet time (e.g. 2:00 AM).
   - **Actions** tab → **New...**:
     - Program/script: full path to `deploy\backup-db.bat` (e.g.
       `D:\CostingApp\deploy\backup-db.bat`)
     - Start in: the `deploy` folder itself (e.g. `D:\CostingApp\deploy`)
   - Save, then right-click the task → **Run** once to confirm it works -
     you should see a new file appear under `deploy\backups\scheduled\`.

   Backups are kept for 30 days and pruned automatically by the script
   itself - no separate cleanup task needed. This only writes to the same
   disk as the live database, though, so it does **not** protect against
   disk failure or theft - for that, periodically copy the
   `deploy\backups\scheduled` folder to a second machine, a NAS, or a cloud
   folder (OneDrive/Google Drive both work fine for this).

## Updating after a code change

Every future update is one command, from an Administrator Command Prompt,
run from inside the repo (anywhere inside it — it finds its own root):
```
deploy\redeploy.bat
```
It pulls the latest code, rebuilds both halves, applies any new database
migrations, and restarts the service.

**What this does and doesn't touch:**
- Your data — quotes, customers, raw material rates, users, everything in
  the database — is **never affected** by an update. The database file
  (`backend\prod.db`) and the `.env` file are both excluded from git, so
  `git pull` can't overwrite or reset them; they only ever exist on this
  server. Every schema migration in this project is additive (adds new
  optional fields) and never removes or changes existing ones, so older
  data always keeps working after an update.
- The service is stopped near the start (so the rebuild can replace files
  it has open) and only started again once every step has succeeded - so
  the app is briefly offline during an update, start to finish. If any
  step fails partway, the script stops immediately **without** restarting
  the service, and tells you to run `deploy\rollback.bat` rather than
  leaving you to guess whether what's on disk right now actually works.
- Before pulling anything, it automatically records the exact version that
  was running, so it can be undone (see below).

## Rolling back a bad update

If an update causes a problem, run:
```
deploy\rollback.bat
```
It asks for confirmation, then moves the code back to exactly the version
that was running immediately before the last `redeploy.bat` run, rebuilds,
and restarts the service. Like updating, this never touches your data —
only the application code moves backward. (An older version may not show
what it doesn't know about yet, such as a second purchase order file on a
quote. It is kept, and is back after the next update.)

Don't run `redeploy.bat` again right after a rollback until the problem has
actually been fixed on GitHub - otherwise it just pulls the same broken
version straight back.

Rollback only goes back one step (to before the *last* update) — it's meant
for "that last update broke something, undo it," not a general-purpose time
machine. If you need to go back further, say so and I'll walk through it.

## Troubleshooting

- **Service won't start:** check `sc query TerryTowelCosting` (built in, no
  PATH dependency on `nssm.exe`), and look for errors by running
  `node dist\server.js` directly from the `backend` folder in a terminal to
  see the actual error.
- **Nobody else on the network can reach it:** confirm the firewall rule
  from step 7, and that they're using this server's actual hostname/IP,
  not `localhost`.
- **`git pull` fails with "local changes would be overwritten":** `redeploy.bat`
  already auto-discards local `package-lock.json` drift before pulling (the
  most common cause - npm regenerates it slightly on every install). If it's
  some other file, run `git status` to see what changed, then
  `git checkout -- <path>` to discard it if it's safe to lose, before
  retrying `git pull`.
