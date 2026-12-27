import { NextResponse } from "next/server";
import { getSessionUserId } from "@/lib/auth/session";
import { getUserById } from "@/lib/database/users";
import { getEnv, isGoogleConfigured } from "@/lib/env";
import { connectErrorQuery, connectPage, startConnect } from "@/lib/google/connect";
import { clientIp, rateLimit } from "@/lib/security/rate-limit";

/** GET /api/google/connect?purpose=sheets|gmail|gmail_read (gmail requests only the send scope; gmail_read is requested separately, only for reply detection). */
export async function GET(req: Request) {
  const base = getEnv().APP_URL;
  const userId = await getSessionUserId(req);
  const user = userId ? await getUserById(userId) : null;
  if (!user) return NextResponse.redirect(new URL("/login", base));

  const purpose = new URL(req.url).searchParams.get("purpose");
  if (purpose !== "sheets" && purpose !== "gmail" && purpose !== "gmail_read") return NextResponse.redirect(new URL("/sheets?error=bad_purpose", base));
  const fail = (code: string) => NextResponse.redirect(new URL(connectPage(purpose, connectErrorQuery(purpose, code)), base));
  if (!isGoogleConfigured()) return fail("not_configured");
  const rl = await rateLimit(`google-connect:${user.id}:${clientIp(req)}`, 10, 60);
  if (!rl.allowed) return fail("rate_limited");
  return startConnect(purpose, user.id, user.email);
}
