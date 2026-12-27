import { ApiError, json, withUser } from "@/lib/api";
import { AiError } from "@/lib/ai/ollama";
import { baseEmail, personalizeEmail } from "@/lib/ai/personalize";
import { getChat } from "@/lib/ai/provider";
import { getOwnedLead } from "@/lib/database/leads";
import { getOwnedTemplate } from "@/lib/database/templates";
import { SAMPLE_LEAD } from "@/lib/templates/render";
import { previewAiSchema } from "@/lib/validation/ai";

/** Generates an email for review without saving anything. Saved emails belong to campaign recipients. */
export const POST = withUser(async ({ user, req }) => {
  const body = previewAiSchema.parse(await req.json().catch(() => ({})));
  const template = await getOwnedTemplate(user.id, body.templateId);
  if (!template) throw new ApiError(404, "Template not found");
  let lead: Record<string, unknown> = SAMPLE_LEAD;
  if (body.leadId) {
    const found = await getOwnedLead(user.id, body.leadId);
    if (!found) throw new ApiError(404, "Contact not found");
    lead = found;
  }
  const ctx = { lead, template, extraInstructions: body.extraInstructions, websiteNotes: body.websiteNotes };
  try {
    const result = await personalizeEmail(ctx, getChat());
    return json({ ...result, base: baseEmail(ctx), usedSample: !body.leadId });
  } catch (err) {
    if (err instanceof AiError) throw new ApiError(503, err.message);
    throw err;
  }
}, { limit: 10 });
