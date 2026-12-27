"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { StatusBadge } from "@/components/status-badge";

export type ContactRow = {
  id: string; email: string; name: string | null; company: string | null; website: string | null; contentType: string | null; industry: string | null;
  socialUrl: string | null; notes: string | null; category: string | null; status: string; excluded: boolean; removed: boolean; source: string;
};

const btn = "btn btn-sm";
const field = "field w-full";
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const LOCKED = ["CONTACTED", "REPLIED", "UNSUBSCRIBED", "SUPPRESSED"];

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export function ContactsTable({ rows }: { rows: ContactRow[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<ContactRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setMessage(null);
    try { const text = await fn(); if (text) setMessage({ text, error: false }); router.refresh(); }
    catch (e) { setMessage({ text: (e as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const bulk = (action: string) => run(async () => {
    const r = await api("/api/contacts/bulk", "POST", { ids: [...selected], action });
    setSelected(new Set());
    return `${r.updated} updated${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped[0].reason})` : ""}`;
  });

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <button className={btn} onClick={() => { setAdding(true); setEditing(null); }}>Add contact</button>
        {selected.size > 0 && (
          <>
            <span className="text-xs text-muted tabular-nums">{selected.size} selected</span>
            <button className={btn} disabled={busy} onClick={() => bulk("review")}>Mark reviewed</button>
            <button className={btn} disabled={busy} onClick={() => bulk("approve")}>Approve</button>
            <button className={btn} disabled={busy} onClick={() => bulk("pending")}>Set pending</button>
            <button className={btn} disabled={busy} onClick={() => bulk("exclude")}>Exclude</button>
            <button className={btn} disabled={busy} onClick={() => bulk("include")}>Include</button>
          </>
        )}
        {message && <span role="status" className={`text-xs ${message.error ? "text-danger" : "text-muted"}`}>{message.text}</span>}
      </div>

      <div className="table-wrap">
        <table className="w-full min-w-[720px] text-left text-[13px]">
          <thead>
            <tr>
              <th className="w-8 px-3 py-2.5"><input type="checkbox" aria-label="Select all on page" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(rows.map((r) => r.id)))} /></th>
              {["Name", "Email", "Company", "Category", "Status", "Source"].map((h) => <th key={h} className="px-3 py-2.5 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id} className={r.removed || r.excluded ? "text-muted" : ""}>
                <td className="px-3 py-2.5"><input type="checkbox" aria-label={`Select ${r.email}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} /></td>
                <td className="max-w-[10rem] truncate px-3 py-2.5"><button className="text-left hover:text-accent" onClick={() => { setEditing(r); setAdding(false); }}>{r.name ?? "Unnamed"}</button></td>
                <td className="max-w-[14rem] truncate px-3 py-2.5">{r.email}</td>
                <td className="max-w-[10rem] truncate px-3 py-2.5">{r.company ?? ""}</td>
                <td className="px-3 py-2.5">{r.category ?? ""}</td>
                <td className="whitespace-nowrap px-3 py-2.5"><StatusBadge status={r.status} />{r.excluded && <span className="ml-1.5 text-xs text-muted">excluded</span>}{r.removed && <span className="ml-1.5 text-xs text-muted">removed from sheet</span>}</td>
                <td className="max-w-[10rem] truncate px-3 py-2.5 text-muted">{r.source}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={7} className="px-3 py-4 text-center text-xs text-muted">No contacts match these filters.</td></tr>}
          </tbody>
        </table>
      </div>

      {(editing || adding) && (
        <Panel key={editing?.id ?? "new"} row={editing} busy={busy} onClose={() => { setEditing(null); setAdding(false); }}
          onSave={(body) => run(async () => { editing ? await api(`/api/contacts/${editing.id}`, "PATCH", body) : await api("/api/contacts", "POST", body); setEditing(null); setAdding(false); return "Saved"; })} />
      )}
    </div>
  );
}

function Panel({ row, busy, onClose, onSave }: { row: ContactRow | null; busy: boolean; onClose: () => void; onSave: (body: Record<string, unknown>) => void }) {
  const [f, setF] = useState({ email: row?.email ?? "", name: row?.name ?? "", company: row?.company ?? "", website: row?.website ?? "", contentType: row?.contentType ?? "", industry: row?.industry ?? "", socialUrl: row?.socialUrl ?? "", category: row?.category ?? "", notes: row?.notes ?? "" });
  const [status, setStatus] = useState(row?.status ?? "PENDING");
  const [excluded, setExcluded] = useState(row?.excluded ?? false);
  const locked = row ? LOCKED.includes(row.status) : false;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const input = (k: keyof typeof f, name: string) => (
    <label className="block text-xs text-muted">{name}<input className={`${field} mt-0.5 text-ink`} value={f[k]} onChange={set(k)} disabled={k === "email" && !!row} /></label>
  );
  const submit = () => {
    const { email, ...rest } = f;
    onSave(row ? { ...rest, excluded, ...(status !== row.status ? { status } : {}) } : { email, ...rest });
  };
  return (
    <aside className="fixed inset-y-0 right-0 z-20 w-full max-w-sm overflow-y-auto border-l border-line bg-surface p-4 shadow-lg" aria-label={row ? "Edit contact" : "Add contact"}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="section-title">{row ? "Edit contact" : "Add contact"}</h2>
        <button className={btn} onClick={onClose}>Close</button>
      </div>
      <div className="space-y-2">
        {input("email", "Email")}{input("name", "Name")}{input("company", "Company")}{input("website", "Website")}
        {input("contentType", "Content type")}{input("industry", "Industry")}{input("category", "Category")}{input("socialUrl", "Social media URL")}
        <label className="block text-xs text-muted">Notes<textarea className={`${field} mt-0.5 h-20 py-1 text-ink`} value={f.notes} onChange={set("notes")} /></label>
        {row && (
          <>
            <label className="block text-xs text-muted">Status
              <select className={`${field} mt-0.5 text-ink`} value={status} disabled={locked} onChange={(e) => setStatus(e.target.value)}>
                {locked && <option value={row.status}>{label(row.status)} (locked)</option>}
                {["PENDING", "REVIEWED", "APPROVED", "INVALID", "SUPPRESSED"].map((s) => <option key={s} value={s}>{label(s)}{s === "SUPPRESSED" ? " (permanent)" : ""}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} /> Exclude from campaigns</label>
            {row.source !== "Manual" && <p className="text-xs text-muted">Contacts from a sheet are overwritten by the sheet when that row changes.</p>}
          </>
        )}
      </div>
      <button className="btn btn-primary mt-4 w-full" disabled={busy} onClick={submit}>{row ? "Save changes" : "Add contact"}</button>
    </aside>
  );
}
