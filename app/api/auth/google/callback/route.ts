import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, cookieOptions, createSessionToken } from "@/lib/auth/session";
import { writeAudit } from "@/lib/database/audit";
import { upsertGoogleUser } from "@/lib/database/users";
import { allowedEmails, getEnv } from "@/lib/env";
import { connectErrorQuery, connectPage, handleConnectCallback } from "@/lib/google/connect";
import { OAUTH_STATE_COOKIE, completeLogin, openFlowState } from "@/lib/google/oauth";
import { clientIp, rateLimit } from "@/lib/security/rate-limit";

function back(error: string) {
  const res = NextResponse.redirect(new URL(`/login?error=${error}`, getEnv().APP_URL));
  res.cookies.delete(OAUTH_STATE_COOKIE);
  return res;
}

export async function GET(req: Request) {
  const ip = clientIp(req);
  const rl = await rateLimit(`auth-callback:${ip}`, 20, 60);
  if (!rl.allowed) return back("rate_limited");

  const url = new URL(req.url);
  const cookieHeader = req.headers.get("cookie") ?? "";
  const sealed = cookieHeader.split(/;\s*/).find((c) => c.startsWith(`${OAUTH_STATE_COOKIE}=`))?.slice(OAUTH_STATE_COOKIE.length + 1);
  const flow = await openFlowState(sealed);

  if (url.searchParams.get("error")) {
    if (flow && flow.purpose !== "login") {
      const res = NextResponse.redirect(new URL(connectPage(flow.purpose, connectErrorQuery(flow.purpose, "access_denied")), getEnv().APP_URL));
      res.cookies.delete(OAUTH_STATE_COOKIE);
      return res;
    }
    return back("access_denied");
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || !flow || flow.state !== state) return back("invalid_state");
  if (flow.purpose !== "login") return handleConnectCallback(req, { ...flow, purpose: flow.purpose }, code, ip);

  try {
    const profile = await completeLogin(code, flow.verifier);
    const allow = allowedEmails();
    console.log("[auth-debug] allow-list status:", allow === null ? "ALLOW_ALL" : `RESTRICTED (${allow.length} entries)`);
    if (allow && !allow.includes(profile.email)) {
      await writeAudit({ action: "auth.login_denied", metadata: { email: profile.email }, ip });
      return back("not_allowed");
    }
    const user = await upsertGoogleUser(profile);
    await writeAudit({ userId: user.id, action: "auth.login", entityType: "User", entityId: user.id, ip });
    const res = NextResponse.redirect(new URL("/", getEnv().APP_URL));
    res.cookies.delete(OAUTH_STATE_COOKIE);
    res.cookies.set(SESSION_COOKIE, await createSessionToken(user.id), cookieOptions(SESSION_TTL_SECONDS));
    return res;
  } catch (err) {
    console.error("[auth] login failed:", (err as Error).message);
    await writeAudit({ action: "auth.login_failed", metadata: { reason: (err as Error).message.slice(0, 200) }, ip });
    return back("login_failed");
  }
}
