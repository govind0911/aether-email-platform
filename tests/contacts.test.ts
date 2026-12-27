import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);

import { POST as bulk } from "@/app/api/contacts/bulk/route";
import { GET as getOne, PATCH } from "@/app/api/contacts/[id]/route";
import { GET as list, POST as createContact } from "@/app/api/contacts/route";
import { prisma } from "@/lib/database/prisma";
import { as, call, makeUser, signOut, wipe } from "./helpers/api";

beforeEach(wipe);
afterAll(async () => { await wipe(); await prisma.$disconnect(); });

const lead = (userId: string, email: string, over: Record<string, unknown> = {}) => prisma.lead.create({ data: { userId, email, ...over } });
const json = async (r: Response) => r.json();

describe("authentication", () => {
  it("requires a session and a same-origin origin", async () => {
    const a = await makeUser("a");
    expect((await call(list)).status).toBe(401);
    expect((await call(createContact, { email: "x@y.co" })).status).toBe(401);
    as(a);
    expect((await call(createContact, { email: "x@y.co" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await call(bulk, { ids: [], action: "approve" })).status).toBe(400);
    signOut();
    expect((await call(getOne, undefined, { id: "00000000-0000-4000-8000-000000000000" })).status).toBe(401);
  });
});

describe("listing, search, filters and pagination", () => {
  async function seed() {
    const a = await makeUser("a");
    const b = await makeUser("b");
    const src = await prisma.sheetSource.create({ data: { userId: a.user.id, connectionId: (await prisma.googleConnection.create({ data: { userId: a.user.id, googleAccountId: "g", email: "a@example.com", scopes: [], encryptedRefreshToken: "x" } })).id, spreadsheetId: "s", spreadsheetName: "Sheet", worksheetTitle: "W" } });
    for (let i = 0; i < 30; i++) await lead(a.user.id, `user${String(i).padStart(2, "0")}@x.com`, { name: `Person ${String(i).padStart(2, "0")}`, company: i % 2 ? "Acme" : "Beta", category: i % 3 ? "Fashion" : "Fitness", sourceId: src.id });
    await lead(a.user.id, "manual@x.com", { name: "Manual Mary", status: "APPROVED" });
    await lead(a.user.id, "gone@x.com", { name: "Gone", removedFromSourceAt: new Date(), sourceId: src.id });
    await lead(a.user.id, "skip@x.com", { name: "Skipped", excluded: true });
    await lead(b.user.id, "other@x.com", { name: "Person Other", company: "Acme", category: "Fashion" });
    return { a, b, src };
  }

  it("paginates, sorts and never leaks another user's contacts", async () => {
    const { a } = await seed();
    as(a);
    const p1 = await json(await call(list, undefined, { query: "pageSize=10&sort=email&dir=asc" }));
    expect(p1).toMatchObject({ total: 32, page: 1, pageSize: 10, pages: 4 });
    expect(p1.items.map((l: { email: string }) => l.email)).toEqual(["manual@x.com", "skip@x.com", ...Array.from({ length: 8 }, (_, i) => `user0${i}@x.com`)]);
    const p4 = await json(await call(list, undefined, { query: "pageSize=10&page=4&sort=email&dir=asc" }));
    expect(p4.items).toHaveLength(2);
    expect(JSON.stringify(p1)).not.toContain("other@x.com");
  });
  it("searches name, email and company case-insensitively", async () => {
    const { a } = await seed();
    as(a);
    const t = async (q: string) => (await json(await call(list, undefined, { query: `q=${encodeURIComponent(q)}` }))).total;
    expect(await t("PERSON 07")).toBe(1);
    expect(await t("user12@")).toBe(1);
    expect(await t("acme")).toBe(15);
    expect(await t("mary")).toBe(1);
    expect(await t("%")).toBe(0);
    expect(await t("user_1")).toBe(0);
    expect(await t("user1")).toBe(10);
    expect(await t("nothing-matches")).toBe(0);
  });
  it("filters by category, status, source, removed and excluded", async () => {
    const { a, src } = await seed();
    as(a);
    const t = async (qs: string) => (await json(await call(list, undefined, { query: qs }))).total;
    expect(await t("category=fitness")).toBe(10);
    expect(await t("category=__none")).toBe(2);
    expect(await t("status=APPROVED")).toBe(1);
    expect(await t("sourceId=manual")).toBe(2);
    expect(await t(`sourceId=${src.id}`)).toBe(30);
    expect(await t(`sourceId=${src.id}&removed=show`)).toBe(31);
    expect(await t("removed=only")).toBe(1);
    expect(await t("excluded=yes")).toBe(1);
    expect(await t("excluded=no")).toBe(31);
  });
  it("filters by campaign and validates query parameters", async () => {
    const { a } = await seed();
    const l = await prisma.lead.findFirstOrThrow({ where: { email: "manual@x.com" } });
    const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C" } });
    await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: l.id } });
    as(a);
    expect((await json(await call(list, undefined, { query: `campaignId=${campaign.id}` }))).items.map((x: { email: string }) => x.email)).toEqual(["manual@x.com"]);
    expect((await call(list, undefined, { query: "status=BOGUS" })).status).toBe(400);
    expect((await call(list, undefined, { query: "pageSize=5000" })).status).toBe(400);
  });
});

