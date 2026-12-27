/**
 * How a failed send should be handled:
 * TEMPORARY retry later with backoff. QUOTA stop for the day (never hammer). AUTH the Google connection needs attention.
 * PERMANENT this message can never succeed (bad recipient or content): do not retry.
 * AMBIGUOUS the connection broke or timed out after the request may have reached Gmail, so the message MAY have been sent.
 *   It is never retried automatically (that could email the person twice); it is marked failed for manual reconciliation.
 */
export type SendErrorKind = "TEMPORARY" | "QUOTA" | "AUTH" | "PERMANENT" | "AMBIGUOUS";

export class EmailSendError extends Error {
  constructor(public kind: SendErrorKind, message: string, public retryAfterMs?: number) {
    super(message);
  }
}

type GoogleLikeError = { code?: number | string; status?: number; message?: string; errors?: { reason?: string }[]; response?: { status?: number; headers?: Record<string, string>; data?: { error?: { errors?: { reason?: string }[]; message?: string; status?: string } | string } } };

// Errors that prove the request never reached Gmail (so a retry cannot duplicate the email).
const NEVER_SENT = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i;

export function classifyGmailError(err: unknown): EmailSendError {
  if (err instanceof EmailSendError) return err;
  const e = err as GoogleLikeError;
  const status = Number(e.response?.status ?? e.status ?? (typeof e.code === "number" ? e.code : NaN));
  const data = e.response?.data;
  const reasons = [...(e.errors ?? []), ...(typeof data === "object" && data?.error && typeof data.error === "object" ? (data.error.errors ?? []) : [])].map((x) => x.reason ?? "");
  const text = `${e.message ?? ""} ${typeof data?.error === "string" ? data.error : ""}`;
  const retryAfter = Number(e.response?.headers?.["retry-after"]);
  const retryMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined;

  if (/invalid_grant|invalid_client|unauthorized_client/i.test(text) || status === 401) return new EmailSendError("AUTH", "Google access was revoked or expired. Reconnect Gmail.");
  if (reasons.some((r) => /insufficientPermissions|forbidden/i.test(r)) || /insufficient (authentication )?scopes?/i.test(text)) return new EmailSendError("AUTH", "Gmail sending permission is missing. Reconnect Gmail and allow sending.");
  if (reasons.some((r) => /dailyLimitExceeded|userRateLimitExceeded|rateLimitExceeded|quotaExceeded/i.test(r)) || /daily user sending (quota|limit)|sending limit|quota exceeded/i.test(text)) {
    return new EmailSendError("QUOTA", "Gmail sending limit reached. Sending resumes in the next window.", retryMs);
  }
  if (status === 429) return new EmailSendError("TEMPORARY", "Gmail asked us to slow down.", retryMs);
  if (status >= 500) return new EmailSendError("TEMPORARY", `Temporary Gmail error (${status}): ${(e.message ?? "unknown").slice(0, 150)}`, retryMs);
  if (status === 400 || status === 404 || /invalid to header|invalid recipient|invalid argument/i.test(text)) return new EmailSendError("PERMANENT", `Gmail rejected the message: ${(e.message ?? "bad request").slice(0, 200)}`);
  if (status === 403) return new EmailSendError("AUTH", "Gmail refused the request. Reconnect Gmail and allow sending.");
  // No HTTP answer at all.
  if (NEVER_SENT.test(text) || NEVER_SENT.test(String(e.code ?? ""))) return new EmailSendError("TEMPORARY", `Could not reach Gmail: ${(e.message ?? "network error").slice(0, 150)}`);
  return new EmailSendError("AMBIGUOUS", `Connection problem while sending (${(e.message ?? "unknown error").slice(0, 150)}).`);
}

/** 60s, 2m, 4m, ... capped at 1 hour. `attempt` is the number of attempts already made (1 after the first failure). */
export function backoffMs(attempt: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);
}
