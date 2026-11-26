import { DatabaseSync } from "node:sqlite";
import { addDays, localClock, localDate, parseClock, toInstant } from "./time.js";

export type Sleep = { id: number; startedAt: number; endedAt: number | null };
export const BARK_REASONS = ["trigger", "attention", "other"] as const;
export type BarkReason = (typeof BARK_REASONS)[number];
export type Bark = { barkedAt: number; reason: BarkReason };

const COLUMNS = "id, started_at AS startedAt, ended_at AS endedAt";
const FOREVER = Number.MAX_SAFE_INTEGER;

export class SleepStore {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS sleeps (
        id INTEGER PRIMARY KEY,
        started_at INTEGER NOT NULL,
        ended_at INTEGER CHECK (ended_at > started_at)
      );
      CREATE TABLE IF NOT EXISTS status_message (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        message_id INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS barks (
        id INTEGER PRIMARY KEY,
        barked_at INTEGER NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('trigger', 'attention', 'other'))
      );
    `);
    // Barks recorded before reasons existed become "other".
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('barks') WHERE name = 'reason'").get()) {
      this.#db.exec("ALTER TABLE barks ADD COLUMN reason TEXT NOT NULL DEFAULT 'other'");
    }
  }

  all(): Sleep[] {
    return this.#db
      .prepare(`SELECT ${COLUMNS} FROM sleeps ORDER BY started_at`)
      .all() as unknown as Sleep[];
  }

  get(id: number): Sleep | undefined {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM sleeps WHERE id = ?`).get(id) as
      | Sleep
      | undefined;
  }

  timer(): Sleep | undefined {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM sleeps WHERE ended_at IS NULL`).get() as
      | Sleep
      | undefined;
  }

  // Saves the Sleep (a Timer if endedAt is null) unless it overlaps one, which is returned instead.
  // Check and write are synchronous in a single process, so no other update can run between them.
  add(startedAt: number, endedAt: number | null): Sleep | undefined {
    const conflict = this.#db
      .prepare(
        `SELECT ${COLUMNS} FROM sleeps
         WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)`,
      )
      .get(endedAt ?? FOREVER, startedAt) as Sleep | undefined;
    if (conflict) return conflict;
    this.#db.prepare("INSERT INTO sleeps (started_at, ended_at) VALUES (?, ?)").run(startedAt, endedAt);
    return undefined;
  }

  endTimer(endedAt: number): "ended" | "no-timer" | "before-start" {
    const timer = this.timer();
    if (!timer) return "no-timer";
    if (endedAt <= timer.startedAt) return "before-start";
    this.#db.prepare("UPDATE sleeps SET ended_at = ? WHERE id = ?").run(endedAt, timer.id);
    return "ended";
  }

  remove(id: number): boolean {
    return this.#db.prepare("DELETE FROM sleeps WHERE id = ?").run(id).changes > 0;
  }

  addBark(barkedAt: number, reason: BarkReason): void {
    this.#db.prepare("INSERT INTO barks (barked_at, reason) VALUES (?, ?)").run(barkedAt, reason);
  }

  barks(): Bark[] {
    return this.#db
      .prepare("SELECT barked_at AS barkedAt, reason FROM barks ORDER BY barked_at")
      .all() as unknown as Bark[];
  }

  statusMessageId(): number | undefined {
    const row = this.#db.prepare("SELECT message_id FROM status_message").get() as
      | { message_id: number }
      | undefined;
    return row?.message_id;
  }

  setStatusMessageId(messageId: number): void {
    this.#db
      .prepare("INSERT OR REPLACE INTO status_message (id, message_id) VALUES (1, ?)")
      .run(messageId);
  }
}

// The date named in a Manual Entry is the day the Sleep ended.
export function parseManualEntry(
  text: string,
  now: number,
  timeZone: string,
): { startedAt: number; endedAt: number } | { error: string } {
  const usage = "Use /sleep 13:10 14:40 or /sleep yesterday 13:10 14:40.";
  const tokens = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const yesterday = tokens[0] === "yesterday";
  const [startText, endText, ...rest] = yesterday ? tokens.slice(1) : tokens;
  const start = parseClock(startText ?? "");
  const end = parseClock(endText ?? "");
  if (!start || !end || rest.length > 0) return { error: usage };

  const today = localDate(now, timeZone);
  const endDate = yesterday ? addDays(today, -1) : today;
  const crossesMidnight =
    start.hour * 60 + start.minute > end.hour * 60 + end.minute;
  const startDate = crossesMidnight ? addDays(endDate, -1) : endDate;
  const startedAt = toInstant(startDate, start, timeZone);
  const endedAt = toInstant(endDate, end, timeZone);

  if (endedAt <= startedAt) return { error: "A Sleep must end after it starts." };
  if (endedAt > now) return { error: "That Sleep ends in the future. Nothing saved." };
  return { startedAt, endedAt };
}

export function dailyTotal(sleeps: Sleep[], date: string, now: number, timeZone: string): number {
  const dayStart = toInstant(date, { hour: 0, minute: 0 }, timeZone);
  const dayEnd = toInstant(addDays(date, 1), { hour: 0, minute: 0 }, timeZone);
  return sleeps.reduce((total, sleep) => {
    const overlap = Math.min(sleep.endedAt ?? now, dayEnd) - Math.max(sleep.startedAt, dayStart);
    return total + Math.max(0, overlap);
  }, 0);
}

export function stats(
  sleeps: Sleep[],
  now: number,
  timeZone: string,
): { days: { date: string; total: number }[]; average: number | null } {
  const first = sleeps[0];
  if (!first) return { days: [], average: null };

  const today = localDate(now, timeZone);
  const firstDate = localDate(first.startedAt, timeZone);
  const days = [6, 5, 4, 3, 2, 1, 0]
    .map((back) => addDays(today, -back))
    .filter((date) => date >= firstDate)
    .map((date) => ({ date, total: dailyTotal(sleeps, date, now, timeZone) }));

  // Today is unfinished, so counting it would drag the average down.
  const finished = days.filter((day) => day.date !== today);
  const average = finished.length
    ? finished.reduce((sum, day) => sum + day.total, 0) / finished.length
    : null;
  return { days, average };
}

export function toCsv(sleeps: Sleep[], timeZone: string): string {
  const stamp = (instant: number) =>
    `${localDate(instant, timeZone)} ${localClock(instant, timeZone)}`;
  const rows = sleeps.flatMap(({ startedAt, endedAt }) =>
    endedAt === null
      ? []
      : [`${stamp(startedAt)},${stamp(endedAt)},${Math.round((endedAt - startedAt) / 60_000)}`],
  );
  return ["start,end,duration_minutes", ...rows].join("\n") + "\n";
}
