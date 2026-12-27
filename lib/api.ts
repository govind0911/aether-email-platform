import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";
import { getUserById } from "@/lib/database/users";
import { checkSameOrigin } from "@/lib/security/csrf";
import { clientIp, rateLimit } from "@/lib/security/rate-limit";

type User = NonNullable<Awaited<ReturnType<typeof getUserById>>>;
type Ctx = { user: User; req: Request; ip: string; params: Record<string, string> };

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

/**
 * Wraps an authenticated JSON API handler: same-origin check, session, per-user rate limit,
 * and uniform error responses. Handlers never see unauthenticated requests.
 */
export function withUser(handler: (ctx: Ctx) => Promise<Response>, opts: { limit?: number; windowSeconds?: number } = {}) {
  return async (req: Request, routeCtx?: { params?: Promise<Record<string, string>> }): Promise<Response> => {
    try {
      const csrf = checkSameOrigin(req);
      if (csrf) return json({ error: csrf }, 403);

      const userId = await verifySessionToken((await cookies()).get(SESSION_COOKIE)?.value);
      if (!userId) return json({ error: "Not signed in" }, 401);
      const user = await getUserById(userId);
      if (!user) return json({ error: "Not signed in" }, 401);

      // Two independent limits: a generous overall cap per user, and a per-route cap (so a strict route limit is never
      // consumed by traffic to other routes).
      const overall = await rateLimit(`api:all:${user.id}`, 600, 60);
      const route = `${req.method} ${new URL(req.url).pathname.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")}`;
      const rl = overall.allowed ? await rateLimit(`api:${user.id}:${route}`, opts.limit ?? 120, opts.windowSeconds ?? 60) : overall;
      if (!rl.allowed) {
        return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } });
      }
      return await handler({ user, req, ip: clientIp(req), params: (await routeCtx?.params) ?? {} });
    } catch (err) {
      if (err instanceof ApiError) return json({ error: err.message }, err.status);
      if (err instanceof ZodError) {
        return json({ error: "Invalid input", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, 400);
      }
      console.error("[api] unhandled error:", err);
      return json({ error: "Internal server error" }, 500);
    }
  };
}
