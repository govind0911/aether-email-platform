import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { deleteSource, updateSource } from "@/lib/database/sources";
import { updateSourceSchema } from "@/lib/validation/sheets";

export const PATCH = withUser(async ({ user, req, params, ip }) => {
  const body = updateSourceSchema.parse(await req.json().catch(() => ({})));
  const updated = await updateSource(user.id, params.id ?? "", {
    isActive: body.isActive,
    syncIntervalMinutes: body.syncIntervalMinutes,
    mappings: body.mappings?.map((m) => ({ ...m, customKey: m.customKey ?? null })),
  });
  await writeAudit({ userId: user.id, action: "sheets.source_updated", entityType: "SheetSource", entityId: updated.id, metadata: { fields: Object.keys(body) }, ip });
  return json({ id: updated.id, isActive: updated.isActive, syncIntervalMinutes: updated.syncIntervalMinutes });
});

export const DELETE = withUser(async ({ user, params, ip }) => {
  const removed = await deleteSource(user.id, params.id ?? "");
  await writeAudit({ userId: user.id, action: "sheets.source_deleted", entityType: "SheetSource", entityId: removed.id, ip });
  return json({ deleted: true });
});
