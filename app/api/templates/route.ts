import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { createTemplate, listTemplates } from "@/lib/database/templates";
import { templateSchema } from "@/lib/validation/templates";

export const GET = withUser(async ({ user }) => json({ items: await listTemplates(user.id) }));

export const POST = withUser(async ({ user, req, ip }) => {
  const body = templateSchema.parse(await req.json().catch(() => ({})));
  const { template, warnings } = await createTemplate(user.id, body);
  await writeAudit({ userId: user.id, action: "templates.created", entityType: "Template", entityId: template.id, ip });
  return json({ template, warnings }, 201);
});