describe("editing", () => {
  it("edits fields, normalizes category, clears blanks and never changes the email", async () => {
    const a = await makeUser("a");
    const l = await lead(a.user.id, "e@x.com", { name: "Old", notes: "keep" });
    as(a);
    const res = await json(await call(PATCH, { name: "New", company: "  Acme ", category: "TRAVEL", notes: "", email: "hijack@x.com" }, { id: l.id, method: "PATCH" }));
    expect(res).toMatchObject({ email: "e@x.com", name: "New", company: "Acme", category: "Travel", notes: null });
  });
  it("hides other users' contacts", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    const l = await lead(b.user.id, "b@x.com");
    as(a);
    expect((await call(getOne, undefined, { id: l.id })).status).toBe(404);
    expect((await call(PATCH, { name: "x" }, { id: l.id, method: "PATCH" })).status).toBe(404);
    expect((await call(PATCH, { name: "x" }, { id: "not-a-uuid", method: "PATCH" })).status).toBe(404);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).name).toBeNull();
  });
  it("enforces status rules", async () => {
    const a = await makeUser("a");
    const ok = await lead(a.user.id, "ok@x.com");
    const bad = await lead(a.user.id, "not-an-email", { status: "INVALID" });
    const sup = await lead(a.user.id, "sup@x.com");
    await prisma.suppression.create({ data: { userId: a.user.id, email: "sup@x.com", reason: "BOUNCED" } });
    const locked = await lead(a.user.id, "unsub@x.com", { status: "UNSUBSCRIBED" });
    as(a);
    const patch = (id: string, body: object) => call(PATCH, body, { id, method: "PATCH" });
    expect((await patch(ok.id, { status: "APPROVED" })).status).toBe(200);
    expect((await patch(bad.id, { status: "APPROVED" })).status).toBe(409);
    expect((await patch(sup.id, { status: "APPROVED" })).status).toBe(409);
    expect((await patch(locked.id, { status: "APPROVED" })).status).toBe(409);
    expect((await patch(locked.id, { excluded: true })).status).toBe(200);
    expect((await patch(ok.id, { status: "CONTACTED" })).status).toBe(400);
  });
  it("manual suppression is permanent and covers every contact with that address", async () => {
    const a = await makeUser("a");
    const l1 = await lead(a.user.id, "dup@x.com");
    await lead(a.user.id, "dup@x.com", { sourceId: (await prisma.sheetSource.create({ data: { userId: a.user.id, connectionId: (await prisma.googleConnection.create({ data: { userId: a.user.id, googleAccountId: "g", email: "a@example.com", scopes: [], encryptedRefreshToken: "x" } })).id, spreadsheetId: "s", spreadsheetName: "S", worksheetTitle: "W" } })).id });
    as(a);
    expect((await call(PATCH, { status: "SUPPRESSED" }, { id: l1.id, method: "PATCH" })).status).toBe(200);
    expect(await prisma.suppression.count({ where: { userId: a.user.id, email: "dup@x.com", reason: "MANUAL" } })).toBe(1);
    expect((await prisma.lead.findMany({ where: { email: "dup@x.com" } })).map((l) => l.status)).toEqual(["SUPPRESSED", "SUPPRESSED"]);
    expect((await call(PATCH, { status: "PENDING" }, { id: l1.id, method: "PATCH" })).status).toBe(409);
  });
});

describe("manual contacts", () => {
  it("creates contacts, prevents duplicates and respects suppression", async () => {
    const a = await makeUser("a");
    await prisma.suppression.create({ data: { userId: a.user.id, email: "old@x.com", reason: "UNSUBSCRIBED" } });
    as(a);
    const created = await call(createContact, { email: " New@X.com ", name: "N", contentType: "fitness" });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({ email: "new@x.com", status: "PENDING", category: "Fitness", source: null });
    expect((await call(createContact, { email: "NEW@x.com" })).status).toBe(409);
    expect((await call(createContact, { email: "not an email" })).status).toBe(400);
    expect((await json(await call(createContact, { email: "old@x.com" }))).status).toBe("UNSUBSCRIBED");
  });
  it("allows the same address as a sheet contact and for different users", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    await lead(a.user.id, "same@x.com", { sourceId: null });
    as(b);
    expect((await call(createContact, { email: "same@x.com" })).status).toBe(201);
  });
});

describe("bulk actions", () => {
  it("applies actions only to the user's own, eligible contacts", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    const good = await lead(a.user.id, "good@x.com");
    const bad = await lead(a.user.id, "bad", { status: "INVALID" });
    const unsub = await lead(a.user.id, "u@x.com", { status: "UNSUBSCRIBED" });
    const foreign = await lead(b.user.id, "f@x.com");
    as(a);
    const r = await json(await call(bulk, { ids: [good.id, bad.id, unsub.id, foreign.id], action: "approve" }));
    expect(r.updated).toBe(1);
    expect(r.notFound).toBe(1);
    expect(r.skipped).toHaveLength(2);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe("PENDING");

    expect(await json(await call(bulk, { ids: [good.id, foreign.id], action: "exclude" }))).toMatchObject({ updated: 1, notFound: 1 });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: foreign.id } })).excluded).toBe(false);
    await call(bulk, { ids: [good.id], action: "include" });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: good.id } })).excluded).toBe(false);
    expect((await call(bulk, { ids: ["nope"], action: "approve" })).status).toBe(400);
    expect((await call(bulk, { ids: Array.from({ length: 501 }, () => good.id), action: "approve" })).status).toBe(400);
  });
});
