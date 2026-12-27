import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { requireOwnedSource } from "@/lib/database/sources";
import { runSync } from "@/lib/sheets/run-sync";

export const POST = withUser(async ({ user, params, ip }) => {
  const source = await requireOwnedSource(user.id, params.id ?? "");
  const result = await runSync(source.id);
  await writeAudit({ userId: user.id, action: "sheets.manual_sync", entityType: "SheetSource", entityId: source.id, metadata: { status: result.status }, ip });
  return json(result);
}, { limit: 6 });
