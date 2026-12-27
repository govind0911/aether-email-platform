import { ApiError, json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { addRecipients, approveAll, controlCampaign, excludeRecipients, generateBatch, launchCampaign } from "@/lib/database/campaigns";
import { excludeSchema, generateBatchSchema, recipientsSchema } from "@/lib/validation/campaigns";

/** POST /api/campaigns/[id]/{recipients|exclude|generate|approve-all|launch|pause|resume|cancel} */
export const POST = withUser(async ({ user, req, params, ip }) => {
  const id = params.id ?? "";
  const body = await req.json().catch(() => ({}));
  const audit = (action: string, metadata: object = {}) => writeAudit({ userId: user.id, action: `campaigns.${action}`, entityType: "Campaign", entityId: id, metadata, ip });

  switch (params.action) {
    case "recipients": return json(await addRecipients(user.id, id, recipientsSchema.parse(body).leadIds));
    case "exclude": return json(await excludeRecipients(user.id, id, excludeSchema.parse(body).recipientIds));
    case "generate": return json(await generateBatch(user.id, id, generateBatchSchema.parse(body).limit));
    case "approve-all": { const r = await approveAll(user.id, id); await audit("approve_all", { approved: r.approved }); return json(r); }
    case "launch": { const r = await launchCampaign(user.id, id); await audit("launched", { queued: r.queued }); return json(r); }
    case "pause": case "resume": case "cancel": {
      const c = await controlCampaign(user.id, id, params.action);
      await audit(params.action);
      return json({ id: c.id, status: c.status });
    }
    default: throw new ApiError(404, "Unknown action");
  }
}, { limit: 60 });
