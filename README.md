# AETHER — personalized email outreach from a Google Sheet

Beginner guide for **Arch Linux**. Every command below was checked against this project's actual files; the things that could not be tested are marked **NOT TESTED** (full list in section 12).

**Contents:** [1 What is AETHER](#1-what-is-aether) · [2 Requirements](#2-requirements) · [3 Install from zero](#3-install-from-zero-arch-linux) · [4 Environment (.env)](#4-environment-configuration-env) · [5 Google Cloud setup](#5-google-cloud-setup) · [6 Start AETHER](#6-start-aether) · [7 First-time setup](#7-first-time-setup-in-the-app) · [8 Troubleshooting](#8-troubleshooting) · [9 Testing](#9-testing) · [10 Production deployment](#10-production-deployment) · [11 Safety notes](#11-important-safety-notes) · [12 What is not tested](#12-verification-status) · [13 Folder structure](#13-project-folder-structure)

> **Windows:** not documented, because the commands could not be verified. (Running these Linux steps inside WSL2 is untested.)

---

## 1. What is AETHER?

You keep your contacts in a Google Sheet. AETHER imports them, groups them by category (for example Fashion, Fitness), writes a personalized email for each person using a local AI model (Llama through Ollama), shows you every email for approval, and then sends them through **your own Gmail account** on a schedule you control. It stops contacting people who reply, bounce or unsubscribe.

**Main features**

- Google Sheets import and automatic re-sync every 5 minutes (new, changed and removed rows). Syncing never sends email.
- Contacts page: search, filters, editing, bulk approve/exclude, duplicate and suppression handling.
- Templates per category with variables such as `{{name}}`, `{{company}}`, `{{industry}}` and fallbacks like `{{firstName|there}}`.
- AI personalization with validation that rejects invented links, email addresses, numbers and fake familiarity. Each email is generated once, saved, and never regenerated on retries.
- Campaigns: you review, edit and approve every email before anything is queued.
- Scheduler: interval, daily time window, send days, timezone (default Asia/Kolkata), daily limit, retries with backoff, pause/resume/cancel.
- Gmail sending (send-only permission), optional reply and bounce detection (separate read-only permission), one-click unsubscribe, permanent suppression checked right before every send.

**How the system works**

```mermaid
flowchart LR
  B[Your browser] --> W[Web app<br/>Next.js :3000]
  W --> PG[(PostgreSQL<br/>all data)]
  W --> R[(Redis / Valkey<br/>job queue + rate limits)]
  W --> G[Google<br/>sign-in, Sheets, Gmail]
  W --> O[Ollama<br/>Llama model]
  S[Sheets sync worker] --> G
  S --> PG
  SC[Scheduler worker<br/>every 15 s] --> PG
  SC --> R
  E[Email worker] --> R
  E --> PG
  E --> G
```

1. The **web app** is what you click on. It stores everything in **PostgreSQL**.
2. The **Sheets sync worker** copies new/changed rows from your sheet into PostgreSQL.
3. You approve contacts, write templates, and build a campaign. **Ollama** writes the emails; you approve each one.
4. When you launch, AETHER stores one scheduled job per email in PostgreSQL.
5. The **scheduler** hands due jobs to **Redis**; the **email worker** sends them (or only records them in mock mode). PostgreSQL is always the source of truth, so restarting Redis or a worker never loses or duplicates an email.

The three workers are separate programs from the web app. **Nothing is sent unless the workers are running.**

---

## 2. Requirements

| Software | Needed version | What it does | Tested with |
|---|---|---|---|
| **Node.js** | 20 or newer (22 LTS recommended) | Runs the web app and workers | v22.23.5 |
| **npm** | comes with Node | Installs the project's packages | 10.9.9 |
| **PostgreSQL** | 16 | The database | 16.15 |
| **Redis** or **Valkey** | Redis 7 (Valkey is a compatible replacement) | Job queue and rate limits | Redis 7.0.15. **Valkey: NOT TESTED** |
| **Ollama** | any recent | Runs the Llama model locally | **NOT TESTED** (a stand-in server was used) |
| **Git** | optional | Only if you clone instead of unzipping | – |
| **Docker + Compose** | optional | Alternative way to run PostgreSQL/Redis | **NOT TESTED** |
| A **Google account** | – | Sign-in is **only** possible with Google, so the Google setup in section 5 is required even in mock mode | – |

Disk/RAM: the Llama 3.2 3B model is roughly 2 GB to download and needs about 4 GB of free RAM.

---

## 3. Install from zero (Arch Linux)

### 3.1 Open a terminal
Press `Ctrl+Alt+T` (or open your terminal app). Every command below is typed there. Lines starting with `sudo` ask for your password.

### 3.2 Install the prerequisites
Arch replaced Redis with Valkey in its repositories, so install `valkey`. `nodejs-lts-jod` is Node 22 LTS (the version this project was tested with).

```bash
sudo pacman -Syu
sudo pacman -S --needed nodejs-lts-jod npm postgresql valkey ollama git unzip
```

If pacman says `nodejs` is installed and conflicts, answer **y** to replace it. Check:

```bash
node -v        # should print v22.x (anything 20+ should work)
npm -v
```

### 3.3 Set up PostgreSQL (first time only)
Arch does not create the database cluster for you.

```bash
sudo -iu postgres initdb --locale=C.UTF-8 --encoding=UTF8 -D /var/lib/postgres/data
sudo systemctl enable --now postgresql.service
pg_isready                    # expect: /run/postgresql:5432 - accepting connections
```

Create the database user and the two databases (`aether` for the app, `aether_test` for tests). The password `aether` is only for your own laptop:

```bash
sudo -u postgres psql -c "CREATE ROLE aether WITH LOGIN PASSWORD 'aether' CREATEDB;"
sudo -u postgres createdb -O aether aether
sudo -u postgres createdb -O aether aether_test
PGPASSWORD=aether psql -h localhost -U aether -d aether -c "select 1;"     # expect a table with 1
```

### 3.4 Start Redis (Valkey)

```bash
sudo systemctl enable --now valkey.service
valkey-cli ping               # expect: PONG
```

### 3.5 Get the project into a folder

```bash
mkdir -p ~/projects
cd ~/projects
unzip ~/Downloads/aether-final.zip      # creates the folder ~/projects/aether
cd ~/projects/aether
```

(Adjust the zip path if it is somewhere else.) All following commands are run **inside `~/projects/aether`**.

### 3.6 Install the project's packages

```bash
npm install
```

This also generates the Prisma database client automatically (the `postinstall` script) and needs an internet connection. It should end with `found 0 vulnerabilities`.

### 3.7 Create the `.env` file with generated secrets

```bash
npm run setup:env
```

This copies `.env.example` to `.env`, fills in `SESSION_SECRET`, `UNSUBSCRIBE_SECRET` and `ENCRYPTION_KEY` with fresh random values, and makes the file readable only by you. It refuses to overwrite an existing `.env`. Google credentials stay empty until section 5.

### 3.8 Create the database tables

```bash
npx prisma migrate deploy
```

Expected (from Prisma's documentation; **this exact command could not be run in the build environment because Prisma's engine download was blocked there**): it reports that it found 1 migration and applied `20261201000000_init`. If it fails, see [8.5](#85-prisma-errors). Then confirm 12 tables exist:

```bash
PGPASSWORD=aether psql -h localhost -U aether -d aether -c "\dt"
```

(The same migration SQL was applied to an empty PostgreSQL 16 database as a non-superuser role and all automated tests passed on it.)

### 3.9 (Optional) Prepare the test database

```bash
npm run test:setup
```
Expected: `Test database "aether_test" is ready: 1 migration(s) applied, 12 tables.`

### 3.10 Alternative: PostgreSQL and Redis with Docker instead of 3.3/3.4 (NOT TESTED)

```bash
sudo pacman -S --needed docker docker-compose
sudo systemctl enable --now docker.service
sudo usermod -aG docker $USER        # then log out and back in
docker compose up -d                 # starts PostgreSQL 16 and Redis 7 on ports 5432 and 6379
```
`docker-compose.yml` creates the user `aether` (password `aether`) and the databases `aether` and `aether_test`, matching `.env.example`. Do **not** run it together with the native services of 3.3/3.4: they use the same ports.

---

## 4. Environment configuration (`.env`)

`npm run setup:env` already created `.env`. Open it with `nano .env`. Never share it, post it, or commit it to git. Values below are for local development.

| Variable | Required | Local value | Secret? | What it does |
|---|---|---|---|---|
| `APP_URL` | yes | `http://localhost:3000` | no | Public address of the web app. Used for the Google redirect address and unsubscribe links. Must match the port you run on. |
| `DATABASE_URL` | yes | `postgresql://aether:aether@localhost:5432/aether` | **yes** (password) | PostgreSQL connection. |
| `TEST_DATABASE_URL` | for tests | `postgresql://aether:aether@localhost:5432/aether_test` | yes | A **separate** database for tests. The name must end in `_test`; tests erase it. |
| `SHADOW_DATABASE_URL` | only `db:check` | empty | yes | Scratch database for `npm run db:check`. |
| `SESSION_SECRET` | yes | generated | **yes** | Signs login cookies (32+ characters). |
| `ENCRYPTION_KEY` | yes | generated | **yes** | Encrypts stored Google tokens (exactly 32 random bytes, base64). If lost, you must reconnect Google. |
| `UNSUBSCRIBE_SECRET` | recommended | generated | **yes** | Signs unsubscribe links. Never change it after sending real emails. |
| `ALLOWED_EMAILS` | recommended for any public site | empty | no | Comma-separated Google emails allowed to sign in (for example `me@gmail.com`). Empty = any Google account Google lets through. |
| `ALLOW_INSECURE_APP_URL` | no | `false` | no | Real sending (`EMAIL_PROVIDER=gmail`) is **blocked** unless `APP_URL` is a public `https://` address, because every email contains an unsubscribe link. Set `true` only to test real sending to your own addresses from your laptop. |
| `GOOGLE_CLIENT_ID` | yes (to sign in) | from section 5 | no | Google OAuth client. |
| `GOOGLE_CLIENT_SECRET` | yes (to sign in) | from section 5 | **yes** | Google OAuth secret. |
| `REDIS_URL` | yes (workers) | `redis://localhost:6379` | no | Redis/Valkey address. |
| `EMAIL_PROVIDER` | no | `mock` | no | `mock` records sends but **never sends**. `gmail` sends real email. |
| `EMAIL_DAILY_LIMIT` | no | `400` | no | Safety cap of emails per account per day. |
| `EMAIL_FOOTER_TEXT` | no | empty | no | Your business name/address, shown above the unsubscribe link. |
| `OLLAMA_BASE_URL` | no | `http://localhost:11434` | no | Where Ollama runs. |
| `OLLAMA_MODEL` | no | `llama3.2:3b` | no | Model name. |
| `OLLAMA_TIMEOUT_MS` | no | `180000` | no | Maximum wait for one AI answer. |
| `POSTGRES_PASSWORD` | only `docker-compose.prod.yml` | – | **yes** | Not used locally. |

**Complete example** (this is what `.env` looks like; the secret lines are filled in by `npm run setup:env`):

```dotenv
APP_URL=http://localhost:3000
DATABASE_URL=postgresql://aether:aether@localhost:5432/aether
SHADOW_DATABASE_URL=
TEST_DATABASE_URL=postgresql://aether:aether@localhost:5432/aether_test
SESSION_SECRET=<generated: 64 random characters>
ENCRYPTION_KEY=<generated: 32 random bytes in base64>
UNSUBSCRIBE_SECRET=<generated: 64 random characters>
ALLOWED_EMAILS=
ALLOW_INSECURE_APP_URL=false
GOOGLE_CLIENT_ID=<from Google Cloud, section 5>
GOOGLE_CLIENT_SECRET=<from Google Cloud, section 5>
REDIS_URL=redis://localhost:6379
EMAIL_PROVIDER=mock
EMAIL_DAILY_LIMIT=400
EMAIL_FOOTER_TEXT=
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=llama3.2:3b
OLLAMA_TIMEOUT_MS=180000
```

Keep `EMAIL_PROVIDER=mock` until you have tested everything (section 11).

---

## 5. Google Cloud setup

**Why:** AETHER signs you in with Google and reads your sheet and sends through your Gmail. Google only allows that through an "OAuth app" that you create for yourself (free). Google renames menus now and then, so if a menu name differs, look for the equivalent.

1. Open <https://console.cloud.google.com/> and sign in with the Google account you will use.
2. Top bar, project picker, **New Project**. Name it `AETHER`, click **Create**, then select it.
3. **Enable the APIs:** menu **APIs & Services > Library**. Search for **Google Sheets API**, open it, click **Enable**. Do the same for **Gmail API**.
4. **Configure the consent screen** (menu **APIs & Services > OAuth consent screen**, also shown as **Google Auth Platform**):
   - User type **External** (choose **Internal** only if you use a Google Workspace organisation and everyone is in it).
   - Fill in app name `AETHER`, your email as support and developer contact.
   - **Scopes / Data access:** add `.../auth/userinfo.email`, `.../auth/userinfo.profile`, `openid`, and these three (AETHER asks for each only when you use that feature):
     - `https://www.googleapis.com/auth/spreadsheets.readonly`
     - `https://www.googleapis.com/auth/gmail.send`
     - `https://www.googleapis.com/auth/gmail.readonly` (only for reply detection; you may skip it)
   - **Test users:** add **your own Gmail address** (and anyone else who will sign in). Only listed test users can sign in while the app is in Testing mode.
5. **Create the credentials:** **APIs & Services > Credentials > Create credentials > OAuth client ID**.
   - Application type: **Web application**, name `AETHER local`.
   - **Authorized redirect URIs > Add URI:** exactly

     ```
     http://localhost:3000/api/auth/google/callback
     ```
     (One address serves sign-in, Sheets, Gmail send and Gmail read. No trailing slash. If you run on another port, use that port here and in `APP_URL`.)
   - **Create.** Copy the **Client ID** and **Client secret**.
6. Put them in `.env` (`nano .env`):

   ```dotenv
   GOOGLE_CLIENT_ID=your-client-id-from-google
   GOOGLE_CLIENT_SECRET=your-client-secret-from-google
   ```
   Restart the web app after editing `.env`.

**Testing-mode limits you will notice**

- Google shows **"Google hasn't verified this app"** when you sign in. Click **Advanced**, then **Go to AETHER (unsafe)**. This is expected for your own app.
- Apps in **Testing** mode can have only 100 test users, and **refresh tokens expire after about 7 days**. After that, Sheets/Gmail stop working until you click **Reconnect** on the Google Sheets page or in Settings. (Google's policy can change; check Google's current OAuth documentation.)
- Making the app public requires Google verification. `gmail.send` and `spreadsheets.readonly` are *sensitive* scopes; `gmail.readonly` is a *restricted* scope (extra security assessment). For personal use, stay in Testing mode.

---

## 6. Start AETHER

You need three terminals (open each in `~/projects/aether`; the Ollama one can be anywhere).

| Terminal | Command | What it is |
|---|---|---|
| **1: Web app** | `npm run dev` | The website. Open <http://localhost:3000> |
| **2: Background workers** | `npm run workers` | Sheets sync + scheduler + email sender (three programs together) |
| **3: Ollama** (only if the service is not already running) | `ollama serve` | The AI. If you ran `sudo systemctl enable --now ollama.service` you do not need this terminal. |

First time only, download the AI model (about 2 GB; Ollama must be running):

```bash
ollama pull llama3.2:3b
```

Ollama service on Arch (service name not verified; if it does not exist just use `ollama serve`):

```bash
sudo systemctl enable --now ollama.service
```

Open <http://localhost:3000>. On the **Campaigns** page it should say **Sending workers: running** (give it ~30 seconds after starting). **AI Studio** shows whether Ollama and the model are ready.

**Faster, production-style run** (recommended for real use, since `npm run dev` is for development):

```bash
npm run build
npm start          # web app on http://localhost:3000
```

**Stopping safely:** press `Ctrl+C` once in terminals 1 and 2 (workers finish the current job and close cleanly; this can take about 10 seconds, so wait). Stop Ollama with `Ctrl+C` or `sudo systemctl stop ollama.service`. PostgreSQL and Valkey can keep running; stop them with `sudo systemctl stop postgresql.service valkey.service`.

### See it work without Google or Ollama (simulation)

```bash
npm run build
npm run simulate
```

This starts the real web app and workers plus a stand-in for Ollama, creates test contacts, a template and a campaign through the real API, lets the workers "send" 3 emails (mock mode, nothing leaves your computer), tests unsubscribe and cancellation, renders every page, then deletes its test user. It takes 1.5-2 minutes and must end with `SIMULATION PASSED (16 steps)`. It needs PostgreSQL, Redis and the migrated database, and ports 3100 and 11435 free.

---

## 7. First-time setup in the app

Do section 5 first (sign-in needs it).

1. **Sign in:** open <http://localhost:3000>, click **Sign in with Google**, choose your test-user account, accept the warning (section 5). Your account is created automatically.
2. **Google Sheets page:** click **Connect Google Sheets** and allow read-only access. Paste your spreadsheet URL, click **Find worksheets**, pick a worksheet, **Detect columns**, check the mapping (one column must be **Email**; **Content type** or **Industry** becomes the category), then **Import contacts**. A sheet needs a header row, for example `Name, Email, Company, Content Type`.
3. **Contacts page:** imported people are **Pending**. Review them, select rows, click **Approve**. Only **Approved** contacts can join a campaign.
4. **Templates page:** create a template whose **category matches your contacts' category** (for example `Fashion`). Click variable buttons to insert `{{name}}` etc. Click **Render** to preview with a real contact.
5. **Ollama:** `ollama pull llama3.2:3b` (section 6), then open **AI Studio**; it should say `Ready: llama3.2:3b`. Pick a template and contact, **Generate preview**. This does not save anything.
6. **Campaigns page > New campaign:** pick the categories, templates, schedule (days, time window, seconds between emails, max per day, timezone), then **Create draft**. In the campaign: **Add eligible contacts** → **Generate emails** (slow on a laptop CPU; it shows progress) → click a row to read, edit, **Approve**, **Reject** or **Regenerate** → **Approve all generated** → **Launch…** → **Confirm launch**. You can **Pause**, **Resume** or **Cancel** at any time.
7. **Watch it:** campaign page and **Activity** page.

**Mock mode vs real Gmail**

| | `EMAIL_PROVIDER=mock` (default) | `EMAIL_PROVIDER=gmail` |
|---|---|---|
| What "send" does | Records a fake send in the database | Sends through your Gmail account |
| Needs Gmail connection | No | Yes: Settings > **Connect Gmail**, then choose the sender in the campaign |
| Real recipients get email | **Never** | Yes |

To switch to real sending: edit `.env`, set `EMAIL_PROVIDER=gmail`, **and also `ALLOW_INSECURE_APP_URL=true` while you are testing from your laptop** (otherwise launching a campaign is refused with "Real sending is blocked: APP_URL ... is not a public https address", because the unsubscribe link in every email would point to your laptop; those test emails' unsubscribe links will not work for anyone else, so send them only to yourself). Restart the web app **and** the workers, open **Settings**, click **Connect Gmail**, then **Send test email to myself** and check your inbox. First try a campaign with 3-5 addresses you own. Optional: Settings > **Allow Gmail read access** enables reply and bounce detection.

---

## 8. Troubleshooting

### 8.1 Command / tool problems
- **`node: command not found`** → `sudo pacman -S nodejs-lts-jod npm`, then open a new terminal.
- **`npm install` fails while downloading** → check your internet connection, then run it again. Prisma downloads files during install.
- **`EADDRINUSE` / "port 3000 already in use"** → find it: `ss -ltnp | grep 3000`. Stop that program, or use another port: `npm run dev -- -p 3001`, then set `APP_URL=http://localhost:3001` in `.env` and add `http://localhost:3001/api/auth/google/callback` as a redirect URI in Google.

### 8.2 PostgreSQL
- **`connection refused`** or `P1001: Can't reach database server` → `systemctl status postgresql.service`; start it with `sudo systemctl start postgresql.service`; `pg_isready`.
- **`password authentication failed`** (`P1000`) → the user/password in `DATABASE_URL` must match section 3.3 (`aether` / `aether`). Reset: `sudo -u postgres psql -c "ALTER ROLE aether WITH PASSWORD 'aether';"`.
- **`database "aether" does not exist`** → run the `createdb` commands in 3.3.
- **`initdb` says the directory is not empty** → the cluster already exists; skip that command.

### 8.3 Redis / Valkey
- **`ECONNREFUSED 127.0.0.1:6379`** or `[redis] ...` lines in the web log → `sudo systemctl start valkey.service`, then `valkey-cli ping` (expect `PONG`).
- Worker exits with **`REDIS_URL is required to run the ... worker`** → `REDIS_URL` is missing in `.env`.
- **Campaigns page says `Sending workers: not detected (run npm run workers)`** → terminal 2 is not running, or `REDIS_URL` is wrong.

### 8.4 Missing or wrong settings
- Web/worker stops with **`Invalid environment configuration:` followed by lines like `- SESSION_SECRET: ...`** → that variable is missing or malformed in `.env`. If you lost the file, run `npm run setup:env` after moving the old one away.
- Login page says **Setup required** → it lists the missing variables. Set them, restart the web app.
- Any change to `.env` needs a restart of the web app and the workers.

### 8.5 Prisma errors
- **`Cannot find module '@/generated/prisma/client'`** (or similar "generated" error) → `npm run db:generate`.
- **`P3005 The database schema is not empty`** when running `migrate deploy` on a database you already filled by hand → tell Prisma the migration is already applied: `npx prisma migrate resolve --applied 20261201000000_init`.
- **`P1001` / `P1000`** → see 8.2.
- Fallback if `npx prisma migrate deploy` itself fails to run on your machine: apply the SQL directly, then mark it applied:
  ```bash
  PGPASSWORD=aether psql -h localhost -U aether -d aether -v ON_ERROR_STOP=1 -f prisma/migrations/20261201000000_init/migration.sql
  npx prisma migrate resolve --applied 20261201000000_init
  ```

### 8.6 Docker
- **`permission denied while trying to connect to the Docker daemon socket`** → `sudo usermod -aG docker $USER`, log out and in; make sure `sudo systemctl start docker.service`.
- **`port is already allocated` / `address already in use` on 5432 or 6379** → a native PostgreSQL/Valkey is already running; use one or the other.

### 8.7 Ollama / AI (messages are shown in AI Studio or on the campaign page)
- **`Cannot reach Ollama at http://localhost:11434. Start it with "ollama serve".`** → run `ollama serve` (or start the service).
- **`Model "llama3.2:3b" is not installed in Ollama. Run: ollama pull llama3.2:3b`** → run that command.
- **`Ollama did not answer within 180 seconds...`** → the model is slow on your CPU; raise `OLLAMA_TIMEOUT_MS` in `.env` or close other programs.
- **`The AI output was rejected: ...`** → AETHER's safety check caught something the model invented (a link, number or claim). Click **Regenerate**, shorten or simplify the template, or try a larger model (`ollama pull llama3.1:8b`, set `OLLAMA_MODEL`). Rejected output is never saved or sent.

### 8.8 Google sign-in and APIs
- **`Error 400: redirect_uri_mismatch`** → the redirect URI in Google must be exactly `http://localhost:3000/api/auth/google/callback` (same port as `APP_URL`).
- **`Error 403: access_denied` / "app has not completed verification"** → add your Gmail address under **Test users** (section 5, step 4).
- **Login page: `This Google account is not allowed to use this AETHER installation.`** → your email is not in `ALLOWED_EMAILS`; add it (or empty the setting) and restart.
- **Login page: `Google sign-in was cancelled.`** → you pressed Cancel/Deny on Google's screen.
- **`The sign-in session expired or was invalid. Try again.`** → open <http://localhost:3000> again (cookies must be enabled and the address must match `APP_URL`, e.g. do not mix `localhost` and `127.0.0.1`).
- **`Google did not return a refresh token. Remove AETHER's access in your Google account and connect again.`** → go to <https://myaccount.google.com/permissions>, remove AETHER, reconnect.
- **Sheets/Gmail worked, then stopped after ~7 days** → Testing-mode token expiry (section 5). Click **Reconnect**.
- **`Spreadsheet or worksheet not found, or it is not shared with the connected Google account.`** → open the sheet with the same Google account you connected.

### 8.9 Gmail sending
- **`Google access was revoked or expired. Reconnect Gmail.`** or **`Gmail sending permission is missing...`** → Settings > **Reconnect Gmail**, and tick the sending permission.
- **`Real sending is blocked: APP_URL (...) is not a public https address ...`** → expected on a laptop. For tests with your own addresses set `ALLOW_INSECURE_APP_URL=true` in `.env` and restart; for real recipients deploy with a public https `APP_URL` (section 10).
- **Campaign shows `Paused automatically: ...`** → Gmail's limit or an authentication problem; fix it and click **Resume**.
- **`Gmail sending limit reached. Sending resumes in the next window.`** → Gmail reported its limit; the campaign pauses itself, wait and click **Resume**. AETHER's own limits (`EMAIL_DAILY_LIMIT`, the campaign's "max per day") do not pause the campaign: the remaining emails simply wait for the next sending window.
- **An email shows FAILED with `It may or may not have been delivered: check the Sent folder ...`** → the connection broke or timed out while sending, so Gmail may have accepted it. AETHER never resends these automatically (that could email the person twice). Look in your Gmail **Sent** folder for the Message-ID shown; if it is there, nothing more to do; if not, add the contact to a new campaign.
- **Emails go out slower than the interval you set** → the interval is a *minimum*: AETHER also waits for the scheduler's 15-second rhythm, and it only sends inside the campaign's window and send days, even for retried emails.

### 8.10 Campaign does nothing
Check in this order: (1) workers terminal is running (`Sending workers: running` on the Campaigns page); (2) campaign status is **Running** (not Paused/Scheduled); (3) the current time is inside the campaign's window and send days, in the campaign's timezone; (4) the daily limit is not reached; (5) `EMAIL_PROVIDER` is what you expect; (6) the **Activity** page and the worker terminal output.

---

## 9. Testing

All commands run in the project folder.

| What | Command | Successful output (from real runs) |
|---|---|---|
| Type check | `npx tsc --noEmit` | Prints nothing and returns to the prompt. |
| Prepare test DB | `npm run test:setup` | `Test database "aether_test" is ready: 1 migration(s) applied, 12 tables.` |
| Unit + integration tests | `npm test` | `Test Files  26 passed (26)` and `Tests  331 passed (331)`, about 1 minute. Needs PostgreSQL and Redis running. No real email, Google or Ollama is used. |
| Production build | `npm run build` | `✓ Compiled successfully` and a route list. |
| Smoke test (web app must be running: `npm start` in another terminal) | `npm run smoke` | Many `PASS` lines and `passed=43 failed=0`. Creates a harmless `dev@example.com` user in your dev database. |
| End-to-end simulation | `npm run simulate` | 16 `STEP` lines ending `OK`, then `SIMULATION PASSED (16 steps)`. |
| Database tables exist | `PGPASSWORD=aether psql -h localhost -U aether -d aether -c "\dt"` | 12 tables (`User`, `Lead`, `Campaign`, `EmailJob`, ...). |
| Migrations match the schema | `npm run db:check` | **NOT TESTED.** Needs an empty scratch database: `sudo -u postgres createdb -O aether aether_shadow`, set `SHADOW_DATABASE_URL=postgresql://aether:aether@localhost:5432/aether_shadow` in `.env`. Expected: "No difference detected." |
| Dependency security | `npm audit` | `found 0 vulnerabilities` (at the time of release). |

---

## 10. Production deployment

**Your laptop cannot run AETHER while it is switched off.** To keep sending when your laptop is off, the web app, the three workers, PostgreSQL and Redis must run on a computer that is always on (a cloud service or a server). Local `npm run workers` stops when you shut down.

**What must run**

| Piece | Command | Notes |
|---|---|---|
| Web service | `npm run build` then `npm start` | Needs HTTPS and a public address. |
| Worker service | `bash scripts/start-workers.sh` | Runs sheets sync + scheduler + email sender. Must run all the time. |
| PostgreSQL 16 | managed service or container | **Persistent storage required**: all contacts, campaigns, jobs. Back it up. |
| Redis 7 | managed service or container | Turn on persistence (`--appendonly yes`). Queue state is rebuilt from PostgreSQL if lost. |
| Ollama | separate machine/container | Needs about 4 GB free RAM for `llama3.2:3b` (a GPU is much faster). Mount a persistent volume for `/root/.ollama` so the model is not re-downloaded. Set `OLLAMA_BASE_URL` to an address the web app **and** workers can reach. A hosted app cannot reach Ollama on your laptop. |

**Steps (self-hosted with Docker Compose; NOT TESTED because Docker was unavailable when this was built)**

```bash
cp .env.example .env     # edit: APP_URL=https://your-domain, EMAIL_PROVIDER=gmail, secrets, Google credentials
echo "POSTGRES_PASSWORD=choose-a-strong-password" >> .env
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml --profile ollama up -d      # optional bundled Ollama
docker compose -f docker-compose.prod.yml exec ollama ollama pull llama3.2:3b
```

`docker-compose.prod.yml` runs migrations (`migrate` service), the web app (port 3000) and the workers. Put an HTTPS reverse proxy (Caddy, nginx, Traefik) in front of port 3000.

**Railway** (also untested): create a project with PostgreSQL and Redis; add this repository twice (it has a `Dockerfile`): service **web** (pre-deploy command `npx prisma migrate deploy`, health check path `/login`) and service **worker** (start command `bash scripts/start-workers.sh`). Give both the same environment variables (`DATABASE_URL`/`REDIS_URL` reference the Railway services). Vercel can host only the web app; the workers still need an always-on host.

**HTTPS and Google changes for production**

1. Set `APP_URL=https://your-domain` (it must be https for unsubscribe links to work in mail apps).
2. In Google Cloud > Credentials, add `https://your-domain/api/auth/google/callback` to the OAuth client's redirect URIs.
3. Set `ALLOWED_EMAILS` to the people who may sign in (otherwise anyone with a Google account could create an account on your server), `EMAIL_PROVIDER=gmail`, a real `EMAIL_FOOTER_TEXT`, fresh secrets (do **not** reuse laptop secrets), and back them up. Leave `ALLOW_INSECURE_APP_URL=false` in production.
4. Reconnect Google on the production site (tokens are not shared between installations).

---

## 11. Important safety notes

- **Use mock mode first.** `EMAIL_PROVIDER=mock` lets you test the whole flow without sending anything. Then test with a few addresses you own before real contacts.
- **Gmail limits.** Free Gmail accounts can send roughly 500 emails per day and Google Workspace roughly 2,000 (Google can change this). AETHER's own limit `EMAIL_DAILY_LIMIT` defaults to 400 per account per day and a campaign has its own daily limit. It never tries to get around Google's limits; if Gmail refuses, the campaign pauses itself.
- **Approval is required.** A campaign cannot launch until every email has been generated and approved, rejected or excluded by you. AI output is validated, but you are responsible for what is sent in your name.
- **Unsubscribe and suppression.** Every email gets an unsubscribe link and one-click unsubscribe headers. Opening the link only shows a button; clicking it adds the address to a permanent suppression list. Suppressed, unsubscribed, bounced, excluded and replied contacts are skipped, and this is checked **immediately before each send**. The application never removes suppression records.
- **"Sent" is not "delivered".** Gmail accepting a message does not guarantee it reaches the inbox (it may land in spam or bounce later). AETHER can only notice bounce notices and replies if you grant the optional read-only Gmail access.
- **Be lawful.** Spreading emails over time does not make unsolicited bulk email legal. Only email people you are allowed to contact, identify yourself truthfully (use `EMAIL_FOOTER_TEXT` for your name and address), honour opt-outs, and follow the laws that apply to you (for example CAN-SPAM in the US, GDPR/PECR in the EU/UK, CASL in Canada, the DPDP Act in India). This is not legal advice.
- **One email per address.** AETHER will not queue the same address twice in one campaign, nor in two campaigns, and it re-checks this (and suppression) when you launch and again immediately before each send. Duplicate contact rows (for example the same email in two sheets) are collapsed to one.
- **Protect your secrets.** Never share `.env`. Back up `ENCRYPTION_KEY` and `UNSUBSCRIBE_SECRET`.

---

## 12. Verification status

Run in the build environment (Linux, Node 22.23.5, PostgreSQL 16.15, Redis 7.0.15): dependency install from the lockfile; Prisma client generation; type check (clean); production build; **331 automated tests (26 files)**, also on a database created only from the migration file and on a non-superuser database role; migration SQL applied to empty databases; smoke test **43/43**; end-to-end simulation **16/16 steps** with the real web app, real workers and a stand-in Ollama; worker start and graceful shutdown; `npm audit` (0 vulnerabilities).

**NOT TESTED** (could not be tested in the build environment): real Google sign-in, Google Sheets and Gmail calls (only mocks); a real Ollama and Llama model (only a stand-in server, so `llama3.2:3b` may fail AETHER's strict checks more often than the stand-in); real email delivery; any page opened in a real browser (pages were rendered by the server and their APIs tested, but never clicked); `npx prisma migrate deploy` and `npm run db:check` (Prisma's engine could not be downloaded there); Docker and both Compose files (YAML was parsed only); Valkey instead of Redis; Arch-specific commands (package and service names were checked against Arch documentation and package listings, not executed); Railway/Vercel deployment.

Known limitations: follow-up email sequences are not created by the campaign builder; sessions cannot be revoked server-side; no `ENCRYPTION_KEY` rotation tool. See `HANDOFF.md`.

---

## 13. Project folder structure

```
aether/
├── app/                      Next.js pages and API routes
│   ├── (app)/                signed-in pages: overview, contacts, sheets, templates,
│   │                         ai-studio, campaigns (+ [id]), activity, settings
│   ├── api/                  REST routes: auth, google, sheets, contacts, templates,
│   │                         ai, campaigns, email, queue, settings, unsubscribe
│   ├── login/  unsubscribe/  public pages
│   └── layout.tsx  globals.css
├── components/               interactive UI pieces (tables, wizards, forms)
├── lib/                      all business logic
│   ├── ai/  (ollama client, personalization + validation, saved emails/approval)
│   ├── auth/  google/  (sessions, OAuth flows, Sheets client)
│   ├── database/  (Prisma client, per-user data access, campaigns, stats)
│   ├── email/  (Gmail + mock providers, MIME, send engine, replies, unsubscribe)
│   ├── queue/  scheduling/  (BullMQ queues, send-time calculation)
│   ├── sheets/  templates/  security/  validation/  env.ts  api.ts  time.ts
├── workers/                  sheets-sync-worker.ts · email-worker.ts · queue-scheduler.ts
├── prisma/                   schema.prisma · migrations/20261201000000_init/
├── scripts/                  setup-env.mjs · setup-test-db.ts · simulate.ts · smoke.sh ·
│                             start-workers.sh · (dev/sandbox helpers)
├── tests/                    26 test files (Vitest)
├── public/                   brand/ (logo files) · fonts/ (Nunito, self-hosted)
├── docker/  Dockerfile  docker-compose.yml  docker-compose.prod.yml
├── .env.example  package.json  prisma.config.ts  proxy.ts  next.config.ts
└── README.md  QUICKSTART.md  HANDOFF.md
```
