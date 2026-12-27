"use client";

import { useEffect, useState } from "react";

type Status = { reachable: boolean; modelInstalled: boolean; model: string; baseUrl: string; installedModels: string[]; error?: string };
type Result = { ok: boolean; email?: { subject: string; body: string; personalizationSummary: string }; warnings?: string[]; errors?: string[]; attempts: number; base: { subject: string; body: string }; usedSample: boolean };
const sel = "field w-full";

export function AiStudio({ templates, leads }: { templates: { id: string; label: string }[]; leads: { id: string; label: string }[] }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const [leadId, setLeadId] = useState("");
  const [extra, setExtra] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const check = () => fetch("/api/ai/status").then((r) => r.json()).then(setStatus).catch(() => setStatus(null));
  useEffect(() => { void check(); }, []);

  async function generate() {
    setBusy(true); setError(null); setResult(null);
    try {
      const res = await fetch("/api/ai/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ templateId, ...(leadId ? { leadId } : {}), extraInstructions: extra || null, websiteNotes: notes || null }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setResult(data);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const ready = status?.reachable && status.modelInstalled;
  return (
    <div className="max-w-3xl space-y-4">
      <section className="card px-3 py-2.5 text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">Ollama</span>
          <button onClick={check} className="text-xs text-muted hover:text-ink">Check again</button>
        </div>
        {!status ? <p className="text-xs text-muted">Checking…</p> : (
          <p className={`mt-1 text-xs ${ready ? "text-muted" : "text-danger"}`}>
            {!status.reachable ? status.error : !status.modelInstalled ? `Model "${status.model}" is not installed. Run: ollama pull ${status.model}` : `Ready: ${status.model} at ${status.baseUrl}`}
          </p>
        )}
      </section>

      {templates.length === 0 ? <p className="text-xs text-muted">Create a template first.</p> : (
        <section className="card space-y-2 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs text-muted">Template<select className={`${sel} mt-0.5 text-ink`} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>{templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
            <label className="text-xs text-muted">Contact<select className={`${sel} mt-0.5 text-ink`} value={leadId} onChange={(e) => setLeadId(e.target.value)}><option value="">Sample contact</option>{leads.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select></label>
          </div>
          <label className="block text-xs text-muted">Extra instructions (optional)<input className={`${sel} mt-0.5 text-ink`} value={extra} onChange={(e) => setExtra(e.target.value)} maxLength={1000} /></label>
          <label className="block text-xs text-muted">What you know about their business (optional, only this is used as facts)<textarea className="field mt-0.5 h-16 w-full text-ink" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></label>
          <button disabled={busy || !ready || !templateId} onClick={generate} className="btn btn-primary">{busy ? "Generating (can take a minute)" : "Generate preview"}</button>
          <p className="text-xs text-muted">Preview only. Nothing is saved here; emails are saved per recipient inside campaigns and need approval before sending.</p>
        </section>
      )}

      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {result && (
        <section className="card space-y-2 p-3 text-[13px]">
          {result.ok && result.email ? (
            <>
              <p className="font-medium">{result.email.subject}</p>
              <pre className="whitespace-pre-wrap font-sans">{result.email.body}</pre>
              <p className="text-xs text-muted">{result.email.personalizationSummary} (attempt {result.attempts}){result.usedSample && " · sample contact"}</p>
              {result.warnings?.map((w) => <p key={w} className="text-xs text-muted">{w}</p>)}
            </>
          ) : (
            <>
              <p className="text-danger">The AI output was rejected after {result.attempts} attempts:</p>
              <ul className="list-disc pl-5 text-xs text-danger">{result.errors?.map((e) => <li key={e}>{e}</li>)}</ul>
              <p className="text-xs text-muted">Nothing was accepted. Try again, adjust the template, or use a larger model.</p>
            </>
          )}
        </section>
      )}
    </div>
  );
}
