// Building an Intl.DateTimeFormat is expensive; schedule math calls this thousands of times, so formatters are cached per zone.
const partsFormatters = new Map<string, Intl.DateTimeFormat>();
const weekdayFormatters = new Map<string, Intl.DateTimeFormat>();
const partsIn = (date: Date, tz: string) => {
  let f = partsFormatters.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }); partsFormatters.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour!, min: p.minute!, s: p.second! };
};

/** Milliseconds the zone is ahead of UTC at this instant. */
export function tzOffsetMs(date: Date, tz: string): number {
  const p = partsIn(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant of 00:00 local time on the local calendar day containing `date` (plus `dayOffset` days). DST-safe. */
export function startOfDay(date: Date, tz: string, dayOffset = 0): Date {
  const p = partsIn(date, tz);
  const localMidnightAsUtc = Date.UTC(p.y, p.m - 1, p.d + dayOffset);
  const first = localMidnightAsUtc - tzOffsetMs(new Date(localMidnightAsUtc), tz);
  return new Date(localMidnightAsUtc - tzOffsetMs(new Date(first), tz));
}
export const startOfNextDay = (date: Date, tz: string) => startOfDay(date, tz, 1);

/** Minutes after local midnight (0-1439) in the zone. */
export function localMinuteOfDay(date: Date, tz: string): number {
  const p = partsIn(date, tz);
  return p.h * 60 + p.min;
}

/** Calendar parts of `date` in the zone. `weekday` is ISO: 1 = Monday ... 7 = Sunday. */
export function localDay(date: Date, tz: string) {
  const p = partsIn(date, tz);
  let wf = weekdayFormatters.get(tz);
  if (!wf) { wf = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }); weekdayFormatters.set(tz, wf); }
  const wd = wf.format(date);
  return { y: p.y, m: p.m, d: p.d, weekday: ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[wd] ?? 1 };
}

/** The instant at which the zone's wall clock reads y-m-d at `minuteOfDay`. */
export function zonedInstant(y: number, m: number, d: number, minuteOfDay: number, tz: string): Date {
  const asUtc = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  const first = asUtc - tzOffsetMs(new Date(asUtc), tz);
  return new Date(asUtc - tzOffsetMs(new Date(first), tz));
}
