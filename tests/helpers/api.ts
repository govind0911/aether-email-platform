import { createSessionToken } from "@/lib/auth/session";
import { prisma } from "@/lib/database/prisma";
import { upsertGoogleUser } from "@/lib/database/users";
import { resetRateLimitMemory } from "@/lib/security/rate-limit";

/** Shared across API test files: `vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock)` */
export const state = { session: undefined as string | undefined };
export const nextHeadersMock = {
  cookies: async () => ({ get: (n: string) => (n === "aether_session" && state.session ? { value: state.session } : undefined) }),
};

export const ORIGIN = "http://localhost:3000";

export async function wipe() {
  if (!process.env.DATABASE_URL?.endsWith("_test")) throw new Error("Refusing to wipe a non-test database");
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  resetRateLimitMemory();
  state.session = undefined;
}

export async function makeUser(name: string) {
  const user = await upsertGoogleUser({ sub: `s-${name}`, email: `${name}@example.com`, name });
  return { user, token: await createSessionToken(user.id) };
}
export const as = (a: { token: string }) => { state.session = a.token; };
export const signOut = () => { state.session = undefined; };

type Handler = (r: Request, c?: any) => Promise<Response>;
export function call(handler: Handler, body?: unknown, opts: { id?: string; method?: string; origin?: string | null; query?: string } = {}) {
  const method = opts.method ?? (body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (method !== "GET" && opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return handler(
    new Request(`http://localhost:3000/api/x${opts.query ? `?${opts.query}` : ""}`, { method, headers, body: body === undefined || method === "GET" ? undefined : JSON.stringify(body) }),
    { params: Promise.resolve({ id: opts.id ?? "" }) },
  );
}
