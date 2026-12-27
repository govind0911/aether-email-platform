import { json, withUser } from "@/lib/api";
import { editGenerated } from "@/lib/ai/recipient";
import { writeAudit } from "@/lib/database/audit";
import { editSchema } from "@/lib/validation/ai";

export const PATCH = withUser(async ({ user, req, params, ip }) => {
  const body = editSchema.parse(await req.json().catch(() => ({})));
  const r = await editGenerated(user.id, params.id ?? "", body);
  await writeAudit({ userId: user.id, action: "ai.email_edited", entityType: "CampaignRecipient", entityId: r.id, ip });
  return json({ id: r.id, status: r.status, generatedSubject: r.generatedSubject, generatedBody: r.generatedBody, editedByUser: r.editedByUser });
});
