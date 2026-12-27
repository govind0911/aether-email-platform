import { z } from "zod";

export const LEAD_STATUSES = ["PENDING", "REVIEWED", "APPROVED", "CONTACTED", "REPLIED", "UNSUBSCRIBED", "SUPPRESSED", "INVALID"] as const;
export const SORT_FIELDS = ["createdAt", "name", "email", "company", "category", "status"] as const;

const text = (max: number) => z.string().trim().max(max).nullish();

/** Fields a user may edit. Email is the contact's identity and cannot be changed after creation. */
export const editableFields = {
  name: text(200), company: text(200), website: text(500), contentType: text(200), industry: text(200),
  socialUrl: text(500), notes: text(5000), category: text(60),
};

export const updateContactSchema = z.object({
  ...editableFields,
  status: z.enum(["PENDING", "REVIEWED", "APPROVED", "INVALID", "SUPPRESSED"]).optional(),
  excluded: z.boolean().optional(),
});

export const createContactSchema = z.object({ email: z.string().trim().min(3).max(254), ...editableFields });

export const bulkSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
  action: z.enum(["review", "approve", "pending", "exclude", "include"]),
});

const emptyToUndef = (v: unknown) => (v === "" || v === null ? undefined : v);
export const listQuerySchema = z.object({
  q: z.preprocess(emptyToUndef, z.string().trim().max(200).optional()),
  category: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
  status: z.preprocess(emptyToUndef, z.enum(LEAD_STATUSES).optional()),
  sourceId: z.preprocess(emptyToUndef, z.union([z.uuid(), z.literal("manual")]).optional()),
  campaignId: z.preprocess(emptyToUndef, z.uuid().optional()),
  removed: z.preprocess(emptyToUndef, z.enum(["hide", "show", "only"]).default("hide")),
  excluded: z.preprocess(emptyToUndef, z.enum(["any", "yes", "no"]).default("any")),
  page: z.preprocess(emptyToUndef, z.coerce.number().int().min(1).max(100000).default(1)),
  pageSize: z.preprocess(emptyToUndef, z.coerce.number().int().min(5).max(100).default(25)),
  sort: z.preprocess(emptyToUndef, z.enum(SORT_FIELDS).default("createdAt")),
  dir: z.preprocess(emptyToUndef, z.enum(["asc", "desc"]).default("desc")),
});
export type LeadQuery = z.infer<typeof listQuerySchema>;
