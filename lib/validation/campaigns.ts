import { z } from "zod";
import { isValidTimezone } from "@/lib/database/users";

const minute = z.number().int();
export const scheduleSchema = z.object({
  timezone: z.string().refine(isValidTimezone, "Unknown timezone"),
  sendDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).transform((d) => [...new Set(d)].sort()),
  windowStartMinute: minute.min(0).max(1439),
  windowEndMinute: minute.min(1).max(1440),
  intervalSeconds: z.number().int().min(20).max(86400),
  maxPerDay: z.number().int().min(1).max(2000),
  maxAttempts: z.number().int().min(1).max(10),
  startAt: z.coerce.date().nullable(),
});

const base = z.object({
  name: z.string().trim().min(1).max(120),
  sourceId: z.uuid().nullable(),
  gmailConnectionId: z.uuid().nullable(),
  categories: z.array(z.string().trim().min(1).max(60)).min(1).max(50),
  categoryTemplates: z.record(z.string(), z.array(z.uuid()).max(10)),
});

export const createCampaignSchema = base.partial({ sourceId: true, gmailConnectionId: true, categoryTemplates: true }).extend({ schedule: scheduleSchema.partial().optional() });
export const updateCampaignSchema = base.partial().extend({ schedule: scheduleSchema.partial().optional() });
export const recipientsSchema = z.object({ leadIds: z.array(z.uuid()).min(1).max(1000).optional() });
export const generateBatchSchema = z.object({ limit: z.number().int().min(1).max(10).default(3) });
export const excludeSchema = z.object({ recipientIds: z.array(z.uuid()).min(1).max(1000) });
