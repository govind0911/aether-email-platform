import type { Metadata } from "next";
import Link from "next/link";
import { ContactsTable, type ContactRow } from "@/components/contacts-table";
import { requireUser } from "@/lib/auth/current-user";
import { contactFilterOptions, listLeads } from "@/lib/database/leads";
import { LEAD_STATUSES, listQuerySchema } from "@/lib/validation/contacts";

export const metadata: Metadata = { title: "Contacts" };
export const dynamic = "force-dynamic";

const sel = "field";

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const raw = await searchParams;
  const parsed = listQuerySchema.safeParse(raw);
  const query = parsed.success ? parsed.data : listQuerySchema.parse({});
  const [result, opts] = await Promise.all([listLeads(user.id, query), contactFilterOptions(user.id)]);

  const rows: ContactRow[] = result.items.map((l) => ({
    id: l.id, email: l.email, name: l.name, company: l.company, website: l.website, contentType: l.contentType, industry: l.industry,
    socialUrl: l.socialUrl, notes: l.notes, category: l.category, status: l.status, excluded: l.excluded, removed: l.removedFromSourceAt !== null,
    source: l.source ? `${l.source.spreadsheetName} / ${l.source.worksheetTitle}` : "Manual",
  }));
  const href = (page: number) => {
    const p = new URLSearchParams(Object.entries(raw).filter(([k, v]) => v && k !== "page") as [string, string][]);
    p.set("page", String(page));
    return `/contacts?${p}`;
  };
  const from = result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;

  return (
    <div className="max-w-6xl">
      <h1 className="page-title">Contacts</h1>
      <p className="mt-0.5 text-xs text-muted tabular-nums">{result.total.toLocaleString()} contacts</p>

      <form method="get" className="mt-3 flex flex-wrap items-center gap-2">
        <input name="q" defaultValue={query.q} placeholder="Search name, email, company" aria-label="Search" className={`${sel} w-56 max-w-full`} />
        <select name="category" defaultValue={query.category ?? ""} aria-label="Category" className={sel}>
          <option value="">All categories</option><option value="__none">Uncategorized</option>
          {opts.categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select name="status" defaultValue={query.status ?? ""} aria-label="Status" className={sel}>
          <option value="">All statuses</option>
          {LEAD_STATUSES.map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
        </select>
        <select name="sourceId" defaultValue={query.sourceId ?? ""} aria-label="Source" className={sel}>
          <option value="">All sources</option>
          {opts.hasManual && <option value="manual">Manual</option>}
          {opts.sources.map((s) => <option key={s.id} value={s.id}>{s.spreadsheetName} / {s.worksheetTitle}</option>)}
        </select>
        <select name="removed" defaultValue={query.removed} aria-label="Removed from sheet" className={sel}>
          <option value="hide">Hide removed</option><option value="show">Show removed</option><option value="only">Only removed</option>
        </select>
        <select name="excluded" defaultValue={query.excluded} aria-label="Excluded" className={sel}>
          <option value="any">Excluded: any</option><option value="no">Not excluded</option><option value="yes">Excluded</option>
        </select>
        <button type="submit" className="btn btn-primary">Apply</button>
        <Link href="/contacts" className="text-xs text-muted hover:text-ink">Reset</Link>
      </form>

      <div className="mt-3"><ContactsTable rows={rows} /></div>

      <div className="mt-3 flex items-center justify-between text-xs text-muted">
        <span className="tabular-nums">{from.toLocaleString()}–{Math.min(result.total, result.page * result.pageSize).toLocaleString()} of {result.total.toLocaleString()}</span>
        <span className="flex gap-3">
          {result.page > 1 && <Link href={href(result.page - 1)} className="text-ink hover:text-accent">Previous</Link>}
          {result.page < result.pages && <Link href={href(result.page + 1)} className="text-ink hover:text-accent">Next</Link>}
        </span>
      </div>
    </div>
  );
}
