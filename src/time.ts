const MINUTE = 60_000;
const DAY = 86_400_000;

export type Clock = { hour: number; minute: number };

// The wall-clock reading in a time zone, expressed as if it were UTC, so readings can be compared.
function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

export function localDate(instant: number, timeZone: string): string {
  return new Date(wallClock(instant, timeZone)).toISOString().slice(0, 10);
}

export function localClock(instant: number, timeZone: string): string {
  return new Date(wallClock(instant, timeZone)).toISOString().slice(11, 16);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

// A repeated clock time (clocks going back) means its first occurrence.
// A skipped one (clocks going forward) moves forward, so a day that starts in a gap starts at the jump.
export function toInstant(date: string, { hour, minute }: Clock, timeZone: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + (hour * 60 + minute) * MINUTE;
  const offsetAt = (instant: number) => wallClock(instant, timeZone) - instant;
  const candidates = [wall - offsetAt(wall - DAY), wall - offsetAt(wall + DAY)].sort((a, b) => a - b);
  return candidates.find((c) => wallClock(c, timeZone) === wall) ?? candidates[1]!;
}

export function parseClock(text: string): Clock | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : undefined;
}

export function latestOccurrence(clock: Clock, now: number, timeZone: string): number {
  const today = localDate(now, timeZone);
  const instant = toInstant(today, clock, timeZone);
  return instant <= now ? instant : toInstant(addDays(today, -1), clock, timeZone);
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}
