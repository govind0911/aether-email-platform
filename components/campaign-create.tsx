"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Tpl = { id: string; name: string; category: string };
const input = "field";
const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]] as const;
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const fromTime = (t: string) => { const [h, m] = t.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };

export function CampaignCreate({ categories, templates, sources, gmail, timezone, mode }: { categories: string[]; templates: Tpl[]; sources: { id: string; label: string }[]; gmail: { id: string; email: string }[]; timezone: string; mode: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cats, setCats] = useState<string[]>([]);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [sourceId, setSourceId] = useState("");
  const [gmailId, setGmailId] = useState(gmail[0]?.id ?? "");
  const [days, setDays] = useState([1, 2, 3, 4, 5]);
  const [start, setStart] = useState(540);
  const [end, setEnd] = useState(1020);
  const [interval, setIntervalSec] = useState(120);
  const [perDay, setPerDay] = useState(50);
  const [startAt, setStartAt] = useState("");
  const [tz, setTz] = useState(timezone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tplFor = (c: string) => templates.filter((t) => t.category.toLowerCase() === c.toLowerCase());
  const toggleCat = (c: string) => setCats((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));
  const toggleTpl = (c: string, id: string) => setPicked((p) => { const cur = p[c] ?? tplFor(c).map((t) => t.id); return { ...p, [c]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] }; });

  async function submit() {
    setBusy(true); setError(null);
    try {
      const categoryTemplates = Object.fromEntries(cats.map((c) => [c, picked[c] ?? tplFor(c).map((t) => t.id)]).filter(([, ids]) => (ids as string[]).length > 0));
      const res = await fetch("/api/campaigns", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, categories: cats, categoryTemplates, sourceId: sourceId || null, gmailConnectionId: gmailId || null, schedule: { timezone: tz, sendDays: days, windowStartMinute: start, windowEndMinute: end, intervalSeconds: interval, maxPerDay: perDay, startAt: startAt ? new Date(startAt).toISOString() : null } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      router.push(`/campaigns/${data.id}`);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  if (!open) return <button onClick={() => setOpen(true)} className="btn btn-primary">New campaign</button>;
  const label = "block text-xs text-muted";
  return (
    <section className="card space-y-3 p-3">
      <h2 className="section-title">New campaign</h2>
      <label className={label}>Name<input className={`${input} mt-0.5 w-full text-ink`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></label>

      <fieldset>
        <legend className="text-xs text-muted">Categories to contact</legend>
        {categories.length === 0 && <p className="text-xs text-muted">No categories yet. Import contacts first.</p>}
        <div className="mt-1 space-y-2">
          {categories.map((c) => (
            <div key={c}>
              <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={cats.includes(c)} onChange={() => toggleCat(c)} />{c}{tplFor(c).length === 0 && <span className="text-xs text-danger">no active template</span>}</label>
              {cats.includes(c) && tplFor(c).length > 0 && (
                <div className="ml-6 mt-0.5 flex flex-wrap gap-3 text-xs text-muted">
                  {tplFor(c).map((t) => <label key={t.id} className="flex items-center gap-1"><input type="checkbox" checked={(picked[c] ?? tplFor(c).map((x) => x.id)).includes(t.id)} onChange={() => toggleTpl(c, t.id)} />{t.name}</label>)}
                </div>
              )}
            </div>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className={label}>Spreadsheet (optional)<select className={`${input} mt-0.5 w-full text-ink`} value={sourceId} onChange={(e) => setSourceId(e.target.value)}><option value="">All contacts</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        <label className={label}>Send from{mode === "mock" && " (mock mode: nothing is sent)"}<select className={`${input} mt-0.5 w-full text-ink`} value={gmailId} onChange={(e) => setGmailId(e.target.value)}><option value="">{gmail.length ? "None" : "No Gmail account connected"}</option>{gmail.map((g) => <option key={g.id} value={g.id}>{g.email}</option>)}</select></label>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-xs text-muted">Schedule</legend>
        <div className="flex flex-wrap gap-3 text-[13px]">{DAYS.map(([n, d]) => <label key={n} className="flex items-center gap-1"><input type="checkbox" checked={days.includes(n)} onChange={() => setDays((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n].sort()))} />{d}</label>)}</div>
        <div className="grid gap-2 sm:grid-cols-4">
          <label className={label}>From<input type="time" className={`${input} mt-0.5 w-full text-ink`} value={toTime(start)} onChange={(e) => setStart(fromTime(e.target.value))} /></label>
          <label className={label}>Until<input type="time" className={`${input} mt-0.5 w-full text-ink`} value={toTime(end % 1440)} onChange={(e) => setEnd(fromTime(e.target.value) || 1440)} /></label>
          <label className={label}>Seconds between emails<input type="number" min={20} className={`${input} mt-0.5 w-full text-ink`} value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))} /></label>
          <label className={label}>Max per day<input type="number" min={1} max={2000} className={`${input} mt-0.5 w-full text-ink`} value={perDay} onChange={(e) => setPerDay(Number(e.target.value))} /></label>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className={label}>Timezone<input className={`${input} mt-0.5 w-full text-ink`} value={tz} onChange={(e) => setTz(e.target.value)} /></label>
          <label className={label}>Start at (optional)<input type="datetime-local" className={`${input} mt-0.5 w-full text-ink`} value={startAt} onChange={(e) => setStartAt(e.target.value)} /></label>
        </div>
        <p className="text-xs text-muted">Spreading emails over time does not make unsolicited bulk email compliant. Only contact people you may lawfully contact, and stay within Gmail's limits.</p>
      </fieldset>

      <div className="flex items-center gap-2">
        <button disabled={busy || !name.trim() || cats.length === 0 || days.length === 0} onClick={submit} className="btn btn-primary">Create draft</button>
        <button onClick={() => setOpen(false)} className="btn">Cancel</button>
        {error && <span role="alert" className="text-xs text-danger">{error}</span>}
      </div>
    </section>
  );
}
