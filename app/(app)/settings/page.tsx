import type { Metadata } from "next";
import { StatusBadge } from "@/components/status-badge";
import { Check, Minus, X } from "lucide-react";
import { CheckReplies } from "@/components/check-replies";
import { SendTestEmail } from "@/components/send-test-email";
import { TimezoneForm } from "@/components/timezone-form";
import { requireUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/database/prisma";
import { getEnv, getSetupStatus, googleRedirectUri, isGoogleConfigured } from "@/lib/env";
import { SCOPES } from "@/lib/google/oauth";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

const GMAIL_MESSAGES: Record<string, string> = {
  access_denied: "Google access was not granted.", no_refresh_token: "Google did not return a refresh token. Remove AETHER from your Google account permissions and connect again.",
  missing_scope: "Gmail sending access was not granted. Tick the permission and try again.", session_mismatch: "Your session changed during connection. Try again.",
  invalid_state: "The connection attempt expired. Try again.", connect_failed: "Connecting to Google failed. Check the server log.", not_configured: "Google OAuth is not configured on this server.", rate_limited: "Too many attempts. Wait a minute.",
};

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ gmail?: string; gmailError?: string; gmailRead?: string; gmailReadError?: string }> }) {
  const user = await requireUser();
  const q = await searchParams;
  const readConns = (await prisma.googleConnection.findMany({ where: { userId: user.id, status: "ACTIVE" }, select: { email: true, scopes: true } })).filter((c) => SCOPES.gmailRead.every((s) => c.scopes.includes(s)));
  const gmailConns = (await prisma.googleConnection.findMany({ where: { userId: user.id }, select: { id: true, email: true, scopes: true, status: true, lastError: true }, orderBy: { createdAt: "asc" } })).filter((c) => SCOPES.gmailSend.every((s) => c.scopes.includes(s)));
  const env = getEnv();
  const setup = getSetupStatus();
  const zones = Intl.supportedValuesOf("timeZone");
  if (!zones.includes(user.timezone)) zones.unshift(user.timezone);

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="page-title">Settings</h1>

      <section>
        <h2 className="section-title">Account</h2>
        <dl className="card mt-2 divide-y divide-line text-[13px] overflow-hidden">
          <div className="flex justify-between gap-4 px-3 py-2"><dt className="text-muted">Name</dt><dd>{user.name ?? "Not provided"}</dd></div>
          <div className="flex justify-between gap-4 px-3 py-2"><dt className="text-muted">Email</dt><dd className="truncate">{user.email}</dd></div>
        </dl>
      </section>

      <section>
        <h2 className="section-title">Gmail sending</h2>
        <p className="mb-2 mt-0.5 text-xs text-muted">
          Send-only access. Mode: <span className="font-medium text-ink">{env.EMAIL_PROVIDER}</span>
          {env.EMAIL_PROVIDER === "mock" ? " (nothing is sent)" : ""}. Safety limit: {env.EMAIL_DAILY_LIMIT} emails per account per day.
        </p>
        {(q.gmail || q.gmailError) && (
          <p role="status" className={`mb-2 card px-3 py-2 text-[13px] ${q.gmailError ? "text-danger" : ""}`}>
            {q.gmail ? "Gmail connected." : (GMAIL_MESSAGES[q.gmailError ?? ""] ?? "Connection failed.")}
          </p>
        )}
        <ul className="card divide-y divide-line text-[13px] overflow-hidden">
          {gmailConns.map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
              <span>{c.email}</span>
              {c.status === "ACTIVE" ? <StatusBadge status="ACTIVE" label="Connected" /> : <span className="flex items-center gap-2 text-danger"><StatusBadge status={c.status} label="Needs reconnection" /><span className="text-xs">{c.lastError}</span></span>}
            </li>
          ))}
          {gmailConns.length === 0 && <li className="px-3 py-2 text-muted">No Gmail account connected for sending.</li>}
        </ul>
        {isGoogleConfigured() ? (
          <a href="/api/google/connect?purpose=gmail" className="btn mt-2">{gmailConns.length ? "Reconnect Gmail" : "Connect Gmail"}</a>
        ) : <p className="mt-2 text-xs text-danger">Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable connecting.</p>}
        <SendTestEmail />
      </section>

      <section>
        <h2 className="section-title">Reply detection</h2>
        <p className="mb-2 mt-0.5 text-xs text-muted">Optional. Needs separate read-only Gmail access; AETHER only reads sender addresses of messages in threads it started. A reply stops anything still queued for that person. Checked every 5 minutes by the scheduler.</p>
        {(q.gmailRead || q.gmailReadError) && (
          <p role="status" className={`mb-2 card px-3 py-2 text-[13px] ${q.gmailReadError ? "text-danger" : ""}`}>
            {q.gmailRead ? "Gmail read access connected." : (GMAIL_MESSAGES[q.gmailReadError ?? ""] ?? "Connection failed.")}
          </p>
        )}
        <p className="text-[13px]">{readConns.length ? `Read access granted for ${readConns.map((c) => c.email).join(", ")}.` : "Read access not granted."}</p>
        {isGoogleConfigured() && <a href="/api/google/connect?purpose=gmail_read" className="btn mt-2">{readConns.length ? "Reconnect read access" : "Allow Gmail read access"}</a>}
        {readConns.length > 0 && <CheckReplies />}
      </section>

      <section>
        <h2 className="section-title">Timezone</h2>
        <p className="mb-2 mt-0.5 text-xs text-muted">Default for new campaign schedules.</p>
        <TimezoneForm initial={user.timezone} zones={zones} />
      </section>

      <section>
        <h2 className="section-title">Configuration</h2>
        <p className="mb-2 mt-0.5 text-xs text-muted">
          Email provider: <span className="font-medium text-ink">{env.EMAIL_PROVIDER}</span>
          {env.EMAIL_PROVIDER === "mock" && " (messages are recorded, never sent)"}. Values are never shown.
        </p>
        <ul className="card divide-y divide-line text-[13px] overflow-hidden">
          {setup.map((item) => (
            <li key={item.key} className="flex items-start gap-2 px-3 py-2">
              <span className="mt-0.5 shrink-0" aria-hidden>
                {item.configured ? <Check size={14} className="text-accent" /> : item.required ? <X size={14} className="text-danger" /> : <Minus size={14} className="text-muted" />}
              </span>
              <div className="min-w-0">
                <div><code className="text-xs">{item.key}</code> <span className="text-muted">{item.label}</span></div>
                {!item.configured && <div className="text-xs text-muted">{item.hint}</div>}
              </div>
              <span className="sr-only">{item.configured ? "configured" : "missing"}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">Google OAuth redirect URI: <code>{googleRedirectUri()}</code></p>
      </section>

      <form action="/api/auth/logout" method="post" className="md:hidden">
        <button type="submit" className="btn">Sign out</button>
      </form>
    </div>
  );
}
