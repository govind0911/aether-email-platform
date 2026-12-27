import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);

import { POST as duplicate } from "@/app/api/templates/[id]/duplicate/route";
import { DELETE, GET as getOne, PATCH } from "@/app/api/templates/[id]/route";
import { POST as preview } from "@/app/api/templates/preview/route";
import { GET as list, POST as create } from "@/app/api/templates/route";
import { prisma } from "@/lib/database/prisma";
import { templatesForCategory } from "@/lib/database/templates";
import { SAMPLE_LEAD, leadVariables, renderTemplate, validateTemplate } from "@/lib/templates/render";
import { as, call, makeUser, signOut, wipe } from "./helpers/api";

beforeEach(wipe);
afterAll(async () => { await wipe(); await prisma.$disconnect(); });

const good = { name: "Fashion intro", category: "fashion", subject: "Partnership with {{company|your brand}}", body: "Hi {{firstName|there}}, we help {{category}} creators grow. Reply to talk.", tone: "friendly" };
const json = (r: Response) => r.json();

describe("rendering", () => {
  it("substitutes variables case-insensitively, uses fallbacks and reports missing data", () => {
    const v = leadVariables({ name: " Ana  Lopez ", company: "Acme", category: "Fashion" });
    expect(renderTemplate("Hi {{ firstName }} ({{NAME}}) at {{company}}", v).text).toBe("Hi Ana (Ana Lopez) at Acme");
    expect(renderTemplate("Hi {{firstName|there}}", {}).text).toBe("Hi there");
    expect(renderTemplate("Site: {{website}} / {{industry}}", v)).toEqual({ text: "Site:  / ", missing: ["website", "industry"] });
  });
  it("never injects markup-like content as variables and ignores unknown names safely", () => {
    expect(renderTemplate("{{ bogus }}", { name: "x" })).toEqual({ text: "", missing: ["bogus"] });
    expect(renderTemplate("<b>{{name}}</b>", { name: "{{company}}" }).text).toBe("<b>{{company}}</b>");
  });
});

describe("validation", () => {
  it("accepts a good template and warns about weak ones", () => {
    expect(validateTemplate(good).errors).toEqual([]);
    expect(validateTemplate({ ...good, body: "Hello, we help creators grow. Reply to talk." }).warnings.join(" ")).toMatch(/by name/);
    expect(validateTemplate({ ...good, subject: "About {{company}}" }).warnings.join(" ")).toMatch(/fallback/);
  });
  it("rejects malformed, unknown, empty and oversized content", () => {
    const e = (over: object) => validateTemplate({ ...good, ...over }).errors.join(" ");
    expect(e({ body: "Hi {{name, welcome to us" })).toMatch(/malformed/);
    expect(e({ body: "Hi {{name}} and {{bogus}} enough text" })).toMatch(/unknown variable "bogus"/);
    expect(e({ subject: "a\nb" })).toMatch(/single line/);
    expect(e({ subject: "" })).toMatch(/Subject is required/);
    expect(e({ body: "short" })).toMatch(/Body is required/);
    expect(e({ category: "" })).toMatch(/Category is required/);
    expect(e({ body: "x".repeat(5001) })).toMatch(/longer than 5000/);
  });
});

