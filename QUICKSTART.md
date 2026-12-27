# AETHER quick start (Arch Linux, after prerequisites)

Prerequisites installed and running (see README section 3): Node 20+, PostgreSQL 16 with a role/database `aether` and `aether_test`, Redis or Valkey on port 6379, Ollama. Mock mode is the default: **nothing is emailed**.

```bash
cd ~/projects/aether
npm install                     # also generates the Prisma client
npm run setup:env               # creates .env with generated secrets
npx prisma migrate deploy       # creates the 12 tables
ollama pull llama3.2:3b         # one-time, ~2 GB (Ollama must be running)
```

Add your Google credentials to `.env` (README section 5; redirect URI `http://localhost:3000/api/auth/google/callback`):

```bash
nano .env        # set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET
```

Run (two terminals, plus Ollama if it is not a service):

```bash
npm run dev          # terminal 1 -> http://localhost:3000
npm run workers      # terminal 2 -> background workers (sync, scheduler, sender)
ollama serve         # terminal 3 (skip if the ollama service is running)
```

Then in the browser: **Sign in with Google → Google Sheets (connect + import) → Contacts (approve) → Templates → Campaigns (add contacts, generate, approve, launch)**.

Check it works without Google/Ollama: `npm run build && npm run simulate` (ends with `SIMULATION PASSED (16 steps)`).

Stop: `Ctrl+C` in each terminal (wait ~10 s for the workers). Real sending only after setting `EMAIL_PROVIDER=gmail` (README sections 7 and 11).
