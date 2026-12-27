import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { bulkUpdateLeads } from "@/lib/database/leads";
import { bulkSchema } from "@/lib/validation/contacts";

export const POST = withUser(async ({ user, req, ip }) => {
  const body = bulkSchema.parse(await req.json().catch(() => ({})));
  const result = await bulkUpdateLeads(user.id, body.ids, body.action);
  await writeAudit({ userId: user.id, action: "contacts.bulk", metadata: { action: body.action, requested: body.ids.length, updated: result.updated }, ip });
  return json(result);
}, { limit: 30 });
