import { json, withUser } from "@/lib/api";
import { generateForRecipient } from "@/lib/ai/recipient";
import { generateSchema } from "@/lib/validation/ai";

export const POST = withUser(async ({ user, req, params }) => {
  const body = generateSchema.parse(await req.json().catch(() => ({})));
  const { reused, recipient } = await generateForRecipient(user.id, params.id ?? "", body);
  return json({ reused, id: recipient.id, status: recipient.status, generatedSubject: recipient.generatedSubject, generatedBody: recipient.generatedBody, personalizationSummary: recipient.personalizationSummary, warnings: recipient.warnings });
}, { limit: 20 });
