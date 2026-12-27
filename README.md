# AETHER

**AI-assisted personalized email outreach powered by Google Sheets, Gmail, and a local Ollama model.**

AETHER imports contacts from Google Sheets, groups them by category, generates personalized drafts with a local AI model, lets you review and approve every message, and sends approved campaigns through your connected Gmail account.

> **Real Gmail testing:** The project owner has tested AETHER with a real Gmail account and confirmed that sending worked. Successful sending does not guarantee inbox placement; messages may still land in Spam or bounce.


![AETHER dashboard](docs/screenshots/dashboard.png)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Architecture and workflow](#architecture-and-workflow)
- [Requirements](#requirements)
- [Windows installation](#windows-installation)
- [Arch Linux installation](#arch-linux-installation)
- [Environment variables](#environment-variables)
- [Google OAuth setup](#google-oauth-setup)
- [Run AETHER](#run-aether)
- [First campaign](#first-campaign)
- [Limits and deliverability](#limits-and-deliverability)
- [Security and compliance](#security-and-compliance)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Production deployment](#production-deployment)
- [Project structure](#project-structure)

---

## Features

- Google Sheets import and automatic re-sync every five minutes. Syncing never sends email.
- Contact search, filtering, editing, approval, exclusion, duplicate handling, and suppression.
- Category-based templates with variables such as `{{name}}`, `{{company}}`, and `{{industry}}`.
- Local AI email personalization through Ollama and Llama.
- Output validation to reject unsupported links, email addresses, numbers, and fabricated familiarity.
- Review, edit, approve, reject, or regenerate every generated email before campaign launch.
- Campaign scheduling by day, time window, timezone, interval, and daily limit.
- Gmail sending through the user's own connected account.
- Optional read-only Gmail access for reply and bounce detection.
- Unsubscribe links, one-click unsubscribe headers, and permanent suppression checks.
- Separate background workers for Sheets sync, scheduling, and email sending.
- Mock mode for testing without sending real messages.

## Screenshots

The screenshots below show the main areas of the AETHER application. Add the corresponding image files to `docs/screenshots/` using these exact filenames. If a screen is not part of your current build, remove that entry rather than showing a placeholder.

### Dashboard

![AETHER dashboard](docs/screenshots/dashboard.png)

### Google Sheets integration

![Google Sheets integration](docs/screenshots/sheets-integration.png)

### Contacts management

![Contacts management](docs/screenshots/contacts.png)

### Templates

![Email templates](docs/screenshots/templates.png)

### AI Studio and email generation

![AI email generation](docs/screenshots/ai-generation.png)

### Email review and editor

![Email review and editor](docs/screenshots/email-editor.png)

### Campaign management

![Campaign management](docs/screenshots/campaigns.png)

### Activity and analytics

![Activity and analytics](docs/screenshots/activity.png)

### Settings and Gmail connection

![Settings and Gmail connection](docs/screenshots/settings.png)

---

## Architecture and workflow

```mermaid
flowchart TD
    A[Google Sheet] --> B[Sheets sync worker]
    B --> C[(PostgreSQL)]
    D[Browser] --> E[Next.js web app]
    E --> C
    E --> F[Ollama / Llama]
    F --> E
    E --> G[Review and approve]
    G --> C
    H[Queue scheduler] --> I[(Redis)]
    C --> H
    I --> J[Email worker]
    J --> K[Gmail API]
    K --> L[Recipients]
```

1. Connect Google and import a spreadsheet.
2. The Sheets worker syncs contact changes into PostgreSQL.
3. Review and approve contacts, then create category-specific templates.
4. Ollama generates email drafts. AETHER validates and saves each draft.
5. Review, edit, and approve messages before launching.
6. The scheduler places due jobs in Redis.
7. The email worker sends messages through Gmail.
8. Suppression and duplicate rules are checked before sending.

**The web app and workers are separate processes.** Campaign sending and background sync require the workers to remain running.

## Requirements

| Component | Requirement | Purpose |
|---|---|---|
| Node.js | 20+; Node 22 LTS recommended | App and workers |
| npm | Bundled with Node | Dependencies |
| PostgreSQL | 16 recommended | Persistent data |
| Redis | Redis 7 recommended | Queue and rate limits |
| Ollama | Recent version | Local AI generation |
| Google account | Required | Sign-in, Sheets, Gmail |
| Git | Optional | Clone the repository |

The `llama3.2:3b` model download is approximately 2 GB. Allow several GB of free memory for local inference.

---

## Windows installation

These instructions target Windows 10/11 and PowerShell. The project owner has run AETHER and tested real Gmail sending, but this clean-machine Windows setup sequence has **not** been independently verified end-to-end. PostgreSQL, Redis, and networking setup can vary by machine.

### 1. Install Node.js and Git

Install Node.js 22 LTS from https://nodejs.org/.

Or use Windows Package Manager:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Close and reopen PowerShell, then verify:

```powershell
node -v
npm -v
git --version
```

### 2. Install PostgreSQL

Install PostgreSQL 16 using the official Windows installer:

https://www.postgresql.org/download/windows/

Remember the password you set for the `postgres` administrator. Ensure the PostgreSQL Windows service is running.

Open **SQL Shell (psql)**, connect as `postgres`, and create the application role and databases:

```sql
CREATE ROLE aether WITH LOGIN PASSWORD 'choose-a-local-password' CREATEDB;
CREATE DATABASE aether OWNER aether;
CREATE DATABASE aether_test OWNER aether;
```

Use that same password in the `.env` database URLs below.

### 3. Install Redis

AETHER requires Redis for BullMQ queues and rate limiting. On Windows, use one of these approaches:

- Run Redis inside WSL2.
- Run Redis through Docker Desktop, if Docker Desktop is installed and working.
- Use a Redis-compatible Windows service that supports the commands BullMQ needs.

The default connection is `redis://localhost:6379`. Ensure the Windows app can reach that address. If `redis-cli` is available, verify it:

```powershell
redis-cli ping
```

Expected output:

```text
PONG
```

### 4. Install Ollama and download the model

Install Ollama for Windows:

https://ollama.com/download

Then run:

```powershell
ollama pull llama3.2:3b
ollama list
```

Ollama normally runs as a background application after installation. Start it from the Windows Start menu if it is not running.

### 5. Get the project

Clone the repository:

```powershell
git clone https://github.com/govind0911/aether-email-platform.git
cd aether-email-platform
```

Alternatively, download the ZIP from GitHub, extract it, and open PowerShell in the extracted folder.

### 6. Install dependencies

From the project root:

```powershell
npm install
npm run db:generate
```

### 7. Create `.env`

Copy the example configuration:

```powershell
Copy-Item .env.example .env
notepad .env
```

Set the required values. Example:

```dotenv
APP_URL=http://localhost:3000
DATABASE_URL=postgresql://aether:YOUR_DB_PASSWORD@localhost:5432/aether
TEST_DATABASE_URL=postgresql://aether:YOUR_DB_PASSWORD@localhost:5432/aether_test
SHADOW_DATABASE_URL=

SESSION_SECRET=REPLACE_WITH_RANDOM_SECRET
ENCRYPTION_KEY=REPLACE_WITH_32_RANDOM_BYTES_BASE64
UNSUBSCRIBE_SECRET=REPLACE_WITH_RANDOM_SECRET

ALLOWED_EMAILS=your-google-email@gmail.com
ALLOW_INSECURE_APP_URL=false

GOOGLE_CLIENT_ID=YOUR_GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET=YOUR_GOOGLE_CLIENT_SECRET

REDIS_URL=redis://localhost:6379
EMAIL_PROVIDER=mock
EMAIL_DAILY_LIMIT=400
EMAIL_FOOTER_TEXT=Your business name and postal address

OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=llama3.2:3b
OLLAMA_TIMEOUT_MS=180000
```

These are placeholders, not working credentials. Generate fresh cryptographically secure secrets. `ENCRYPTION_KEY` must be exactly 32 random bytes encoded as Base64. The project's `npm run setup:env` helper may be used if it works in your Windows environment; verify the generated values and required format.

**Never commit or share `.env`.** It contains database credentials, OAuth secrets, session secrets, and encryption keys.

### 8. Apply database migrations

```powershell
npx prisma migrate deploy
```

If the Prisma client is missing:

```powershell
npm run db:generate
```

To prepare the test database, if needed:

```powershell
npm run test:setup
```

### 9. Configure Google OAuth

Follow [Google OAuth setup](#google-oauth-setup). The authorized redirect URI must be exactly:

```text
http://localhost:3000/api/auth/google/callback
```

It must match `APP_URL` and the port used by the app.

### 10. Start AETHER

Open two PowerShell windows in the project folder.

**Terminal 1 — web app:**

```powershell
npm run dev
```

**Terminal 2 — background workers:**

```powershell
npm run workers
```

Ollama should be running in the background. Open:

http://localhost:3000

The Campaigns page should show that sending workers are running after startup. AI Studio should show whether Ollama and the selected model are ready.

---

## Arch Linux installation

The following describes the project's recorded Linux setup.

### 1. Install packages

```bash
sudo pacman -Syu
sudo pacman -S --needed nodejs-lts-jod npm postgresql valkey ollama git unzip
```

### 2. Initialize PostgreSQL

For a new PostgreSQL installation:

```bash
sudo -iu postgres initdb --locale=C.UTF-8 --encoding=UTF8 -D /var/lib/postgres/data
sudo systemctl enable --now postgresql.service
pg_isready
```

Create the role and databases:

```bash
sudo -u postgres psql -c "CREATE ROLE aether WITH LOGIN PASSWORD 'aether' CREATEDB;"
sudo -u postgres createdb -O aether aether
sudo -u postgres createdb -O aether aether_test
```

### 3. Start Valkey

Arch provides Valkey as a Redis-compatible service:

```bash
sudo systemctl enable --now valkey.service
valkey-cli ping
```

Expected response: `PONG`.

### 4. Install dependencies and prepare the database

From the project root:

```bash
npm install
npm run setup:env
npx prisma migrate deploy
```

Configure Google credentials in `.env` as described below.

### 5. Download and start Ollama

```bash
ollama pull llama3.2:3b
ollama serve
```

---

## Environment variables

| Variable | Purpose |
|---|---|
| `APP_URL` | Base URL for OAuth callbacks and unsubscribe links |
| `DATABASE_URL` | PostgreSQL application database |
| `TEST_DATABASE_URL` | Separate test database; test setup may clear its data |
| `SESSION_SECRET` | Signs login sessions |
| `ENCRYPTION_KEY` | Encrypts stored Google tokens; preserve it securely |
| `UNSUBSCRIBE_SECRET` | Signs unsubscribe links; do not change after sending |
| `ALLOWED_EMAILS` | Comma-separated Google email allowlist |
| `ALLOW_INSECURE_APP_URL` | Development-only override for local real-send testing |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `REDIS_URL` | Redis connection string |
| `EMAIL_PROVIDER` | `mock` or `gmail` |
| `EMAIL_DAILY_LIMIT` | Application-level daily account cap; default `400` |
| `EMAIL_FOOTER_TEXT` | Sender identity and postal address in the email footer |
| `OLLAMA_BASE_URL` | Ollama server URL |
| `OLLAMA_MODEL` | AI model name |
| `OLLAMA_TIMEOUT_MS` | AI generation timeout |

### Important configuration notes

- `EMAIL_PROVIDER=mock` records simulated sends. It never sends real email.
- `EMAIL_PROVIDER=gmail` enables real Gmail sending after Gmail is connected.
- Real sending is blocked when `APP_URL` is not public HTTPS unless the development-only override is enabled.
- `ALLOW_INSECURE_APP_URL=true` is only for controlled tests to addresses you own. Localhost unsubscribe links will not work for external recipients.
- Restart the web app and workers after changing `.env`.

---

## Google OAuth setup

AETHER uses your own Google OAuth application.

1. Open https://console.cloud.google.com/ and create a project named `AETHER`.
2. Enable **Google Sheets API** and **Gmail API** under APIs & Services → Library.
3. Configure the OAuth consent screen / Google Auth Platform.
4. Choose **External** for a personal Gmail account.
5. Add your Google account as a test user while the app is in Testing mode.
6. Configure the scopes needed by the features you use:
   - `openid`
   - `https://www.googleapis.com/auth/userinfo.email`
   - `https://www.googleapis.com/auth/userinfo.profile`
   - `https://www.googleapis.com/auth/spreadsheets.readonly`
   - `https://www.googleapis.com/auth/gmail.send`
   - `https://www.googleapis.com/auth/gmail.readonly` (optional; for reply and bounce detection)
7. Create an OAuth Client ID with application type **Web application**.
8. Add this exact authorized redirect URI:

```text
http://localhost:3000/api/auth/google/callback
```

9. Copy the Client ID and Client secret into `.env`.
10. Restart the web app.

### OAuth testing mode

- Google may show an unverified-app warning for your own OAuth application. Only proceed if you recognize and configured the app.
- While an external OAuth app is in Testing mode, only listed test users can sign in.
- Refresh tokens for external apps in Testing mode can expire after approximately seven days. Reconnect Google if access expires. Check Google's current OAuth documentation because policies can change.
- Public distribution may require Google verification and additional review for sensitive or restricted scopes.

---

## Run AETHER

Keep the web app and background workers running as separate processes.

| Process | Command | Purpose |
|---|---|---|
| Web app | `npm run dev` | Website and API |
| Background workers | `npm run workers` | Sheets sync, scheduler, email sender |
| Ollama | `ollama serve` if not already running | Local AI model |

Open http://localhost:3000.

For a production build on a supported environment:

```bash
npm run build
npm start
```

The production web process does not replace the workers. Workers must also remain running.

Stop the web app and workers with `Ctrl+C` in their respective terminals. Allow workers to shut down cleanly.

## First campaign

1. Sign in with the Google account configured as an OAuth test user.
2. Open the Google Sheets page, connect Sheets, paste the spreadsheet URL, select a worksheet, detect columns, verify the mapping, and import contacts.
3. Imported contacts start as Pending. Review and approve only contacts you are permitted to contact.
4. Create templates whose categories match the contacts' categories. Preview template variables.
5. Open AI Studio and confirm Ollama and the model are ready.
6. Create a campaign and select categories, templates, days, time window, timezone, interval, and daily limit.
7. Add eligible contacts and generate email drafts.
8. Read every generated email. Edit, approve, reject, or regenerate it.
9. Approve the messages you want to send, then launch and confirm the campaign.
10. Monitor the campaign and Activity pages. Pause, resume, or cancel as required.

### Mock mode vs Gmail mode

| | `EMAIL_PROVIDER=mock` | `EMAIL_PROVIDER=gmail` |
|---|---|---|
| Real email sent | No | Yes |
| Gmail connection required | No for simulated sending | Yes |
| Intended use | Workflow testing | Real sending |

Before a real campaign, connect Gmail in Settings and use **Send test email to myself**. Start with a small test to addresses you control.

---

## Limits and deliverability

### AETHER's own limits

- `EMAIL_DAILY_LIMIT` defaults to **400 emails per account per day**.
- Each campaign also has its own maximum-per-day setting.
- Campaign days, time windows, timezone, and minimum interval control when jobs can be sent.
- AETHER does not attempt to bypass Google's limits.
- If Gmail reports that a sending limit has been reached, the campaign pauses automatically. Wait for the limit window to reset, then resume it.
- AETHER's own daily limit generally defers remaining jobs to a later sending window.

### Gmail limits

Commonly cited approximate limits are:

- Personal Gmail: around **500 messages per day**.
- Google Workspace: around **2,000 messages per day**, depending on account type and sending method.

These are not guaranteed allowances. Google can apply lower limits, temporary restrictions, and anti-abuse controls. Check the current [Gmail sending limits](https://support.google.com/mail/answer/22839) and [Google Workspace sending limits](https://support.google.com/a/answer/166852).

Do not assume that setting AETHER to 400 guarantees that Gmail will accept 400 messages.

### Deliverability

A successful Gmail API send means Gmail accepted the message for sending. It does **not** guarantee inbox placement. A message may land in Spam, bounce, or be filtered.

For legitimate deliverability:

- Send relevant messages only to people you are allowed to contact.
- Use accurate sender identity and a working reply-to address.
- Configure SPF, DKIM, and DMARC for your sending domain when using a domain.
- Avoid deceptive subjects, fabricated claims, purchased lists, and sudden volume spikes.
- Make opting out easy and honor opt-outs.
- Monitor bounces, complaints, and replies.
- A successful test to your own inbox does not prove all recipients will see messages in their inbox.

---

## Security and compliance

- Generated emails require human review and approval before launch.
- AI validation reduces fabricated content, but you remain responsible for every message sent under your name.
- Unsubscribed, bounced, replied, excluded, and suppressed contacts are skipped. Suppression is checked immediately before sending.
- Duplicate addresses are not queued repeatedly across campaigns.
- Emails include an unsubscribe link and one-click unsubscribe headers.
- If a send fails ambiguously after Gmail may have accepted it, AETHER does not automatically retry it because that could create duplicate messages. Check Gmail's Sent folder using the Message-ID.
- Never commit `.env`, OAuth secrets, database passwords, or generated keys.
- Sending limits do not make unsolicited bulk email lawful. Follow applicable laws, identify yourself accurately, and honor opt-outs. This README is not legal advice.

---

## Testing

Run commands from the project root.

| Check | Command | Recorded result |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | No errors |
| Prepare test DB | `npm run test:setup` | Test DB prepared |
| Automated tests | `npm test` | 331 tests passed across 26 files |
| Production build | `npm run build` | Build completed |
| Smoke test | `npm run smoke` | 43 passed, 0 failed |
| End-to-end simulation | `npm run simulate` | 16 steps passed |
| Dependency audit | `npm audit` | 0 vulnerabilities at the time of the recorded run |

Automated tests and simulations do not prove real-world email deliverability.

### Verification notes

- **Real Gmail sending:** Tested successfully by the project owner.
- **Inbox placement:** Not guaranteed; Spam placement can occur.
- **Windows clean installation:** The Windows-specific sequence in this README has not been independently verified on a fresh Windows machine.
- **Docker and hosted deployment:** Require verification in the target environment.

---

## Troubleshooting

### `redirect_uri_mismatch`

Ensure `.env` and Google Cloud use the same port and exact callback:

```text
APP_URL=http://localhost:3000
http://localhost:3000/api/auth/google/callback
```

Do not mix port `300` and `3000`, or `localhost` and `127.0.0.1`.

### PostgreSQL connection refused

- Confirm the PostgreSQL service is running.
- Check port `5432`.
- Verify database name, username, and password in `DATABASE_URL`.
- Confirm `aether` and `aether_test` databases exist.

### Redis connection refused

- Confirm Redis is running on port `6379`.
- Check `REDIS_URL`.
- Run `redis-cli ping`; expected output is `PONG`.

### Workers are not detected

- Start `npm run workers` in a separate terminal.
- Verify `REDIS_URL`.
- Check the worker terminal for missing environment variables or database errors.

### Ollama is unavailable

Start Ollama, then check:

```powershell
ollama list
```

If the model is missing:

```powershell
ollama pull llama3.2:3b
```

Check `OLLAMA_BASE_URL` and `OLLAMA_MODEL`.

### Gmail permission expired or missing

Open Settings and reconnect Gmail. Grant the sending permission. Grant optional read-only Gmail access if reply and bounce detection are needed.

### Gmail limit reached

Wait for Google's limit window to reset, then resume the campaign. Do not try to bypass the limit.

### Real sending blocked because APP_URL is not HTTPS

This is expected for local development. For a controlled test to your own addresses only, set:

```dotenv
ALLOW_INSECURE_APP_URL=true
```

Restart the app and workers. Do not use this setting in production. Localhost unsubscribe links cannot be reached by external recipients.

### Ambiguous send failure

Check Gmail's Sent folder using the Message-ID in the error. Do not immediately retry; Gmail may already have accepted the message.

### Prisma client missing

```powershell
npm run db:generate
```

### Port 3000 already in use

Stop the other process or use another port. If you change the port, update `APP_URL` and the Google OAuth redirect URI to match.

---

## Production deployment

AETHER cannot send while your laptop is switched off. Continuous sending requires an always-on host for the web app, workers, PostgreSQL, and Redis.

Production requirements:

- Public HTTPS URL.
- Persistent PostgreSQL storage and backups.
- Redis service with appropriate persistence/recovery.
- Always-on background workers.
- Ollama reachable by both the web app and workers, or another supported AI endpoint.
- Production Google OAuth redirect URI.
- Restricted `ALLOWED_EMAILS`.
- Fresh production secrets; do not reuse local secrets.
- `ALLOW_INSECURE_APP_URL=false`.
- Accurate sender identity and postal address in `EMAIL_FOOTER_TEXT`.

The repository contains Docker-related deployment files, but deployment must be tested in the target environment. A web-only host does not automatically keep background workers running.

---

## Project structure

```text
aether/
├── app/                  Next.js pages and API routes
│   ├── (app)/            Overview, contacts, Sheets, templates, AI Studio,
│   │                     campaigns, activity, settings
│   ├── api/              Auth, Google, Sheets, contacts, templates, AI,
│   │                     campaigns, email, queue, settings, unsubscribe
│   ├── login/
│   └── unsubscribe/
├── components/           UI components
├── lib/                  Application logic
│   ├── ai/               Ollama, personalization, validation
│   ├── auth/             Sessions and Google OAuth
│   ├── database/         Prisma and data access
│   ├── email/            Gmail and mock providers
│   ├── queue/
│   ├── scheduling/
│   ├── sheets/
│   ├── templates/
│   └── security/
├── workers/
│   ├── sheets-sync-worker.ts
│   ├── queue-scheduler.ts
│   └── email-worker.ts
├── prisma/               Schema and migrations
├── scripts/              Setup, test, simulation, worker scripts
├── tests/                Automated tests
├── public/               Static assets
├── docker/               Docker-related files
├── .env.example
├── package.json
├── README.md
├── QUICKSTART.md
└── HANDOFF.md
```

## License

Add the license chosen for this project before distributing it or accepting external contributions.
