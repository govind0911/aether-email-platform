import { localDay, localMinuteOfDay, zonedInstant } from "@/lib/time";

export type Schedule = {
  timezone: string;
  /** ISO weekdays, 1 = Monday ... 7 = Sunday. */
  sendDays: number[];
  windowStartMinute: number;
  windowEndMinute: number;
  intervalSeconds: number;
  maxPerDay: number;
};

/**
 * Pure: the send times for `count` emails. Starts at `from`, spaces emails `intervalSeconds` apart,
 * only inside the daily window on allowed weekdays (in the campaign timezone), at most `maxPerDay` per local day.
 * `alreadySentToday` reserves part of today's allowance (used when rescheduling mid-day).
 */
export function computeSlots(count: number, schedule: Schedule, from: Date, alreadySentToday = 0): Date[] {
  const { timezone: tz, sendDays, windowStartMinute: ws, windowEndMinute: we, intervalSeconds, maxPerDay } = schedule;
  if (count <= 0) return [];
  if (sendDays.length === 0 || we <= ws || maxPerDay < 1 || intervalSeconds < 1) throw new Error("Invalid schedule");
  const step = intervalSeconds * 1000;
  const out: Date[] = [];
  let dayCursor = new Date(from);
  let first = true;

  for (let guard = 0; out.length < count && guard < 800; guard++) {
    const { y, m, d, weekday } = localDay(dayCursor, tz);
    // Advance to the next local calendar day for the next loop iteration.
    const nextDay = zonedInstant(y, m, d + 1, 12 * 60, tz);
    if (sendDays.includes(weekday)) {
      const open = zonedInstant(y, m, d, ws, tz);
      const close = zonedInstant(y, m, d, we, tz);
      let t = new Date(Math.max(open.getTime(), first ? from.getTime() : 0));
      let sentToday = first ? alreadySentToday : 0;
      while (t < close && sentToday < maxPerDay && out.length < count) {
        out.push(t);
        sentToday += 1;
        t = new Date(t.getTime() + step);
      }
    }
    first = false;
    dayCursor = nextDay;
  }
  if (out.length < count) throw new Error("Could not fit the emails into the schedule within two years.");
  return out;
}

/** Is `date` inside the campaign's daily window on an allowed weekday (in the campaign timezone)? */
export function isInWindow(date: Date, s: Schedule): boolean {
  if (!s.sendDays.includes(localDay(date, s.timezone).weekday)) return false;
  const m = localMinuteOfDay(date, s.timezone);
  return m >= s.windowStartMinute && m < s.windowEndMinute;
}

/** The next moment (at or after `from`) at which sending is allowed. Falls back to `fallback` if the schedule is unusable. */
export function nextOpenSlot(from: Date, s: Schedule, fallback: Date): Date {
  try { return computeSlots(1, s, from)[0] ?? fallback; } catch { return fallback; }
}
