import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";

/** Page-level gate. API routes enforce their own auth, so they are excluded in the matcher. */
export async function proxy(req: NextRequest) {
  const userId = await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (userId) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", req.url));
}

export const config = {
  matcher: ["/((?!api|login|unsubscribe|_next|favicon.ico|.*\\..*).*)"],
};
