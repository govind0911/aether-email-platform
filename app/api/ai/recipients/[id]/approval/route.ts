import { json, withUser } from "@/lib/api";
import { setApproval } from "@/lib/ai/recipient";
import { writeAudit } from "@/lib/database/audit";
import { approvalSchema } from "@/lib/validation/ai";

export const POST = withUser(async ({ user, req, params, ip }) => {
  const body = approvalSchema.parse(await req.json().catch(() => ({})));
  const r = await setApproval(user.id, params.id ?? "", body.decision);
  await writeAudit({ userId: user.id, action: `ai.email_${body.decision}d`, entityType: "CampaignRecipient", entityId: r.id, ip });
  return json({ id: r.id, status: r.status, approvedAt: r.approvedAt });
});
