import { z } from "zod";
import { json, withUser } from "@/lib/api";
import { writeAudit } from "@/lib/database/audit";
import { isValidTimezone, updateTimezone } from "@/lib/database/users";

const patchSchema = z.object({
  timezone: z.string().min(1).max(64).refine(isValidTimezone, "Unknown timezone"),
});

export const PATCH = withUser(async ({ user, req, ip }) => {
  const body = patchSchema.parse(await req.json().catch(() => ({})));
  const updated = await updateTimezone(user.id, body.timezone);
  await writeAudit({ userId: user.id, action: "settings.timezone_updated", entityType: "User", entityId: user.id, metadata: { from: user.timezone, to: body.timezone }, ip });
  return json({ timezone: updated.timezone });
});
