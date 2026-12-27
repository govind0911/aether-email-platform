import { ApiError, json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { getOwnedLead, updateLead } from "@/lib/database/leads";
import { updateContactSchema } from "@/lib/validation/contacts";

export const GET = withUser(async ({ user, params }) => {
  const lead = await getOwnedLead(user.id, params.id ?? "");
  if (!lead) throw new ApiError(404, "Contact not found");
  return json(lead);
});

export const PATCH = withUser(async ({ user, req, params, ip }) => {
  const body = updateContactSchema.parse(await req.json().catch(() => ({})));
  const lead = await updateLead(user.id, params.id ?? "", body);
  await writeAudit({ userId: user.id, action: "contacts.updated", entityType: "Lead", entityId: lead.id, metadata: { fields: Object.keys(body) }, ip });
  return json(lead);
});
