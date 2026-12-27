import { describe, expect, it } from "vitest";
import { validateDraft, type Draft, type PersonalizeContext } from "@/lib/ai/personalize";
import { buildMessage, MimeError } from "@/lib/email/mime";
import { verifyUnsubscribeToken } from "@/lib/email/unsubscribe";
import { computeSlots, isInWindow, nextOpenSlot, type Schedule } from "@/lib/scheduling/slots";
import { detectMappings } from "@/lib/sheets/columns";
import { normalizeCategory, parseRows } from "@/lib/sheets/parse";
import { localDay, startOfDay, zonedInstant } from "@/lib/time";
import { renderTemplate, validateTemplate } from "@/lib/templates/render";

/** Deterministic PRNG so failures are reproducible. */
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = <T,>(r: () => number, a: readonly T[]) => a[Math.floor(r() * a.length)]!;
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

describe("schedule math (seeded fuzz)", () => {
  const ZONES = ["UTC", "Asia/Kolkata", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Pacific/Auckland", "America/Sao_Paulo", "Asia/Kathmandu"];
  it("never throws unexpectedly, and every slot is ordered, in the window, within the daily cap and spaced by the interval", () => {
    const r = rng(12345);
    for (let n = 0; n < 1500; n++) {
      const ws = int(r, 0, 1400), we = int(r, ws + 1, 1440);
      const s: Schedule = { timezone: pick(r, ZONES), sendDays: [1, 2, 3, 4, 5, 6, 7].filter(() => r() < 0.6), windowStartMinute: ws, windowEndMinute: we, intervalSeconds: int(r, 20, 7200), maxPerDay: int(r, 1, 60) };
      if (s.sendDays.length === 0) s.sendDays = [pick(r, [1, 2, 3, 4, 5, 6, 7])];
      const from = new Date(Date.UTC(2026, int(r, 0, 11), int(r, 1, 28), int(r, 0, 23), int(r, 0, 59)));
      const count = int(r, 1, 120);
      let slots: Date[];
      try { slots = computeSlots(count, s, from, int(r, 0, 5)); } catch (e) { expect((e as Error).message, JSON.stringify(s)).toMatch(/Could not fit/); continue; }
      expect(slots).toHaveLength(count);
      const perDay = new Map<string, number>();
      slots.forEach((t, i) => {
        expect(t.getTime(), "increasing").toBeGreaterThanOrEqual(i === 0 ? from.getTime() : slots[i - 1]!.getTime() + 1);
        const day = (({ y, m, d }) => `${y}-${m}-${d}`)(localDay(t, s.timezone));
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
        if (i > 0 && day === (({ y, m, d }) => `${y}-${m}-${d}`)(localDay(slots[i - 1]!, s.timezone))) expect(t.getTime() - slots[i - 1]!.getTime(), "interval").toBeGreaterThanOrEqual(s.intervalSeconds * 1000);
      });
      for (const c of perDay.values()) expect(c).toBeLessThanOrEqual(s.maxPerDay);
    }
  }, 60_000);

  it("every computed slot is accepted by the send-time window check (otherwise it would be deferred forever)", () => {
    const r = rng(777);
    const bad: string[] = [];
    for (let n = 0; n < 2500; n++) {
      const ws = int(r, 0, 1400), we = int(r, ws + 1, 1440);
      const s: Schedule = { timezone: pick(r, ZONES), sendDays: [1, 2, 3, 4, 5, 6, 7], windowStartMinute: ws, windowEndMinute: we, intervalSeconds: int(r, 20, 3600), maxPerDay: 100 };
      const from = new Date(Date.UTC(2026, pick(r, [2, 3, 9, 10, 11]), int(r, 1, 28), int(r, 0, 23), int(r, 0, 59)));
      try { for (const t of computeSlots(6, s, from)) if (!isInWindow(t, s)) bad.push(`${s.timezone} ${ws}-${we} slot ${t.toISOString()}`); } catch { /* unfittable */ }
    }
    expect(bad.slice(0, 5), `${bad.length} slots outside their own window`).toEqual([]);
  }, 60_000);

  it("nextOpenSlot always returns a moment that is itself open", () => {
    const r = rng(99);
    for (let n = 0; n < 800; n++) {
      const ws = int(r, 0, 1400), we = int(r, ws + 1, 1440);
      const s: Schedule = { timezone: pick(r, ZONES), sendDays: [pick(r, [1, 2, 3, 4, 5, 6, 7])], windowStartMinute: ws, windowEndMinute: we, intervalSeconds: 60, maxPerDay: 50 };
      const from = new Date(Date.UTC(2026, int(r, 0, 11), int(r, 1, 28), int(r, 0, 23)));
      const t = nextOpenSlot(from, s, new Date(0));
      if (t.getTime() === 0) continue;
      expect(isInWindow(t, s), `${s.timezone} ${ws}-${we} from ${from.toISOString()} -> ${t.toISOString()}`).toBe(true);
      expect(t.getTime()).toBeGreaterThanOrEqual(from.getTime());
    }
  });

  it("zone helpers round-trip", () => {
    const r = rng(5);
    for (let n = 0; n < 500; n++) {
      const tz = pick(r, ZONES);
      const d = new Date(Date.UTC(2026, int(r, 0, 11), int(r, 1, 28), int(r, 0, 23), int(r, 0, 59)));
      const midnight = startOfDay(d, tz);
      expect(midnight.getTime()).toBeLessThanOrEqual(d.getTime());
      expect(d.getTime() - midnight.getTime()).toBeLessThan(25 * 3600_000);
      const p = localDay(d, tz);
      const m = zonedInstant(p.y, p.m, p.d, 0, tz);
      expect(Math.abs(m.getTime() - midnight.getTime())).toBeLessThan(3600_000 + 1);
    }
  });
});

describe("regular expressions cannot be made to hang (ReDoS)", () => {
  const ctx: PersonalizeContext = { lead: { name: "Ana", company: "Acme", website: "https://acme.example" }, template: { subject: "Hello", body: "Hi Ana, we help creators grow. Reply to talk." } };
  const run = (body: string) => { const t = performance.now(); validateDraft({ subject: "Hello", body, personalizationSummary: "", missingInformation: [] } satisfies Draft, ctx); return performance.now() - t; };
  const worst = [
    ["a".repeat(4000)], ["a-".repeat(2000)], ["a.".repeat(2000)], ["a.b".repeat(1300)], ["a-a".repeat(1300) + "!"], [("a".repeat(30) + ".").repeat(130)], ["1".repeat(4000)], ["1,".repeat(2000)], ["@".repeat(4000)], ["a@".repeat(2000)], ["https://" + "a".repeat(3990)], ["[".repeat(2000)], ["{{".repeat(2000)], ["x ".repeat(2000)], [("a".repeat(60) + "-").repeat(60) + "."], ["a" + "-".repeat(3990) + "a"],
  ] as const;
  for (const [text] of worst) it(`validateDraft stays fast on ${JSON.stringify(text.slice(0, 18))}... (${text.length} chars)`, () => { expect(run(text)).toBeLessThan(250); });
  it("template validation/rendering stays fast on hostile input", () => {
    for (const text of ["{{".repeat(2500), "}}".repeat(2500), "{{a|".repeat(1000), "{{ " + " ".repeat(4000), "{{name|" + "x".repeat(4000)]) {
      const t = performance.now();
      validateTemplate({ name: "n", category: "c", subject: "s", body: text.slice(0, 5000) });
      renderTemplate(text, { name: "x" });
      expect(performance.now() - t).toBeLessThan(250);
    }
  });
});

describe("parsers never throw on messy input (seeded fuzz)", () => {
  it("parseRows / detectMappings / normalizeCategory", () => {
    const r = rng(2024);
    const junk = ["", " ", "a@b.co", "A@B.CO", "x", "=1+1", "null", "undefined", "{{x}}", "😀", "a@@b", "\u0000", "very long ".repeat(500), "  mixed Case  ", "https://x.example", "0", "-1", "<b>"];
    for (let n = 0; n < 400; n++) {
      const headers = Array.from({ length: int(r, 0, 9) }, () => pick(r, ["Email", "Name", "company", "Content Type", "Industry", "", "Notes", "Email", "X y", "website", "Social"]));
      const mappings = detectMappings(headers);
      const rows = Array.from({ length: int(r, 0, 25) }, () => Array.from({ length: int(r, 0, 12) }, () => (r() < 0.05 ? (undefined as unknown as string) : pick(r, junk))));
      const out = parseRows({ headers, rows, mappings, firstDataRow: 2 });
      const emails = out.rows.map((x) => x.email);
      expect(new Set(emails).size, "emails unique").toBe(emails.length);
      for (const row of out.rows) { expect(row.email).toBe(row.email.trim().toLowerCase()); expect(row.rowHash).toMatch(/^[0-9a-f]{64}$/); }
      normalizeCategory(pick(r, junk));
    }
  });
  it("buildMessage only ever throws MimeError, and never emits a header injection", () => {
    const r = rng(31337);
    const parts = ["a@b.co", "x@y.org", "Hi", "Hi\r\nBcc: z@z.co", "\n", "ünï", "😀", "<id@x.com>", "", " ", "a b@c.de", 'q"@x.co', "a@b.co>"];
    for (let n = 0; n < 1500; n++) {
      try {
        const msg = buildMessage({ from: pick(r, parts), to: pick(r, parts), subject: pick(r, parts) + pick(r, parts), bodyText: pick(r, parts), messageId: pick(r, parts), extraHeaders: r() < 0.2 ? { "X-A": pick(r, parts) } : undefined });
        const head = msg.split("\r\n\r\n")[0]!;
        expect(head.split("\r\n").every((l) => /^[A-Za-z-]+: /.test(l) || /^\s/.test(l)), "no injected header lines").toBe(true);
        expect(head.toLowerCase()).not.toContain("\r\nbcc:");
      } catch (e) { expect(e).toBeInstanceOf(MimeError); }
    }
  });
  it("verifyUnsubscribeToken returns null (never throws) for random garbage", () => {
    const r = rng(8);
    const chars = "abcXYZ019-_.=~% \n\u0000é😀";
    for (let n = 0; n < 2000; n++) {
      const tok = Array.from({ length: int(r, 0, 80) }, () => pick(r, [...chars])).join("");
      expect(verifyUnsubscribeToken(tok)).toBeNull();
    }
  });
});
