import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { cookieOptions } from "@/lib/auth/session";
import { isGoogleConfigured, getEnv } from "@/lib/env";
import { OAUTH_STATE_COOKIE, buildLoginUrl, sealFlowState } from "@/lib/google/oauth";
import { clientIp, rateLimit } from "@/lib/security/rate-limit";

export async function GET(req: Request) {
  const base = getEnv().APP_URL;
  if (!isGoogleConfigured()) return NextResponse.redirect(new URL("/login?error=not_configured", base));

  const rl = await rateLimit(`auth-login:${clientIp(req)}`, 20, 60);
  if (!rl.allowed) return NextResponse.redirect(new URL("/login?error=rate_limited", base));

  const state = randomBytes(24).toString("base64url");
  const { url, verifier } = await buildLoginUrl(state);
  const res = NextResponse.redirect(url);
  res.cookies.set(OAUTH_STATE_COOKIE, await sealFlowState({ state, verifier, purpose: "login" }), cookieOptions(600));
  return res;
}
