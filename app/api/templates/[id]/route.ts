import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { deleteTemplate, requireTemplate, updateTemplate } from "@/lib/database/templates";
import { templatePatchSchema } from "@/lib/validation/templates";

export const GET = withUser(async ({ user, params }) => json(await requireTemplate(user.id, params.id ?? "")));

export const PATCH = withUser(async ({ user, req, params, ip }) => {
  const body = templatePatchSchema.parse(await req.json().catch(() => ({})));
  const { template, warnings } = await updateTemplate(user.id, params.id ?? "", body);
  await writeAudit({ userId: user.id, action: "templates.updated", entityType: "Template", entityId: template.id, ip });
  return json({ template, warnings });
});

export const DELETE = withUser(async ({ user, params, ip }) => {
  const t = await deleteTemplate(user.id, params.id ?? "");
  await writeAudit({ userId: user.id, action: "templates.deleted", entityType: "Template", entityId: t.id, ip });
  return json({ deleted: true });
});
