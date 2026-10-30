import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyTotal, parseManualEntry, SleepStore, stats, toCsv, type Sleep } from "./sleeps.js";
import { latestOccurrence, localClock, toInstant } from "./time.js";

const ZONE = "Asia/Dubai"; // UTC+4, no daylight saving
const at = (date: string, clock: string, zone = ZONE) => {
  const [hour, minute] = clock.split(":").map(Number);
  return toInstant(date, { hour: hour!, minute: minute! }, zone);
};
const sleep = (startedAt: number, endedAt: number | null): Sleep => ({ id: 0, startedAt, endedAt });
const HOUR = 3_600_000;

test("a Sleep crossing midnight counts each portion on its own date", () => {
  const sleeps = [sleep(at("2026-10-26", "22:30"), at("2026-10-27", "06:30"))];
  const now = at("2026-10-28", "12:00");
  assert.equal(dailyTotal(sleeps, "2026-10-26", now, ZONE), 1.5 * HOUR);
  assert.equal(dailyTotal(sleeps, "2026-10-27", now, ZONE), 6.5 * HOUR);
  assert.equal(dailyTotal(sleeps, "2026-10-28", now, ZONE), 0);
});

test("a running Timer counts up to now", () => {
  const sleeps = [sleep(at("2026-10-27", "10:00"), null)];
  assert.equal(dailyTotal(sleeps, "2026-10-27", at("2026-10-27", "11:30"), ZONE), 1.5 * HOUR);
});

test("a date whose midnight is skipped by daylight saving is 23 hours long", () => {
  const zone = "America/Havana"; // Clocks jump from 00:00 to 01:00 on 2026-03-08.
  assert.equal(at("2026-03-08", "00:00", zone), Date.UTC(2026, 2, 8, 5));
  const sleeps = [sleep(at("2026-03-07", "12:00", zone), at("2026-03-09", "12:00", zone))];
  assert.equal(dailyTotal(sleeps, "2026-03-08", at("2026-03-10", "12:00", zone), zone), 23 * HOUR);
});

test("a date when clocks go back is 25 hours long, and repeated times mean the first", () => {
  const zone = "America/New_York"; // Clocks go back at 02:00 on 2026-11-01.
  assert.equal(at("2026-11-01", "01:30", zone), Date.UTC(2026, 10, 1, 5, 30));
  const sleeps = [sleep(at("2026-10-31", "12:00", zone), at("2026-11-02", "12:00", zone))];
  assert.equal(dailyTotal(sleeps, "2026-11-01", at("2026-11-03", "12:00", zone), zone), 25 * HOUR);
});

test("overlapping Sleeps are rejected and touching ones are allowed", () => {
  const store = new SleepStore(":memory:");
  const [one, two, three] = [HOUR, 2 * HOUR, 3 * HOUR];
  assert.equal(store.add(one, two), undefined);
  assert.equal(store.add(one + 1000, two - 1000)?.startedAt, one, "inside");
  assert.equal(store.add(0, one + 1000)?.startedAt, one, "over the start");
  assert.equal(store.add(0, three)?.startedAt, one, "around");
  assert.equal(store.add(two, three), undefined, "touching");
  assert.equal(store.all().length, 2);
});

test("a running Timer blocks later Sleeps but not earlier ones", () => {
  const store = new SleepStore(":memory:");
  assert.equal(store.add(10 * HOUR, null), undefined);
  assert.equal(store.add(11 * HOUR, 12 * HOUR)?.endedAt, null);
  assert.equal(store.add(9 * HOUR, 11 * HOUR)?.endedAt, null);
  assert.equal(store.add(20 * HOUR, null)?.endedAt, null, "second Timer");
  assert.equal(store.add(8 * HOUR, 9 * HOUR), undefined);
});

test("a Timer ends only after it started", () => {
  const store = new SleepStore(":memory:");
  assert.equal(store.endTimer(HOUR), "no-timer");
  store.add(2 * HOUR, null);
  assert.equal(store.endTimer(HOUR), "before-start");
  assert.equal(store.endTimer(2 * HOUR), "before-start");
  assert.equal(store.endTimer(3 * HOUR), "ended");
  assert.equal(store.timer(), undefined);
  assert.equal(store.all()[0]?.endedAt, 3 * HOUR);
});

