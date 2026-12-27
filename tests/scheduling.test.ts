import { describe, expect, it } from "vitest";
import { computeSlots, type Schedule } from "@/lib/scheduling/slots";
import { localDay, zonedInstant } from "@/lib/time";

const base: Schedule = { timezone: "UTC", sendDays: [1, 2, 3, 4, 5, 6, 7], windowStartMinute: 540, windowEndMinute: 1020, intervalSeconds: 120, maxPerDay: 1000 };
const iso = (d: Date[]) => d.map((x) => x.toISOString().slice(0, 16));

describe("computeSlots", () => {
  it("spaces emails by the interval inside the window", () => {
    expect(iso(computeSlots(3, base, new Date("2026-12-09T10:00:00Z")))).toEqual(["2026-12-09T10:00", "2026-12-09T10:02", "2026-12-09T10:04"]);
  });
  it("waits for the window to open and rolls to the next day after it closes", () => {
    expect(iso(computeSlots(1, base, new Date("2026-12-09T06:00:00Z")))).toEqual(["2026-12-09T09:00"]);
    expect(iso(computeSlots(1, base, new Date("2026-12-09T18:00:00Z")))).toEqual(["2026-12-10T09:00"]);
  });
  it("never schedules at or after the closing time", () => {
    const s = computeSlots(10, { ...base, intervalSeconds: 3600 }, new Date("2026-12-09T09:00:00Z"));
    expect(iso(s.slice(0, 9))).toEqual(["2026-12-09T09:00", "2026-12-09T10:00", "2026-12-09T11:00", "2026-12-09T12:00", "2026-12-09T13:00", "2026-12-09T14:00", "2026-12-09T15:00", "2026-12-09T16:00", "2026-12-10T09:00"]);
  });
  it("skips days that are not send days (Friday evening to Monday)", () => {
    const weekdays = { ...base, sendDays: [1, 2, 3, 4, 5] };
    expect(iso(computeSlots(2, weekdays, new Date("2026-12-11T16:59:00Z")))).toEqual(["2026-12-11T16:59", "2026-12-14T09:00"]);
    expect(iso(computeSlots(1, weekdays, new Date("2026-12-12T10:00:00Z")))).toEqual(["2026-12-14T09:00"]);
    expect(iso(computeSlots(2, { ...base, sendDays: [3] }, new Date("2026-12-09T16:59:00Z")))).toEqual(["2026-12-09T16:59", "2026-12-16T09:00"]);
  });
  it("respects the daily maximum, including what was already sent today", () => {
    const s = computeSlots(5, { ...base, maxPerDay: 2 }, new Date("2026-12-09T10:00:00Z"));
    expect(iso(s)).toEqual(["2026-12-09T10:00", "2026-12-09T10:02", "2026-12-10T09:00", "2026-12-10T09:02", "2026-12-11T09:00"]);
    expect(iso(computeSlots(2, { ...base, maxPerDay: 2 }, new Date("2026-12-09T10:00:00Z"), 1))).toEqual(["2026-12-09T10:00", "2026-12-10T09:00"]);
    expect(iso(computeSlots(1, { ...base, maxPerDay: 2 }, new Date("2026-12-09T10:00:00Z"), 2))).toEqual(["2026-12-10T09:00"]);
  });
  it("interprets the window in the campaign timezone", () => {
    const kolkata = { ...base, timezone: "Asia/Kolkata" };
    expect(iso(computeSlots(1, kolkata, new Date("2026-12-09T00:00:00Z")))).toEqual(["2026-12-09T03:30"]);
    expect(iso(computeSlots(1, kolkata, new Date("2026-12-09T12:00:00Z")))).toEqual(["2026-12-10T03:30"]);
  });
  it("uses local weekdays: 21:00 UTC Friday is already Saturday in Kolkata", () => {
    const s = computeSlots(1, { ...base, timezone: "Asia/Kolkata", sendDays: [1, 2, 3, 4, 5] }, new Date("2026-12-11T21:00:00Z"));
    expect(iso(s)).toEqual(["2026-12-14T03:30"]);
  });
  it("stays correct across a daylight-saving change", () => {
    const ny = { ...base, timezone: "America/New_York" };
    expect(iso(computeSlots(1, ny, new Date("2026-03-07T23:00:00Z")))).toEqual(["2026-03-08T13:00"]); // 09:00 EDT the morning after spring-forward
    expect(iso(computeSlots(1, ny, new Date("2026-03-06T23:00:00Z")))).toEqual(["2026-03-07T14:00"]); // 09:00 EST the day before
  });
  it("returns nothing for zero and throws for impossible schedules", () => {
    expect(computeSlots(0, base, new Date())).toEqual([]);
    expect(() => computeSlots(1, { ...base, sendDays: [] }, new Date())).toThrow(/Invalid/);
    expect(() => computeSlots(1, { ...base, windowEndMinute: 540 }, new Date())).toThrow(/Invalid/);
  });
  it("is monotonically increasing for large batches", () => {
    const s = computeSlots(500, { ...base, intervalSeconds: 600, maxPerDay: 40 }, new Date("2026-12-09T10:00:00Z"));
    expect(s).toHaveLength(500);
    expect(s.every((t, i) => i === 0 || t > s[i - 1]!)).toBe(true);
  });
});

describe("zone helpers", () => {
  it("reports ISO weekdays and converts wall-clock times", () => {
    expect(localDay(new Date("2026-12-09T12:00:00Z"), "UTC").weekday).toBe(3);
    expect(localDay(new Date("2026-12-13T12:00:00Z"), "UTC").weekday).toBe(7);
    expect(zonedInstant(2026, 12, 9, 540, "Asia/Kolkata").toISOString()).toBe("2026-12-09T03:30:00.000Z");
  });
});
