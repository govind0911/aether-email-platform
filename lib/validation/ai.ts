import { z } from "zod";

export const previewAiSchema = z.object({ templateId: z.uuid(), leadId: z.uuid().optional(), extraInstructions: z.string().max(1000).nullish(), websiteNotes: z.string().max(2000).nullish() });
export const generateSchema = z.object({ force: z.boolean().default(false), extraInstructions: z.string().max(1000).nullish() });
export const editSchema = z.object({ subject: z.string().max(200), body: z.string().max(5000) });
export const approvalSchema = z.object({ decision: z.enum(["approve", "reject"]) });
