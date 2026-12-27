"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { TEMPLATE_VARIABLES } from "@/lib/templates/render";

export type TemplateRow = { id: string; name: string; category: string; subject: string; body: string; tone: string; aiInstructions: string | null; personalizationRules: string | null; isActive: boolean };
type Draft = Omit<TemplateRow, "id"> & { id?: string };
type Preview = { subject: string; body: string; missing: string[]; usedSample: boolean; errors: string[]; warnings: string[] };

const SUGGESTED = ["Fashion", "Fitness", "Technology", "Travel", "Lifestyle", "Business", "Entertainment"];
const TONES = ["professional", "friendly", "casual", "formal", "enthusiastic"];
const input = "field w-full";
const btn = "btn";
const empty: Draft = { name: "", category: "", subject: "", body: "", tone: "professional", aiInstructions: "", personalizationRules: "", isActive: true };

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export function TemplateManager({ templates, categories, leads }: { templates: TemplateRow[]; categories: string[]; leads: { id: string; label: string }[] }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [leadId, setLeadId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setMsg(null);
    try { const text = await fn(); if (text) setMsg({ text, error: false }); router.refresh(); }
    catch (e) { setMsg({ text: (e as Error).message, error: true }); }
    finally { setBusy(false); setConfirmDelete(false); }
  }
  const edit = (t: Draft) => { setDraft(t); setPreview(null); setMsg(null); setConfirmDelete(false); };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const insert = (v: string) => draft && set("body", `${draft.body}{{${v}}}`);
  const payload = (d: Draft) => ({ name: d.name, category: d.category, subject: d.subject, body: d.body, tone: d.tone, aiInstructions: d.aiInstructions, personalizationRules: d.personalizationRules, isActive: d.isActive });

  const save = () => run(async () => {
    const r = draft!.id ? await api(`/api/templates/${draft!.id}`, "PATCH", payload(draft!)) : await api("/api/templates", "POST", payload(draft!));
    setDraft({ ...r.template });
    return `Saved${r.warnings.length ? `. ${r.warnings.join(" ")}` : ""}`;
  });
  const doPreview = () => run(async () => { setPreview(await api("/api/templates/preview", "POST", { subject: draft!.subject, body: draft!.body, ...(leadId ? { leadId } : {}) })); });

  const grouped = templates.reduce<Record<string, TemplateRow[]>>((acc, t) => ((acc[t.category] ??= []).push(t), acc), {});
  const allCats = [...new Set([...SUGGESTED, ...categories])];

  return (
    <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
      <div>
        <button className={`${btn} w-full`} onClick={() => edit({ ...empty })}>New template</button>
        <div className="mt-3 space-y-3">
          {Object.entries(grouped).map(([cat, list]) => (
            <div key={cat}>
              <div className="text-xs font-medium text-muted">{cat}</div>
              <ul className="mt-1 space-y-0.5">
                {list.map((t) => (
                  <li key={t.id}><button onClick={() => edit(t)} className={`w-full truncate rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors ${draft?.id === t.id ? "bg-accent-soft font-semibold text-accent" : "text-ink hover:bg-slate-100"}`}>{t.name}{!t.isActive && <span className="text-muted"> · inactive</span>}</button></li>
                ))}
              </ul>
            </div>
          ))}
          {templates.length === 0 && <p className="text-xs text-muted">No templates yet.</p>}
        </div>
      </div>

      {draft ? (
        <div className="min-w-0 space-y-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="text-xs text-muted sm:col-span-1">Name<input className={`${input} mt-0.5 text-ink`} value={draft.name} onChange={(e) => set("name", e.target.value)} /></label>
            <label className="text-xs text-muted">Category<input list="cats" className={`${input} mt-0.5 text-ink`} value={draft.category} onChange={(e) => set("category", e.target.value)} /></label>
            <label className="text-xs text-muted">Tone
              <select className={`${input} mt-0.5 text-ink`} value={draft.tone} onChange={(e) => set("tone", e.target.value)}>{[...new Set([...TONES, draft.tone])].map((t) => <option key={t}>{t}</option>)}</select>
            </label>
          </div>
          <datalist id="cats">{allCats.map((c) => <option key={c} value={c} />)}</datalist>
          <label className="block text-xs text-muted">Subject<input className={`${input} mt-0.5 text-ink`} value={draft.subject} onChange={(e) => set("subject", e.target.value)} /></label>
          <label className="block text-xs text-muted">Body
            <textarea className="field mt-0.5 h-44 w-full text-ink" value={draft.body} onChange={(e) => set("body", e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-1" aria-label="Insert variable">
            {TEMPLATE_VARIABLES.map((v) => <button key={v} type="button" onClick={() => insert(v)} className="btn btn-sm rounded px-1.5 py-0.5">{`{{${v}}}`}</button>)}
          </div>
          <label className="block text-xs text-muted">AI instructions<textarea className="field mt-0.5 h-16 w-full text-ink" value={draft.aiInstructions ?? ""} onChange={(e) => set("aiInstructions", e.target.value)} /></label>
          <label className="block text-xs text-muted">Personalization rules<textarea className="field mt-0.5 h-16 w-full text-ink" value={draft.personalizationRules ?? ""} onChange={(e) => set("personalizationRules", e.target.value)} /></label>
          <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={draft.isActive} onChange={(e) => set("isActive", e.target.checked)} /> Active</label>

          <div className="flex flex-wrap items-center gap-2">
            <button className="btn btn-primary" disabled={busy} onClick={save}>Save</button>
            {draft.id && <button className={btn} disabled={busy} onClick={() => run(async () => { const c = await api(`/api/templates/${draft.id}/duplicate`, "POST"); edit(c); return "Duplicated (inactive copy)"; })}>Duplicate</button>}
            {draft.id && (confirmDelete
              ? <><button className={`${btn} text-danger`} disabled={busy} onClick={() => run(async () => { await api(`/api/templates/${draft.id}`, "DELETE"); setDraft(null); return "Deleted"; })}>Confirm delete</button><button className={btn} onClick={() => setConfirmDelete(false)}>Cancel</button></>
              : <button className={btn} onClick={() => setConfirmDelete(true)}>Delete</button>)}
            {msg && <span role="status" className={`text-xs ${msg.error ? "text-danger" : "text-muted"}`}>{msg.text}</span>}
          </div>

          <section className="card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="section-title">Preview</h2>
              <select aria-label="Preview contact" className={`${input} w-56`} value={leadId} onChange={(e) => setLeadId(e.target.value)}>
                <option value="">Sample contact</option>{leads.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
              <button className={btn} disabled={busy} onClick={doPreview}>Render</button>
            </div>
            {preview && (
              <div className="mt-2 text-[13px]">
                {preview.errors.length > 0 && <p className="text-danger">{preview.errors.join(" ")}</p>}
                <p className="font-medium">{preview.subject}</p>
                <pre className="mt-1 whitespace-pre-wrap font-sans">{preview.body}</pre>
                {preview.missing.length > 0 && <p className="mt-2 text-xs text-muted">No data for: {preview.missing.join(", ")}. Add a fallback like {"{{name|there}}"}.</p>}
                {preview.warnings.map((w) => <p key={w} className="mt-1 text-xs text-muted">{w}</p>)}
              </div>
            )}
          </section>
        </div>
      ) : (
        <p className="text-xs text-muted">Select a template or create a new one. Use {"{{variable}}"} placeholders; the unsubscribe link is added automatically when sending.</p>
      )}
    </div>
  );
}
