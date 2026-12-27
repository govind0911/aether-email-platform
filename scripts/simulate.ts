/**
 * End-to-end simulation (no Google account, no Gmail, no Ollama install needed).
 * Starts the REAL web app, the REAL workers and a tiny stand-in for Ollama, then drives the whole flow through the real HTTP API:
 * contacts -> template -> AI preview -> campaign -> AI generation -> approval -> launch -> scheduled sending (mock provider)
 * -> completion -> unsubscribe -> cancel. Nothing is ever sent to the internet.
 *
 * Requirements: PostgreSQL + Redis running, schema migrated, `npm run build` done. Run: npm run simulate
 * It creates and finally deletes a throwaway user (simulation@aether.test) in your development database.
 */
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import IORedis from "ioredis";
import { SESSION_COOKIE, createSessionToken } from "@/lib/auth/session";
import { prisma } from "@/lib/database/prisma";
import { createUnsubscribeToken } from "@/lib/email/unsubscribe";

const WEB_PORT = 3100;
const OLLAMA_PORT = 11435;
const APP_URL = `http://localhost:${WEB_PORT}`;
const EMAIL = "simulation@aether.test";
const MODEL = process.env.OLLAMA_MODEL ?? "llama3.2:3b";
const logDir = path.join(os.tmpdir(), "aether-simulation-logs");
let step = 0;
const results: { n: number; name: string; ok: boolean; detail: string }[] = [];
const children: ChildProcess[] = [];
let cookie = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, fn: () => Promise<boolean>, ms: number, every = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn().catch(() => false)) return; await sleep(every); }
  throw new Error(`Timed out after ${Math.round(ms / 1000)}s waiting for: ${what}`);
}
async function check<T>(name: string, fn: () => Promise<T | string | void>): Promise<T> {
  step += 1;
  process.stdout.write(`STEP ${String(step).padStart(2)}  ${name} ... `);
  try {
    const r = await fn();
    const detail = typeof r === "string" ? r : "";
    console.log(`OK${detail ? `  (${detail})` : ""}`);
    results.push({ n: step, name, ok: true, detail });
    return r as T;
  } catch (e) {
    console.log("FAILED");
    console.log(`        ${(e as Error).message}`);
    results.push({ n: step, name, ok: false, detail: (e as Error).message });
    throw e;
  }
}
const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };

async function api(method: string, p: string, body?: unknown) {
  const res = await fetch(`${APP_URL}${p}`, { method, headers: { "Content-Type": "application/json", Cookie: cookie, ...(method !== "GET" ? { Origin: APP_URL } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${(data as { error?: string }).error ?? "error"}`);
  return data as any;
}

function portFree(port: number) {
  return new Promise<boolean>((resolve) => {
    const s = net.createServer().once("error", () => resolve(false)).once("listening", () => s.close(() => resolve(true))).listen(port, "127.0.0.1");
  });
}

/** Stand-in for Ollama: same HTTP shape (/api/tags, /api/chat). It echoes the base email, which the real validator accepts. */
function startStubOllama() {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: MODEL }] }));
      if (req.url === "/api/chat") {
        const user: string = JSON.parse(raw).messages[1].content;
        const subject = /BASE SUBJECT:\n(.*)/.exec(user)?.[1] ?? "Hello";
        const body = /<base>\n([\s\S]*?)\n<\/base>/.exec(user)?.[1] ?? "Hello";
        return res.end(JSON.stringify({ message: { role: "assistant", content: JSON.stringify({ subject, body, personalizationSummary: "Stub model echoed the template.", missingInformation: [] }) } }));
      }
      res.statusCode = 404; res.end("{}");
    });
  });
  return new Promise<http.Server>((resolve) => server.listen(OLLAMA_PORT, "127.0.0.1", () => resolve(server)));
}

function run(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  fs.mkdirSync(logDir, { recursive: true });
  const out = fs.openSync(path.join(logDir, `${name}.log`), "w");
  const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", out, out], detached: false });
  children.push(child);
  return child;
}
const logTail = (name: string) => { try { return fs.readFileSync(path.join(logDir, `${name}.log`), "utf8").split("\n").slice(-15).join("\n"); } catch { return "(no log)"; } };

async function cleanup(ollama?: http.Server, redis?: IORedis) {
  for (const c of children) c.kill("SIGTERM");
  const end = Date.now() + 20_000; // workers finish their current job and close cleanly; this takes a few seconds
  while (Date.now() < end && children.some((c) => c.exitCode === null)) await sleep(500);
  for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
  ollama?.close();
  await prisma.user.deleteMany({ where: { email: EMAIL } }).catch(() => undefined);
  await redis?.quit().catch(() => undefined);
  await prisma.$disconnect();
}

async function main() {
  console.log("AETHER simulation: real web app + real workers + stub Ollama + mock email provider\n");
  const env = { APP_URL, PORT: String(WEB_PORT), OLLAMA_BASE_URL: `http://127.0.0.1:${OLLAMA_PORT}`, OLLAMA_MODEL: MODEL, EMAIL_PROVIDER: "mock", NODE_ENV: "production" } as NodeJS.ProcessEnv;
  let ollama: http.Server | undefined;
  let redis: IORedis | undefined;
  let failed = false;

  try {
    await check("Preflight: database, Redis, build output, free ports", async () => {
      await prisma.$queryRaw`SELECT 1`.catch((e) => { throw new Error(`Cannot reach PostgreSQL (${(e as Error).message.split("\n").pop()}). Start it and check DATABASE_URL.`); });
      const t = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='Lead'`;
      assert(t[0]?.n === 1, "The database has no AETHER tables. Run: npx prisma migrate deploy");
      assert(process.env.REDIS_URL, "REDIS_URL is not set in .env");
      redis = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1, lazyConnect: true });
      await redis.connect().catch(() => { throw new Error("Cannot reach Redis/Valkey. Start it and check REDIS_URL."); });
      assert(fs.existsSync(path.resolve(__dirname, "../.next/BUILD_ID")), "No production build found. Run: npm run build");
      assert(await portFree(WEB_PORT), `Port ${WEB_PORT} is already in use`);
      assert(await portFree(OLLAMA_PORT), `Port ${OLLAMA_PORT} is already in use`);
      await prisma.user.deleteMany({ where: { email: EMAIL } });
      await redis.del("aether:worker:email:heartbeat", "aether:worker:scheduler:heartbeat", "aether:worker:sheets:heartbeat");
    });

    await check("Start stand-in Ollama server (so the real AI code path runs over HTTP)", async () => { ollama = await startStubOllama(); return `port ${OLLAMA_PORT}`; });

    await check("Start the web app (next start) and the 3 background workers", async () => {
      run("web", "npx", ["next", "start", "-p", String(WEB_PORT)], env);
      run("workers", "bash", ["scripts/start-workers.sh"], env);
      await until("web app answering on /login", async () => (await fetch(`${APP_URL}/login`)).status === 200, 60_000);
      await until("all three worker heartbeats in Redis", async () => (await redis!.mget("aether:worker:email:heartbeat", "aether:worker:scheduler:heartbeat", "aether:worker:sheets:heartbeat")).every(Boolean), 60_000);
      return "web + sheets worker + email worker + scheduler are alive";
    });

    const user = await check("Sign in (simulated session: real Google login cannot be simulated)", async () => {
      const u = await prisma.user.create({ data: { googleSub: "simulation-sub", email: EMAIL, name: "Simulation", timezone: "UTC" } });
      cookie = `${SESSION_COOKIE}=${await createSessionToken(u.id)}`;
      const page = await fetch(`${APP_URL}/`, { headers: { Cookie: cookie }, redirect: "manual" });
      assert(page.status === 200, `Overview page returned ${page.status}`);
      return "Overview page loads for the signed-in user";
    }).then(() => prisma.user.findUniqueOrThrow({ where: { email: EMAIL } }));

    await check("Reject requests without a session", async () => {
      const r = await fetch(`${APP_URL}/api/contacts`);
      assert(r.status === 401, `expected 401, got ${r.status}`);
      const redir = await fetch(`${APP_URL}/contacts`, { redirect: "manual" });
      assert(redir.status === 307, `expected redirect to login, got ${redir.status}`);
      return "API 401, pages redirect to /login";
    });

    const ids: string[] = [];
    await check("Create 3 contacts, then approve them in bulk", async () => {
      for (const [name, email] of [["Ana Lopez", "ana@acme.example"], ["Ben Ray", "ben@acme.example"], ["Chi Wei", "chi@acme.example"]]) {
        const c = await api("POST", "/api/contacts", { email, name, company: "Acme", contentType: "fashion", website: "https://acme.example" });
        assert(c.status === "PENDING" && c.category === "Fashion", "contact should start Pending with category Fashion");
        ids.push(c.id);
      }
      const r = await api("POST", "/api/contacts/bulk", { ids, action: "approve" });
      assert(r.updated === 3, `expected 3 approved, got ${r.updated}`);
      return "3 contacts: Pending -> Approved, category derived from content type";
    });

    const tpl = await check("Create a template and preview it with a real contact", async () => {
      const t = await api("POST", "/api/templates", { name: "Fashion intro", category: "Fashion", tone: "friendly", subject: "Partnership with {{company|your brand}}", body: "Hi {{firstName|there}}, we help {{category}} creators grow their audience. Book a call at https://cal.example/book or just reply.\nThanks,\nSam" });
      const pv = await api("POST", "/api/templates/preview", { subject: t.template.subject, body: t.template.body, leadId: ids[0] });
      assert(pv.subject === "Partnership with Acme" && pv.body.startsWith("Hi Ana,"), `unexpected preview: ${pv.subject} / ${pv.body.slice(0, 20)}`);
      return `preview: "${pv.subject}"`;
    }).then(() => prisma.template.findFirstOrThrow({ where: { userId: user.id } }));

    await check("AI Studio: Ollama status and one validated preview", async () => {
      const st = await api("GET", "/api/ai/status");
      assert(st.reachable && st.modelInstalled, "AI status should report reachable + model installed");
      const r = await api("POST", "/api/ai/preview", { templateId: tpl.id, leadId: ids[0] });
      assert(r.ok === true && r.email.subject, `AI preview was rejected: ${JSON.stringify(r.errors)}`);
      return `model ${st.model}, attempts: ${r.attempts}`;
    });

    const campaign = { id: "" };
    await check("Create a campaign (all days, 20-second interval, daily cap 50)", async () => {
      const c = await api("POST", "/api/campaigns", { name: "Simulation", categories: ["Fashion"], schedule: { timezone: "UTC", sendDays: [1, 2, 3, 4, 5, 6, 7], windowStartMinute: 0, windowEndMinute: 1440, intervalSeconds: 20, maxPerDay: 50, maxAttempts: 3 } });
      assert(c.status === "DRAFT" && c.categoryTemplates.Fashion?.[0] === tpl.id, "campaign should be a draft with the Fashion template assigned");
      campaign.id = c.id;
      return `draft ${c.id.slice(0, 8)}`;
    });

    await check("Add eligible contacts, generate AI emails, approve all", async () => {
      const add = await api("POST", `/api/campaigns/${campaign.id}/recipients`, {});
      assert(add.added === 3, `expected 3 recipients, got ${add.added}`);
      let guard = 0, left = 3;
      while (left > 0 && guard++ < 10) left = (await api("POST", `/api/campaigns/${campaign.id}/generate`, { limit: 3 })).remaining;
      assert(left === 0, "generation did not finish");
      const ap = await api("POST", `/api/campaigns/${campaign.id}/approve-all`, {});
      assert(ap.approved === 3 && ap.skipped.length === 0, `approved ${ap.approved}, skipped ${ap.skipped.length}`);
      const rows = await prisma.campaignRecipient.findMany({ where: { campaignId: campaign.id } });
      assert(rows.every((r) => r.status === "APPROVED" && r.generatedSubject && r.generatedBody), "all recipients should be Approved with stored text");
      return "3 emails generated once, stored, approved";
    });

    await check("Launch: exactly one scheduled job per approved email", async () => {
      const l = await api("POST", `/api/campaigns/${campaign.id}/launch`, {});
      assert(l.queued === 3, `queued ${l.queued}`);
      const again = await fetch(`${APP_URL}/api/campaigns/${campaign.id}/launch`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, Origin: APP_URL }, body: "{}" });
      assert(again.status === 409, `second launch should be refused (409), got ${again.status}`);
      const jobs = await prisma.emailJob.findMany({ where: { campaignId: campaign.id }, orderBy: { scheduledAt: "asc" } });
      assert(jobs.length === 3, `expected 3 jobs, got ${jobs.length}`);
      const gaps = jobs.slice(1).map((j, i) => (j.scheduledAt.getTime() - jobs[i]!.scheduledAt.getTime()) / 1000);
      assert(gaps.every((g) => g === 20), `jobs should be 20s apart, got ${gaps}`);
      return `3 jobs, ${gaps.join("s, ")}s apart; second launch refused`;
    });

    await check("Workers send all 3 emails on schedule (mock provider) and the campaign completes", async () => {
      let last = -1;
      await until("3 sent + campaign COMPLETED", async () => {
        const sent = await prisma.emailJob.count({ where: { campaignId: campaign.id, status: "SENT" } });
        if (sent !== last) { process.stdout.write(`[${sent}/3 sent] `); last = sent; }
        return sent === 3 && (await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status === "COMPLETED";
      }, 180_000, 2000);
      const jobs = await prisma.emailJob.findMany({ where: { campaignId: campaign.id } });
      assert(jobs.every((j) => j.attempts === 1 && j.gmailMessageId?.startsWith("mock-") && j.rfcMessageId && j.sentAt), "each job: 1 attempt, mock message id, Message-ID, sentAt");
      assert((await prisma.emailEvent.count({ where: { campaignId: campaign.id, type: "SENT" } })) === 3, "3 SENT events");
      assert((await prisma.lead.count({ where: { userId: user.id, status: "CONTACTED" } })) === 3, "3 contacts should be Contacted");
      return "each email sent exactly once (mock: nothing left this computer)";
    });

    await check("Unsubscribe link: contact is suppressed permanently", async () => {
      const token = createUnsubscribeToken(user.id, "ben@acme.example");
      const get = await fetch(`${APP_URL}/unsubscribe/${token}`);
      assert(get.status === 200 && (await prisma.suppression.count({ where: { userId: user.id } })) === 0, "opening the page must NOT unsubscribe");
      const r = await fetch(`${APP_URL}/api/unsubscribe/${token}`, { method: "POST" });
      assert(r.status === 200, `one-click POST returned ${r.status}`);
      assert((await prisma.suppression.count({ where: { userId: user.id, email: "ben@acme.example", reason: "UNSUBSCRIBED" } })) === 1, "suppression record missing");
      assert((await prisma.lead.findFirstOrThrow({ where: { email: "ben@acme.example" } })).status === "UNSUBSCRIBED", "lead should be Unsubscribed");
      const bad = await fetch(`${APP_URL}/api/unsubscribe/not-a-token`, { method: "POST" });
      assert(bad.status === 400, "forged token must be rejected");
      return "GET only shows a button; POST suppresses; forged token rejected";
    });

    await check("Second campaign: scheduled for the future, then cancelled (nothing sent)", async () => {
      const c2 = await api("POST", "/api/contacts", { email: "dee@acme.example", name: "Dee Fox", contentType: "fashion" });
      await api("POST", "/api/contacts/bulk", { ids: [c2.id], action: "approve" });
      const startAt = new Date(Date.now() + 3600_000).toISOString();
      const camp = await api("POST", "/api/campaigns", { name: "Simulation 2", categories: ["Fashion"], schedule: { timezone: "UTC", sendDays: [1, 2, 3, 4, 5, 6, 7], windowStartMinute: 0, windowEndMinute: 1440, startAt } });
      assert((await api("POST", `/api/campaigns/${camp.id}/recipients`, {})).added === 1, "only the new approved contact should be eligible");
      await api("POST", `/api/campaigns/${camp.id}/generate`, { limit: 3 });
      await api("POST", `/api/campaigns/${camp.id}/approve-all`, {});
      await api("POST", `/api/campaigns/${camp.id}/launch`, {});
      assert((await prisma.campaign.findUniqueOrThrow({ where: { id: camp.id } })).status === "SCHEDULED", "future start should be SCHEDULED");
      await api("POST", `/api/campaigns/${camp.id}/cancel`, {});
      assert((await prisma.emailJob.count({ where: { campaignId: camp.id, status: "CANCELLED" } })) === 1, "job should be cancelled");
      assert((await prisma.emailJob.count({ where: { campaignId: camp.id, status: "SENT" } })) === 0, "nothing may be sent");
      return "scheduled -> cancelled, 0 sent";
    });

    await check("Every page renders with real data (no server errors)", async () => {
      const campaignRow = await prisma.campaign.findFirstOrThrow({ where: { userId: user.id, name: "Simulation" } });
      const pages: [string, string][] = [["/", "Emails sent"], ["/contacts", "ana@acme.example"], ["/templates", "Fashion intro"], ["/ai-studio", "Ollama"], ["/campaigns", "Simulation"], [`/campaigns/${campaignRow.id}`, "Completed"], ["/activity", "Sent"], ["/sheets", "Google Sheets"], ["/settings", "Gmail sending"]];
      for (const [p, marker] of pages) {
        const res = await fetch(`${APP_URL}${p}`, { headers: { Cookie: cookie }, redirect: "manual" });
        const html = await res.text();
        assert(res.status === 200, `${p} returned ${res.status}`);
        assert(!html.includes("Application error") && !html.includes("This page couldn"), `${p} shows an error page`);
        assert(html.includes(marker), `${p} does not contain "${marker}"`);
      }
      return `${pages.length} pages OK`;
    });

    await check("Overview numbers come from the database", async () => {
      const page = await (await fetch(`${APP_URL}/`, { headers: { Cookie: cookie } })).text();
      assert(page.includes("Emails sent"), "Overview should render the stats");
      const q = await api("GET", "/api/queue/status");
      assert(q.workers.email && q.workers.scheduler && q.workers.sheets, "queue status should show all workers alive");
      return `my jobs: ${JSON.stringify(q.myJobs)}`;
    });
  } catch {
    failed = true;
    console.log("\n--- last lines of the web log ---\n" + logTail("web"));
    console.log("\n--- last lines of the workers log ---\n" + logTail("workers"));
  } finally {
    await cleanup(ollama, redis);
  }

  console.log("\n" + "=".repeat(60));
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  step ${r.n}: ${r.name}`);
  console.log(`\n${failed ? "SIMULATION FAILED" : `SIMULATION PASSED (${results.length} steps)`}. Logs: ${logDir}`);
  process.exit(failed ? 1 : 0);
}

main();
