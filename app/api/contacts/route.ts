import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { createManualLead, listLeads } from "@/lib/database/leads";
import { createContactSchema, listQuerySchema } from "@/lib/validation/contacts";

export const GET = withUser(async ({ user, req }) => {
  const query = listQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  return json(await listLeads(user.id, query));
});

export const POST = withUser(async ({ user, req, ip }) => {
  const body = createContactSchema.parse(await req.json().catch(() => ({})));
  const lead = await createManualLead(user.id, body);
  await writeAudit({ userId: user.id, action: "contacts.created", entityType: "Lead", entityId: lead.id, ip });
  return json(lead, 201);
});
