import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);

import { json, withUser } from "@/lib/api";
import { prisma } from "@/lib/database/prisma";
import { as, makeUser, wipe } from "./helpers/api";

beforeEach(wipe);
afterAll(async () => { await wipe(); await prisma.$disconnect(); });

const strict = withUser(async () => json({ ok: true }), { limit: 3 });
const normal = withUser(async () => json({ ok: true }));
const hit = (h: (r: Request) => Promise<Response>, path: string, method = "GET") =>
  h(new Request(`http://localhost:3000${path}`, { method, headers: { origin: "http://localhost:3000" } })).then((r) => r.status);

describe("per-route API rate limits", () => {
  it("a strict route limit is enforced on that route only", async () => {
    as(await makeUser("a"));
    expect([await hit(strict, "/api/email/test"), await hit(strict, "/api/email/test"), await hit(strict, "/api/email/test")]).toEqual([200, 200, 200]);
    expect(await hit(strict, "/api/email/test")).toBe(429);
  });
  it("traffic to other routes does not consume a strict route's allowance (regression)", async () => {
    as(await makeUser("a"));
    for (let i = 0; i < 40; i++) expect(await hit(normal, `/api/contacts?page=${i}`)).toBe(200);
    expect(await hit(strict, "/api/email/test")).toBe(200);
    expect(await hit(strict, "/api/email/test")).toBe(200);
    expect(await hit(strict, "/api/email/test")).toBe(200);
    expect(await hit(strict, "/api/email/test")).toBe(429);
  });
  it("ids in the path share one bucket per route, and users are independent", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    as(a);
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
    const codes = [];
    for (const id of ids) codes.push(await hit(strict, `/api/campaigns/${id}/launch`, "POST"));
    expect(codes).toEqual([200, 200, 200, 429]);
    as(b);
    expect(await hit(strict, `/api/campaigns/${ids[0]}/launch`, "POST")).toBe(200);
  });
  it("sends Retry-After when limited", async () => {
    as(await makeUser("a"));
    for (let i = 0; i < 3; i++) await hit(strict, "/api/x");
    const res = await strict(new Request("http://localhost:3000/api/x", { headers: { origin: "http://localhost:3000" } }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
