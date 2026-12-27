"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FIELD_OPTIONS, type ColumnMapping } from "@/lib/sheets/columns";

type Conn = { id: string; email: string };
type Worksheet = { title: string; sheetId: number };

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

const input = "field";
const primary = "btn btn-primary";

export function SheetWizard({ connections }: { connections: Conn[] }) {
  const router = useRouter();
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const [spreadsheet, setSpreadsheet] = useState("");
  const [meta, setMeta] = useState<{ spreadsheetId: string; title: string; worksheets: Worksheet[] } | null>(null);
  const [worksheet, setWorksheet] = useState("");
  const [headerRow, setHeaderRow] = useState(1);
  const [preview, setPreview] = useState<{ headers: string[]; sampleRows: string[][] } | null>(null);
  const [mappings, setMappings] = useState<ColumnMapping[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(null); setDone(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const inspect = () => run(async () => {
    const data = await post<NonNullable<typeof meta>>("/api/sheets/inspect", { connectionId, spreadsheet });
    setMeta(data); setWorksheet(data.worksheets[0]?.title ?? ""); setPreview(null);
  });

  const loadPreview = () => run(async () => {
    const data = await post<{ headers: string[]; sampleRows: string[][]; suggestedMappings: ColumnMapping[] }>("/api/sheets/preview", { connectionId, spreadsheetId: meta!.spreadsheetId, worksheetTitle: worksheet, headerRow });
    setPreview(data); setMappings(data.suggestedMappings);
  });

  const setField = (header: string, field: ColumnMapping["field"]) =>
    setMappings((prev) => {
      const without = prev.filter((m) => m.columnHeader !== header);
      const index = preview!.headers.indexOf(header);
      return [...without, { columnHeader: header, columnIndex: index, field, customKey: field === "CUSTOM" ? header : null }];
    });

  const importNow = () => run(async () => {
    const res = await post<{ sync: { status: string; stats?: { created: number; invalidEmails: number }; error?: string } }>("/api/sheets/sources", {
      connectionId, spreadsheetId: meta!.spreadsheetId, worksheetTitle: worksheet, headerRow, syncIntervalMinutes: 5, mappings,
    });
    setDone(res.sync.status === "ok" ? `Imported ${res.sync.stats?.created ?? 0} contacts (${res.sync.stats?.invalidEmails ?? 0} with invalid emails).` : `Source saved, but the first import failed: ${res.sync.error ?? "unknown error"}`);
    setMeta(null); setPreview(null); setSpreadsheet("");
    router.refresh();
  });

  const fieldFor = (h: string) => mappings.find((m) => m.columnHeader === h)?.field ?? "IGNORE";

  return (
    <section className="card px-3 py-3">
      <h2 className="section-title">Add spreadsheet</h2>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {connections.length > 1 && (
          <select aria-label="Google account" value={connectionId} onChange={(e) => setConnectionId(e.target.value)} className={input}>
            {connections.map((c) => <option key={c.id} value={c.id}>{c.email}</option>)}
          </select>
        )}
        <input aria-label="Spreadsheet URL or ID" placeholder="Spreadsheet URL or ID" value={spreadsheet} onChange={(e) => setSpreadsheet(e.target.value)} className={`${input} w-80 max-w-full`} />
        <button type="button" onClick={inspect} disabled={busy || !spreadsheet.trim()} className={primary}>Find worksheets</button>
      </div>

      {meta && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted">{meta.title}</span>
          <select aria-label="Worksheet" value={worksheet} onChange={(e) => { setWorksheet(e.target.value); setPreview(null); }} className={input}>
            {meta.worksheets.map((w) => <option key={w.sheetId} value={w.title}>{w.title}</option>)}
          </select>
          <label className="flex items-center gap-1 text-muted">Header row
            <input type="number" min={1} max={50} value={headerRow} onChange={(e) => { setHeaderRow(Number(e.target.value) || 1); setPreview(null); }} className={`${input} w-16`} />
          </label>
          <button type="button" onClick={loadPreview} disabled={busy || !worksheet} className={primary}>Detect columns</button>
        </div>
      )}

      {preview && (
        <div className="mt-3">
          <div className="table-wrap">
            <table className="w-full min-w-[480px] text-left text-[13px]">
              <thead>
                <tr><th className="px-3 py-2.5 font-medium">Column</th><th className="px-3 py-2.5 font-medium">Maps to</th><th className="px-3 py-2.5 font-medium">Sample</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {preview.headers.filter((h) => h.trim()).map((h) => {
                  const i = preview.headers.indexOf(h);
                  return (
                    <tr key={`${h}-${i}`}>
                      <td className="px-3 py-2.5">{h}</td>
                      <td className="px-3 py-2.5">
                        <select aria-label={`Map ${h}`} value={fieldFor(h)} onChange={(e) => setField(h, e.target.value as ColumnMapping["field"])} className={input}>
                          {FIELD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                      <td className="max-w-[16rem] truncate px-3 py-2.5 text-muted">{preview.sampleRows.map((r) => r[i]).filter(Boolean).slice(0, 2).join(", ")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={importNow} disabled={busy} className={`${primary} mt-3`}>{busy ? "Importing" : "Import contacts"}</button>
          <p className="mt-1 text-xs text-muted">Importing never sends email. New contacts start as Pending and need review.</p>
        </div>
      )}

      <p role="status" className={`mt-2 text-xs ${error ? "text-danger" : "text-muted"}`}>{error ?? done}</p>
    </section>
  );
}
