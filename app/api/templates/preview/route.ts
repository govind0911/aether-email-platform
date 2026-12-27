import { ApiError, json, withUser } from "@/lib/api";
import { getOwnedLead } from "@/lib/database/leads";
import { SAMPLE_LEAD, leadVariables, renderTemplate, validateTemplate } from "@/lib/templates/render";
import { previewSchema } from "@/lib/validation/templates";

/** Renders unsaved template text against a contact (or sample data). Nothing is stored. */
export const POST = withUser(async ({ user, req }) => {
  const body = previewSchema.parse(await req.json().catch(() => ({})));
  let lead = SAMPLE_LEAD;
  if (body.leadId) {
    const found = await getOwnedLead(user.id, body.leadId);
    if (!found) throw new ApiError(404, "Contact not found");
    lead = found;
  }
  const values = leadVariables(lead);
  const subject = renderTemplate(body.subject, values);
  const text = renderTemplate(body.body, values);
  const check = validateTemplate({ name: "preview", category: "preview", subject: body.subject, body: body.body });
  return json({ subject: subject.text, body: text.text, missing: [...new Set([...subject.missing, ...text.missing])], usedSample: !body.leadId, errors: check.errors, warnings: check.warnings });
}, { limit: 60 });
