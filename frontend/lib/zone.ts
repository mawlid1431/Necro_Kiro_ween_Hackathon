// Dates and times in one IANA time zone (the user's profile zone, else the browser's), never the machine's local
// time: a headless browser runs in UTC, and a user may travel. Pure functions, so they are tested without a browser.

const DAY = 86_400_000;

/** The zone if the runtime knows it, else null. */
export function validZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

export function browserZone(): string {
  return validZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC";
}

export type WallTime = { y: number; m: number; d: number; h: number; min: number; weekday: number }; // m: 0-11; weekday: Monday = 0

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
    formatters.set(tz, f);
  }
  return f;
}
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The wall-clock time at `ms` in `tz`. */
export function wallTime(ms: number, tz: string): WallTime {
  const p: Record<string, string> = {};
  for (const x of partsFormatter(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month - 1, d: +p.day, h: +p.hour % 24, min: +p.minute, weekday: WEEKDAYS.indexOf(p.weekday) };
}

/** The instant whose wall-clock time in `tz` is the one given (a time skipped by a DST jump moves forward). */
export function zonedMs(tz: string, y: number, m: number, d: number, h = 0, min = 0): number {
  const want = Date.UTC(y, m, d, h, min);
  let ms = want;
  for (let i = 0; i < 3; i++) {
    const w = wallTime(ms, tz);
    const diff = want - Date.UTC(w.y, w.m, w.d, w.h, w.min);
    if (diff === 0) break;
    ms += diff;
  }
  return ms;
}

export function startOfDayIn(ms: number, tz: string): number {
  const w = wallTime(ms, tz);
  return zonedMs(tz, w.y, w.m, w.d);
}

export const sameDayIn = (a: number, b: number, tz: string) => startOfDayIn(a, tz) === startOfDayIn(b, tz);

/** The 6-week grid (Monday first) containing month `m` of year `y`, as the start of each day in `tz`. */
export function monthGridIn(y: number, m: number, tz: string): number[] {
  const offset = new Date(Date.UTC(y, m, 1)).getUTCDay(); // calendar dates do not depend on the zone
  const back = (offset + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const day = new Date(Date.UTC(y, m, 1 - back + i));
    return zonedMs(tz, day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  });
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:mm" in `tz`, for <input type="datetime-local">. */
export function toZoneInput(ms: number, tz: string): string {
  const w = wallTime(ms, tz);
  return `${w.y}-${pad(w.m + 1)}-${pad(w.d)}T${pad(w.h)}:${pad(w.min)}`;
}

/** The instant an <input type="datetime-local"> value means in `tz`; NaN when it is not a date. */
export function fromZoneInput(value: string, tz: string): number {
  const r = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  return r ? zonedMs(tz, +r[1], +r[2] - 1, +r[3], +r[4], +r[5]) : NaN;
}

/** Next round hour (in `tz`) at least 30 minutes away. */
export function suggestedTimeIn(tz: string, now = Date.now()): number {
  const w = wallTime(now + 30 * 60_000, tz);
  return zonedMs(tz, w.y, w.m, w.d, w.h + 1);
}

/** Formats in `tz` (the viewer's language). */
export function formatIn(ms: number, tz: string, o: Intl.DateTimeFormatOptions): string {
  return new Date(ms).toLocaleString(undefined, { ...o, timeZone: tz });
}

export const hmIn = (ms: number, tz: string) => formatIn(ms, tz, { hour: "2-digit", minute: "2-digit" });

/** A month's label ("December 2026"), whatever the zone. */
export const monthLabel = (y: number, m: number) => new Date(Date.UTC(y, m, 15)).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

export { DAY };
