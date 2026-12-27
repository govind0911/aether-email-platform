import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { duplicateTemplate } from "@/lib/database/templates";

export const POST = withUser(async ({ user, params, ip }) => {
  const copy = await duplicateTemplate(user.id, params.id ?? "");
  await writeAudit({ userId: user.id, action: "templates.duplicated", entityType: "Template", entityId: copy.id, ip });
  return json(copy, 201);
});
