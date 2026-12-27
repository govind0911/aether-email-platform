"use client";

import { useRouter } from "next/navigation";
import { Fragment, useState } from "react";
import { StatusBadge } from "@/components/status-badge";

export type RecipientRow = { id: string; email: string; name: string | null; status: string; subject: string | null; body: string | null; summary: string | null; warnings: string[]; edited: boolean };
const btn = "btn btn-sm";
const pretty = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export function CampaignDetail({ id, status, rows }: { id: string; status: string; rows: RecipientRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState({ subject: "", body: "" });
  const [confirm, setConfirm] = useState<string | null>(null);
  const editable = ["DRAFT", "PREPARING", "AWAITING_APPROVAL"].includes(status);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setMsg(null);
    try { const t = await fn(); if (t) setMsg({ text: t, error: false }); }
    catch (e) { setMsg({ text: (e as Error).message, error: true }); }
    finally { setBusy(false); setConfirm(null); router.refresh(); }
  }
  const campaign = (a: string, body?: unknown) => api(`/api/campaigns/${id}/${a}`, "POST", body ?? {});

  const generateAll = () => run(async () => {
    let total = 0, failed = 0;
    for (let guard = 0; guard < 5000; guard++) {
      // One email per request: a laptop CPU needs up to a minute each, and longer requests risk browser/proxy timeouts.
      const r = await campaign("generate", { limit: 1 });
      total += r.generated; failed += r.failed;
      setMsg({ text: `Generating… ${total} done, ${r.remaining} left`, error: false });
      if (r.remaining === 0 || (r.generated === 0 && r.failed === 0)) break;
    }
    return `Generated ${total}${failed ? `, ${failed} rejected by validation` : ""}`;
  });

  const openRow = (r: RecipientRow) => { setOpen(open === r.id ? null : r.id); setDraft({ subject: r.subject ?? "", body: r.body ?? "" }); };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        {editable && (
          <>
            <button className={btn} disabled={busy} onClick={() => run(async () => { const r = await campaign("recipients"); const s = r.skipped; return `Added ${r.added}. Skipped: ${s.suppressed} suppressed, ${s.invalidEmail} invalid, ${s.noTemplate} without template, ${s.inOtherCampaign} already queued or contacted by another campaign, ${s.duplicateEmail} duplicate addresses`; })}>Add eligible contacts</button>
            <button className={btn} disabled={busy} onClick={generateAll}>Generate emails</button>
            <button className={btn} disabled={busy} onClick={() => run(async () => { const r = await campaign("approve-all"); return `Approved ${r.approved}${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped[0].reason})` : ""}`; })}>Approve all generated</button>
            {confirm === "launch"
              ? <><button className={`${btn} border-accent text-accent`} disabled={busy} onClick={() => run(async () => { const r = await campaign("launch"); return `Queued ${r.queued} emails${r.dropped ? `, ${r.dropped} dropped` : ""}`; })}>Confirm launch</button><button className={btn} onClick={() => setConfirm(null)}>Cancel</button></>
              : <button className={`${btn} text-accent`} disabled={busy} onClick={() => setConfirm("launch")}>Launch…</button>}
          </>
        )}
        {["RUNNING", "SCHEDULED"].includes(status) && <button className={btn} disabled={busy} onClick={() => run(async () => { await campaign("pause"); return "Paused"; })}>Pause</button>}
        {status === "PAUSED" && <button className={btn} disabled={busy} onClick={() => run(async () => { await campaign("resume"); return "Resumed"; })}>Resume</button>}
        {!["COMPLETED", "CANCELLED"].includes(status) && status !== "DRAFT" && (confirm === "cancel"
          ? <><button className={`${btn} text-danger`} disabled={busy} onClick={() => run(async () => { await campaign("cancel"); return "Cancelled"; })}>Confirm cancel</button><button className={btn} onClick={() => setConfirm(null)}>Keep</button></>
          : <button className={btn} disabled={busy} onClick={() => setConfirm("cancel")}>Cancel campaign</button>)}
        {msg && <span role="status" className={`text-xs ${msg.error ? "text-danger" : "text-muted"}`}>{msg.text}</span>}
      </div>

      <div className="table-wrap mt-3">
        <table className="w-full min-w-[560px] text-left text-[13px]">
          <thead><tr><th className="px-3 py-2.5 font-medium">Recipient</th><th className="px-3 py-2.5 font-medium">Status</th><th className="px-3 py-2.5 font-medium">Subject</th></tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="cursor-pointer" onClick={() => openRow(r)}>
                  <td className="max-w-[14rem] truncate px-3 py-2.5">{r.name ? `${r.name} · ` : ""}{r.email}</td>
                  <td className="whitespace-nowrap px-3 py-2.5"><StatusBadge status={r.status} />{r.edited && <span className="ml-1.5 text-xs text-muted">edited</span>}</td>
                  <td className="max-w-[18rem] truncate px-3 py-2.5 text-muted">{r.subject ?? ""}</td>
                </tr>
                {open === r.id && (
                  <tr><td colSpan={3} className="space-y-2 bg-canvas px-3 py-3">
                    {r.subject === null ? <p className="text-xs text-muted">Not generated yet.</p> : (
                      <>
                        <input aria-label="Subject" className="field w-full" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} disabled={!editable} />
                        <textarea aria-label="Body" className="field h-40 w-full" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} disabled={!editable} />
                        {r.summary && <p className="text-xs text-muted">{r.summary}</p>}
                        {r.warnings.map((w) => <p key={w} className="text-xs text-muted">{w}</p>)}
                      </>
                    )}
                    {editable && (
                      <div className="flex flex-wrap gap-1.5">
                        {r.subject !== null && <button className={btn} disabled={busy} onClick={() => run(async () => { await api(`/api/ai/recipients/${r.id}`, "PATCH", draft); return "Saved. Approve it again."; })}>Save edit</button>}
                        {r.subject !== null && <button className={btn} disabled={busy} onClick={() => run(async () => { await api(`/api/ai/recipients/${r.id}/approval`, "POST", { decision: "approve" }); return "Approved"; })}>Approve</button>}
                        {r.subject !== null && <button className={btn} disabled={busy} onClick={() => run(async () => { await api(`/api/ai/recipients/${r.id}/approval`, "POST", { decision: "reject" }); return "Rejected"; })}>Reject</button>}
                        <button className={btn} disabled={busy} onClick={() => run(async () => { await api(`/api/ai/recipients/${r.id}/generate`, "POST", { force: true }); return "Regenerated"; })}>{r.subject === null ? "Generate" : "Regenerate"}</button>
                        <button className={btn} disabled={busy} onClick={() => run(async () => { await campaign("exclude", { recipientIds: [r.id] }); return "Excluded"; })}>Exclude</button>
                      </div>
                    )}
                  </td></tr>
                )}
              </Fragment>
            ))}
            {rows.length === 0 && <tr><td colSpan={3} className="px-3 py-4 text-center text-xs text-muted">No recipients yet. Use "Add eligible contacts" (only approved contacts in the selected categories qualify).</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
