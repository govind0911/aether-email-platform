import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";
import { writeAudit } from "@/lib/database/audit";
import { getEnv } from "@/lib/env";
import { checkSameOrigin } from "@/lib/security/csrf";
import { clientIp } from "@/lib/security/rate-limit";

export async function POST(req: Request) {
  const csrf = checkSameOrigin(req);
  if (csrf) return NextResponse.json({ error: csrf }, { status: 403 });

  const cookieHeader = req.headers.get("cookie") ?? "";
  const token = cookieHeader.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  const userId = await verifySessionToken(token);
  if (userId) await writeAudit({ userId, action: "auth.logout", entityType: "User", entityId: userId, ip: clientIp(req) });

  const res = NextResponse.redirect(new URL("/login", getEnv().APP_URL), 303);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
