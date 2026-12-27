import { z } from "zod";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(emptyToUndefined, schema.optional());

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.preprocess(emptyToUndefined, z.url().default("http://localhost:3000")),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, {
    message: "ENCRYPTION_KEY must be 32 random bytes, base64 encoded (openssl rand -base64 32)",
  }),
  GOOGLE_CLIENT_ID: optional(z.string()),
  GOOGLE_CLIENT_SECRET: optional(z.string()),
  REDIS_URL: optional(z.string()),
  EMAIL_DAILY_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(2000).default(400)),
  ALLOWED_EMAILS: optional(z.string()),
  ALLOW_INSECURE_APP_URL: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).default("false")),
  UNSUBSCRIBE_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
  EMAIL_FOOTER_TEXT: optional(z.string().max(500)),
  EMAIL_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["mock", "gmail"]).default("mock")),
  OLLAMA_BASE_URL: z.preprocess(emptyToUndefined, z.url().default("http://localhost:11434")),
  OLLAMA_MODEL: z.preprocess(emptyToUndefined, z.string().default("llama3.2:3b")),
  OLLAMA_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(900000).default(180000)),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

/** Parses and memoizes process.env. Throws an error naming invalid variables, never their values. */
export function getEnv(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n- ${problems.join("\n- ")}`);
  }
  cached = parsed.data;
  return cached;
}

/** Test helper: forget the memoized environment. */
export function resetEnvCache() {
  cached = null;
}

export type SetupItem = {
  key: string;
  label: string;
  required: boolean;
  configured: boolean;
  hint: string;
};

/** Reports which credentials are configured. Safe for the UI: never returns values. */
export function getSetupStatus(source: Record<string, string | undefined> = process.env): SetupItem[] {
  const has = (k: string) => Boolean(source[k] && source[k]!.trim() !== "");
  const keyOk = (() => {
    try {
      return Buffer.from(source.ENCRYPTION_KEY ?? "", "base64").length === 32;
    } catch {
      return false;
    }
  })();
  return [
    { key: "DATABASE_URL", label: "PostgreSQL connection", required: true, configured: has("DATABASE_URL"), hint: "Connection string for the main database." },
    { key: "SESSION_SECRET", label: "Session secret", required: true, configured: (source.SESSION_SECRET ?? "").length >= 32, hint: "32+ random characters. openssl rand -base64 48" },
    { key: "ENCRYPTION_KEY", label: "Token encryption key", required: true, configured: keyOk, hint: "32 random bytes, base64. openssl rand -base64 32" },
    { key: "GOOGLE_CLIENT_ID", label: "Google OAuth client ID", required: true, configured: has("GOOGLE_CLIENT_ID"), hint: "Google Cloud Console > Credentials > OAuth client ID." },
    { key: "GOOGLE_CLIENT_SECRET", label: "Google OAuth client secret", required: true, configured: has("GOOGLE_CLIENT_SECRET"), hint: "From the same OAuth client." },
    { key: "REDIS_URL", label: "Redis", required: false, configured: has("REDIS_URL"), hint: "Required for background scheduling. Rate limiting falls back to memory without it." },
    { key: "OLLAMA_BASE_URL", label: "Ollama server", required: false, configured: has("OLLAMA_BASE_URL"), hint: "Defaults to http://localhost:11434. AI personalization needs a running Ollama with the model pulled (default llama3.2:3b)." },
  ];
}

export function isGoogleConfigured(source: Record<string, string | undefined> = process.env): boolean {
  return Boolean(source.GOOGLE_CLIENT_ID?.trim() && source.GOOGLE_CLIENT_SECRET?.trim());
}

/** Reads APP_URL directly so the setup screen works even when the rest of the environment is incomplete. */
export function googleRedirectUri(): string {
  const base = process.env.APP_URL?.trim() || "http://localhost:3000";
  return `${base.replace(/\/$/, "")}/api/auth/google/callback`;
}

/** Sign-in allow-list from ALLOWED_EMAILS (comma separated). null means anyone with a Google account may sign in. */
export function allowedEmails(source: Record<string, string | undefined> = process.env): string[] | null {
  const list = (source.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : null;
}

export function allowedEmailsStatus(): string {
  const emails = allowedEmails();
  return emails === null ? "ALLOW_ALL" : `RESTRICTED (${emails.length} entries)`;
}

/**
 * Every real email carries an unsubscribe link built from APP_URL. If that address is not public https, recipients could not use it.
 * Returns an explanation when real sending must be blocked, otherwise null.
 */
export function appUrlProblemForRealSending(appUrl: string): string | null {
  const explain = `Real sending is blocked: APP_URL (${appUrl}) is not a public https address, so the unsubscribe links in your emails would not work for recipients. Deploy with a public https APP_URL (see the README), or set ALLOW_INSECURE_APP_URL=true only for tests with your own addresses.`;
  let url: URL;
  try { url = new URL(appUrl); } catch { return explain; }
  if (url.protocol !== "https:") return explain;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const privateV4 = /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1" || host.startsWith("fc") && host.includes(":") || host.startsWith("fd") && host.includes(":") || privateV4) return explain;
  return null;
}
