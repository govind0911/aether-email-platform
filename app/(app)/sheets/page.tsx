import type { Metadata } from "next";
import { StatusBadge } from "@/components/status-badge";
import { SheetWizard } from "@/components/sheet-wizard";
import { SourceActions } from "@/components/source-actions";
import { requireUser } from "@/lib/auth/current-user";
import { listSheetsConnections, listSources } from "@/lib/database/sources";
import { isGoogleConfigured } from "@/lib/env";
import { isSheetsWorkerAlive } from "@/lib/queue/sheets";
import { getRedis } from "@/lib/redis";
import type { SyncStats } from "@/lib/sheets/run-sync";

export const metadata: Metadata = { title: "Google Sheets" };
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  connected: "Google Sheets connected.",
  access_denied: "Google access was not granted.",
  no_refresh_token: "Google did not return a refresh token. Remove AETHER from your Google account permissions and connect again.",
  missing_scope: "Google Sheets access was not granted. Tick the Sheets permission and try again.",
  session_mismatch: "Your session changed during connection. Try again.",
  invalid_state: "The connection attempt expired. Try again.",
  connect_failed: "Connecting to Google failed. Check the server log.",
  not_configured: "Google OAuth is not configured on this server.",
  rate_limited: "Too many attempts. Wait a minute.",
  bad_purpose: "Unknown connection type.",
};

export default async function SheetsPage({ searchParams }: { searchParams: Promise<{ connected?: string; error?: string }> }) {
  const user = await requireUser();
  const q = await searchParams;
  const [connections, sources, alive] = await Promise.all([listSheetsConnections(user.id), listSources(user.id), isSheetsWorkerAlive(getRedis())]);
  const usable = connections.filter((c) => c.status === "ACTIVE");
  const fmt = (d: Date | null) => (d ? d.toLocaleString("en-GB", { timeZone: user.timezone, dateStyle: "medium", timeStyle: "short" }) : "Never");
  const flash = q.connected ? MESSAGES.connected : q.error ? (MESSAGES[q.error] ?? "Connection failed.") : null;

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="page-title">Google Sheets</h1>
        <p className="mt-0.5 text-xs text-muted">
          Read-only access. Contacts sync automatically; syncing never sends email.{" "}
          Background worker: {alive === null ? "Redis not configured" : alive ? "running" : "not detected (run npm run worker:sheets)"}.
        </p>
      </div>

      {flash && <p role="status" className={`card px-3 py-2 text-[13px] ${q.connected ? "" : "text-danger"}`}>{flash}</p>}

      <section>
        <h2 className="section-title">Google account</h2>
        <ul className="card mt-2 divide-y divide-line text-[13px] overflow-hidden">
          {connections.map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
              <span>{c.email}</span>
              {c.status === "ACTIVE" ? <StatusBadge status="ACTIVE" label="Connected" /> : <span className="flex items-center gap-2 text-danger"><StatusBadge status={c.status} label="Needs reconnection" /><span className="text-xs">{c.lastError}</span></span>}
            </li>
          ))}
          {connections.length === 0 && <li className="px-3 py-2 text-muted">No Google account connected for Sheets.</li>}
        </ul>
        {isGoogleConfigured() ? (
          <a href="/api/google/connect?purpose=sheets" className="btn mt-2">
            {connections.length ? "Reconnect Google Sheets" : "Connect Google Sheets"}
          </a>
        ) : (
          <p className="mt-2 text-xs text-danger">Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable connecting.</p>
        )}
      </section>

      {usable.length > 0 && <SheetWizard connections={usable.map((c) => ({ id: c.id, email: c.email }))} />}

      <section>
        <h2 className="section-title">Connected spreadsheets</h2>
        <div className="mt-2 space-y-2">
          {sources.map((s) => {
            const st = s.lastSyncStats as SyncStats | null;
            return (
              <div key={s.id} className="card px-3 py-2.5 text-[13px]">
                <div className="flex flex-wrap justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{s.spreadsheetName} <span className="font-normal text-muted">/ {s.worksheetTitle}</span></div>
                    <div className="text-xs text-muted">{s.connection.email} · {s.contactCount.toLocaleString()} contacts · every {s.syncIntervalMinutes} min{!s.isActive && " · paused"}</div>
                  </div>
                  <div className="flex flex-col items-end gap-1 text-xs text-muted">{!s.isActive ? <StatusBadge status="PAUSED" label="Paused" /> : s.syncStatus === "ERROR" ? <StatusBadge status="ERROR" label="Sync failed" /> : s.syncStatus === "SYNCING" ? <StatusBadge status="SYNCING" label="Syncing" /> : s.lastSyncedAt ? <StatusBadge status="OK" label="Synced" /> : <StatusBadge status="IDLE" label="Waiting for first sync" />}<span>{fmt(s.lastSyncedAt)}</span></div>
                </div>
                {s.lastSyncError && <p className="mt-1 text-xs text-danger">{s.lastSyncError}</p>}
                {st && !s.lastSyncError && (
                  <p className="mt-1 text-xs text-muted tabular-nums">
                    {st.created} new, {st.updated + st.restored} updated, {st.removed} removed, {st.unchanged} unchanged
                    {st.invalidEmails > 0 && `, ${st.invalidEmails} invalid emails`}
                    {st.duplicateRows.length > 0 && `, ${st.duplicateRows.length} duplicate rows ignored`}
                    {st.skippedRows.length > 0 && `, ${st.skippedRows.length} rows without email skipped`}
                    {st.unmappedHeaders.length > 0 && `. Unmapped columns: ${st.unmappedHeaders.join(", ")}`}
                  </p>
                )}
                <div className="mt-2"><SourceActions id={s.id} isActive={s.isActive} interval={s.syncIntervalMinutes} /></div>
              </div>
            );
          })}
          {sources.length === 0 && <p className="text-xs text-muted">No spreadsheets connected yet.</p>}
        </div>
      </section>
    </div>
  );
}
