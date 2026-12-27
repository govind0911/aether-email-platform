"use client";

import { useState } from "react";

export function CheckReplies() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  async function run() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/email/replies", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? `Request failed (${res.status})`);
      setMsg({ text: d.errors?.length ? d.errors.join(" ") : `Checked ${d.checked} threads: ${d.replies} replies, ${d.bounces} bounces.`, error: d.errors?.length > 0 });
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); } finally { setBusy(false); }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button onClick={run} disabled={busy} className="btn">Check for replies now</button>
      {msg && <span role="status" className={`text-xs ${msg.error ? "text-danger" : "text-muted"}`}>{msg.text}</span>}
    </div>
  );
}
