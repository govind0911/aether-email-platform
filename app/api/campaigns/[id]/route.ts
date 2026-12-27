import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { campaignStats, deleteCampaign, requireCampaign, updateCampaign } from "@/lib/database/campaigns";
import { updateCampaignSchema } from "@/lib/validation/campaigns";

export const GET = withUser(async ({ user, params }) => {
  const c = await requireCampaign(user.id, params.id ?? "");
  return json({ campaign: c, stats: await campaignStats(user.id, c.id) });
});

export const PATCH = withUser(async ({ user, req, params, ip }) => {
  const body = updateCampaignSchema.parse(await req.json().catch(() => ({})));
  const c = await updateCampaign(user.id, params.id ?? "", body);
  await writeAudit({ userId: user.id, action: "campaigns.updated", entityType: "Campaign", entityId: c.id, metadata: { fields: Object.keys(body) }, ip });
  return json(c);
});

export const DELETE = withUser(async ({ user, params, ip }) => {
  await deleteCampaign(user.id, params.id ?? "");
  await writeAudit({ userId: user.id, action: "campaigns.deleted", entityType: "Campaign", entityId: params.id, ip });
  return json({ deleted: true });
});
