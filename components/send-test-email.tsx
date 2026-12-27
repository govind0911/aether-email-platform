"use client";

import { useState } from "react";

export function SendTestEmail() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  async function send() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/email/test", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setMsg({ text: data.delivered ? `Sent to ${data.to}. Check your inbox.` : "Mock provider: recorded only, nothing was sent.", error: false });
    } catch (e) { setMsg({ text: (e as Error).message, error: true }); } finally { setBusy(false); }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button onClick={send} disabled={busy} className="btn">Send test email to myself</button>
      {msg && <span role="status" className={`text-xs ${msg.error ? "text-danger" : "text-muted"}`}>{msg.text}</span>}
    </div>
  );
}
