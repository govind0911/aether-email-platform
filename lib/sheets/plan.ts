import type { ParsedRow } from "@/lib/sheets/parse";

export type ExistingLead = {
  id: string;
  email: string;
  rowHash: string | null;
  rowNumber: number | null;
  removedFromSourceAt: Date | null;
};

export type SyncPlan = {
  create: ParsedRow[];
  /** Content changed, or the contact came back after being removed. */
  update: { id: string; row: ParsedRow; restored: boolean }[];
  /** Only the sheet row position changed. */
  rowMoves: { id: string; rowNumber: number }[];
  remove: string[];
  unchanged: number;
};

/**
 * Pure diff between what the sheet contains and what we already stored.
 * The email address is the identity of a contact. When `truncated` is true the sheet was only read partially,
 * so absence proves nothing and nothing is removed.
 */
export function planSync(existing: ExistingLead[], incoming: ParsedRow[], opts: { truncated?: boolean } = {}): SyncPlan {
  const byEmail = new Map(existing.map((l) => [l.email, l]));
  const incomingEmails = new Set(incoming.map((r) => r.email));
  const plan: SyncPlan = { create: [], update: [], rowMoves: [], remove: [], unchanged: 0 };

  for (const row of incoming) {
    const lead = byEmail.get(row.email);
    if (!lead) {
      plan.create.push(row);
    } else if (lead.removedFromSourceAt) {
      plan.update.push({ id: lead.id, row, restored: true });
    } else if (lead.rowHash !== row.rowHash) {
      plan.update.push({ id: lead.id, row, restored: false });
    } else {
      plan.unchanged += 1;
      if (lead.rowNumber !== row.rowNumber) plan.rowMoves.push({ id: lead.id, rowNumber: row.rowNumber });
    }
  }

  if (!opts.truncated) {
    for (const lead of existing) {
      if (!lead.removedFromSourceAt && !incomingEmails.has(lead.email)) plan.remove.push(lead.id);
    }
  }
  return plan;
}