test("/awake with a time picks its latest occurrence, even across midnight", () => {
  const now = at("2026-10-27", "01:00");
  assert.equal(latestOccurrence({ hour: 0, minute: 30 }, now, ZONE), at("2026-10-27", "00:30"));
  assert.equal(latestOccurrence({ hour: 23, minute: 40 }, now, ZONE), at("2026-10-26", "23:40"));
});

test("a Manual Entry is dated by the day it ended", () => {
  const now = at("2026-10-27", "20:00");
  assert.deepEqual(parseManualEntry("13:10 14:40", now, ZONE), {
    startedAt: at("2026-10-27", "13:10"),
    endedAt: at("2026-10-27", "14:40"),
  });
  assert.deepEqual(parseManualEntry("YESTERDAY 9:05 10:00", now, ZONE), {
    startedAt: at("2026-10-26", "09:05"),
    endedAt: at("2026-10-26", "10:00"),
  });
  assert.deepEqual(parseManualEntry("22:30 06:30", now, ZONE), {
    startedAt: at("2026-10-26", "22:30"),
    endedAt: at("2026-10-27", "06:30"),
  });
  assert.deepEqual(parseManualEntry("yesterday 22:30 06:30", now, ZONE), {
    startedAt: at("2026-10-25", "22:30"),
    endedAt: at("2026-10-26", "06:30"),
  });
});

test("bad Manual Entries are rejected", () => {
  const now = at("2026-10-27", "12:00");
  for (const text of ["", "13:10", "1h30", "25:00 26:00", "13:60 14:00", "13:10 14:40 15:00", "tomorrow 13:10 14:40"]) {
    assert.ok("error" in parseManualEntry(text, now, ZONE), text);
  }
  assert.ok("error" in parseManualEntry("13:10 13:10", now, ZONE), "zero length");
  assert.ok("error" in parseManualEntry("13:10 14:40", now, ZONE), "ends in the future");
});

test("/stats lists up to 7 dates and averages only finished ones since the first Sleep", () => {
  const now = at("2026-10-27", "12:00");
  const sleeps = [
    sleep(at("2026-10-25", "10:00"), at("2026-10-25", "14:00")),
    sleep(at("2026-10-26", "10:00"), at("2026-10-26", "12:00")),
    sleep(at("2026-10-27", "10:00"), at("2026-10-27", "11:00")),
  ];
  const { days, average } = stats(sleeps, now, ZONE);
  assert.deepEqual(days.map((d) => d.date), ["2026-10-25", "2026-10-26", "2026-10-27"]);
  assert.deepEqual(days.map((d) => d.total), [4 * HOUR, 2 * HOUR, HOUR]);
  assert.equal(average, 3 * HOUR);
});

test("/stats covers exactly 7 dates and counts an empty finished day as zero", () => {
  const now = at("2026-10-27", "12:00");
  const sleeps = [
    sleep(at("2026-10-01", "10:00"), at("2026-10-01", "12:00")),
    sleep(at("2026-10-26", "10:00"), at("2026-10-26", "16:00")),
  ];
  const { days, average } = stats(sleeps, now, ZONE);
  assert.equal(days.length, 7);
  assert.equal(days[0]?.date, "2026-10-21");
  assert.equal(average, HOUR, "6 hours across 6 finished dates");
});

test("/stats has no average until a day has finished", () => {
  const now = at("2026-10-27", "12:00");
  assert.equal(stats([sleep(at("2026-10-27", "10:00"), null)], now, ZONE).average, null);
  assert.deepEqual(stats([], now, ZONE), { days: [], average: null });
});

test("the export holds finished Sleeps in the Household Time Zone", () => {
  const sleeps = [
    sleep(at("2026-10-26", "22:30"), at("2026-10-27", "06:30")),
    sleep(at("2026-10-27", "10:00"), null),
  ];
  assert.equal(
    toCsv(sleeps, ZONE),
    "start,end,duration_minutes\n2026-10-26 22:30,2026-10-27 06:30,480\n",
  );
  assert.equal(localClock(at("2026-10-26", "22:30"), ZONE), "22:30");
});
