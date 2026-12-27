import { z } from "zod";

const opt = (max: number) => z.string().max(max).nullish();
export const templateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  category: z.string().trim().min(1).max(60),
  subject: z.string().max(200),
  body: z.string().max(5000),
  tone: z.string().trim().max(40).nullish(),
  aiInstructions: opt(2000),
  personalizationRules: opt(2000),
  isActive: z.boolean().default(true),
});
export const templatePatchSchema = templateSchema.partial();
export const previewSchema = z.object({ subject: z.string().max(200), body: z.string().max(5000), leadId: z.uuid().optional() });