describe("template API", () => {
  it("requires authentication and same origin", async () => {
    expect((await call(list)).status).toBe(401);
    as(await makeUser("a"));
    expect((await call(create, good, { origin: "https://evil.example" })).status).toBe(403);
  });
  it("creates (normalizing category), lists, edits, duplicates and deletes", async () => {
    const a = await makeUser("a");
    as(a);
    const created = await json(await call(create, good));
    expect(created.template).toMatchObject({ category: "Fashion", tone: "friendly", isActive: true });
    expect((await json(await call(list))).items).toHaveLength(1);
    const id = created.template.id;

    const patched = await json(await call(PATCH, { subject: "New {{company|team}}", isActive: false }, { id, method: "PATCH" }));
    expect(patched.template).toMatchObject({ subject: "New {{company|team}}", isActive: false, name: "Fashion intro" });

    const copy = await json(await call(duplicate, undefined, { id, method: "POST" }));
    expect(copy).toMatchObject({ name: "Fashion intro (copy)", isActive: false });
    expect(await prisma.template.count()).toBe(2);

    expect((await call(DELETE, undefined, { id, method: "DELETE" })).status).toBe(200);
    expect((await call(getOne, undefined, { id })).status).toBe(404);
  });
  it("rejects invalid templates without saving and invalid edits without changing data", async () => {
    as(await makeUser("a"));
    expect((await call(create, { ...good, body: "Hi {{nope}} this is a long enough body" })).status).toBe(400);
    expect(await prisma.template.count()).toBe(0);
    const id = (await json(await call(create, good))).template.id;
    expect((await call(PATCH, { body: "{{broken" }, { id, method: "PATCH" })).status).toBe(400);
    expect((await prisma.template.findUniqueOrThrow({ where: { id } })).body).toBe(good.body);
  });
  it("isolates users", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    as(a);
    const id = (await json(await call(create, good))).template.id;
    as(b);
    expect((await json(await call(list))).items).toHaveLength(0);
    for (const [h, o] of [[getOne, {}], [PATCH, { method: "PATCH" }], [DELETE, { method: "DELETE" }], [duplicate, { method: "POST" }]] as const) {
      expect((await call(h as never, h === PATCH ? { name: "x" } : undefined, { id, ...o })).status).toBe(404);
    }
    expect(await prisma.template.count()).toBe(1);
  });
  it("keeps generated emails when their template is deleted", async () => {
    const a = await makeUser("a");
    as(a);
    const id = (await json(await call(create, good))).template.id;
    const lead = await prisma.lead.create({ data: { userId: a.user.id, email: "l@x.com" } });
    const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C" } });
    const r = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, templateId: id, generatedSubject: "kept", generatedBody: "kept body" } });
    await call(DELETE, undefined, { id, method: "DELETE" });
    expect(await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ templateId: null, generatedSubject: "kept" });
  });
  it("finds active templates by category regardless of case", async () => {
    const a = await makeUser("a");
    as(a);
    await call(create, good);
    await call(create, { ...good, name: "Inactive", isActive: false });
    await call(create, { ...good, name: "Other", category: "Travel" });
    expect((await templatesForCategory(a.user.id, "FASHION")).map((t) => t.name)).toEqual(["Fashion intro"]);
    expect(await templatesForCategory(a.user.id, "Missing")).toEqual([]);
  });
});

describe("preview API", () => {
  it("renders with sample data or an owned contact, and reports problems", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    const mine = await prisma.lead.create({ data: { userId: a.user.id, email: "m@x.com", name: "Mia Ray", company: "Mx" } });
    const theirs = await prisma.lead.create({ data: { userId: b.user.id, email: "t@x.com", name: "Tom" } });
    as(a);
    const sample = await json(await call(preview, { subject: good.subject, body: good.body }));
    expect(sample).toMatchObject({ usedSample: true, subject: `Partnership with ${SAMPLE_LEAD.company}`, errors: [] });
    const own = await json(await call(preview, { subject: "About {{website}}", body: "Hi {{firstName|there}}, quick note for you.", leadId: mine.id }));
    expect(own).toMatchObject({ usedSample: false, subject: "About ", body: "Hi Mia, quick note for you.", missing: ["website"] });
    expect((await call(preview, { subject: "x", body: "y", leadId: theirs.id })).status).toBe(404);
    expect((await json(await call(preview, { subject: "x", body: "{{oops}} and more text" }))).errors.join(" ")).toMatch(/unknown variable/);
    signOut();
    expect((await call(preview, { subject: "x", body: "y" })).status).toBe(401);
  });
});
