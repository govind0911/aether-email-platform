import { getEnv } from "@/lib/env";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Defence in depth on top of SameSite=Lax cookies: state-changing requests must come from our own origin.
 * Returns an error message when the request should be rejected, otherwise null.
 */
export function checkSameOrigin(req: Request): string | null {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return null;
  const expected = new URL(getEnv().APP_URL).origin;
  const origin = req.headers.get("origin");
  if (origin) return origin === expected ? null : "Cross-origin request rejected";
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite === "same-origin" || fetchSite === "none") return null;
  return "Missing Origin header";
}
