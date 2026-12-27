"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

const btn = "btn btn-sm";

export function SourceActions({ id, isActive, interval }: { id: string; isActive: boolean; interval: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function call(url: string, method: string, body?: unknown, ok?: (d: any) => string) {
    setBusy(true); setMessage(null);
    try {
      const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      if (ok) setMessage(ok(data));
      router.refresh();
    } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); setConfirming(false); }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button className={btn} disabled={busy} onClick={() => call(`/api/sheets/sources/${id}/sync`, "POST", undefined, (d) => d.status === "ok" ? `Synced: ${d.stats.created} new, ${d.stats.updated} updated, ${d.stats.removed} removed` : d.status === "skipped" ? d.reason : `Failed: ${d.error}`)}>Sync now</button>
      <button className={btn} disabled={busy} onClick={() => call(`/api/sheets/sources/${id}`, "PATCH", { isActive: !isActive })}>{isActive ? "Pause" : "Resume"}</button>
      <select aria-label="Sync interval" value={interval} disabled={busy} onChange={(e) => call(`/api/sheets/sources/${id}`, "PATCH", { syncIntervalMinutes: Number(e.target.value) })} className={btn}>
        {[1, 5, 10, 15, 30, 60, 360, 1440].filter((v, i, a) => a.indexOf(v) === i).concat(interval).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b).map((v) => <option key={v} value={v}>every {v >= 60 ? `${v / 60} h` : `${v} min`}</option>)}
      </select>
      {confirming ? (
        <>
          <button className={`${btn} text-danger`} disabled={busy} onClick={() => call(`/api/sheets/sources/${id}`, "DELETE")}>Confirm remove</button>
          <button className={btn} onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <button className={btn} disabled={busy} onClick={() => setConfirming(true)}>Remove</button>
      )}
      {message && <span role="status" className="text-xs text-muted">{message}</span>}
    </div>
  );
}
