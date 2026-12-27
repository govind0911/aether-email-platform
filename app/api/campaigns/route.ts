import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { createCampaign, listCampaigns } from "@/lib/database/campaigns";
import { createCampaignSchema } from "@/lib/validation/campaigns";

export const GET = withUser(async ({ user }) => json({ items: await listCampaigns(user.id) }));

export const POST = withUser(async ({ user, req, ip }) => {
  const body = createCampaignSchema.parse(await req.json().catch(() => ({})));
  const c = await createCampaign(user.id, body);
  await writeAudit({ userId: user.id, action: "campaigns.created", entityType: "Campaign", entityId: c.id, ip });
  return json(c, 201);
});
