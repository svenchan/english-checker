import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_GUEST_DAILY_CHECK_CAP,
  readGuestDailyLimit,
  releaseGuestDailyCheck,
  resetGuestDailyCheckCap,
  resolveGuestDailyCheckCap,
  setGuestDailyCheckClock,
  setGuestDailyCheckSql,
  tryReserveGuestDailyCheck
} from "../../src/lib/guestDailyCheckCap.js";
import { guestLocalPeriod, resolveGuestTimeZone } from "../../src/lib/guestTimeZone.js";
import { createGuestDailyDb } from "./guestDailyDb.mjs";

const MISSING_TABLE_LOG = "guest_daily_check_counts is missing; allowing the check";
const RESERVATION_FAILED_LOG = "guest daily check reservation failed; refusing the check";
const originalConsoleError = console.error;
const originalCap = process.env.GUEST_DAILY_CHECK_CAP;
const originalDatabaseUrl = process.env.DATABASE_URL;

function normalized(call) {
  return call.text.replace(/\s+/g, " ").trim().toLowerCase();
}

describe("guest local midnight", () => {
  test("Asia/Tokyo midnight is 15:00 UTC, including the calendar rollover", () => {
    const afternoon = guestLocalPeriod("2026-12-04T06:30:00.000Z", "Asia/Tokyo");
    assert.equal(afternoon.timeZone, "Asia/Tokyo");
    assert.equal(afternoon.localDay, "2026-12-04");
    assert.equal(afternoon.resetAt.toISOString(), "2026-12-04T15:00:00.000Z");

    const justBefore = guestLocalPeriod("2026-12-04T14:59:59.000Z", "Asia/Tokyo");
    assert.equal(justBefore.localDay, "2026-12-04");
    assert.equal(justBefore.resetAt.toISOString(), "2026-12-04T15:00:00.000Z");

    const atMidnight = guestLocalPeriod("2026-12-04T15:00:00.000Z", "Asia/Tokyo");
    assert.equal(atMidnight.localDay, "2026-12-05");
    assert.equal(atMidnight.resetAt.toISOString(), "2026-12-05T15:00:00.000Z");
  });

  test("UTC midnight is the next 00:00Z", () => {
    const evening = guestLocalPeriod("2026-12-04T22:00:00.000Z", "UTC");
    assert.equal(evening.timeZone, "UTC");
    assert.equal(evening.localDay, "2026-12-04");
    assert.equal(evening.resetAt.toISOString(), "2026-12-05T00:00:00.000Z");

    const atMidnight = guestLocalPeriod("2026-12-05T00:00:00.000Z", "UTC");
    assert.equal(atMidnight.localDay, "2026-12-05");
    assert.equal(atMidnight.resetAt.toISOString(), "2026-12-06T00:00:00.000Z");
  });

  test("America/New_York midnight follows the daylight-saving change", () => {
    const beforeSpring = guestLocalPeriod("2026-03-08T04:30:00.000Z", "America/New_York");
    assert.equal(beforeSpring.localDay, "2026-03-07");
    assert.equal(beforeSpring.resetAt.toISOString(), "2026-03-08T05:00:00.000Z");

    const springMorning = guestLocalPeriod("2026-03-08T06:30:00.000Z", "America/New_York");
    assert.equal(springMorning.localDay, "2026-03-08");
    assert.equal(springMorning.resetAt.toISOString(), "2026-03-09T04:00:00.000Z");

    const afterSpring = guestLocalPeriod("2026-03-08T07:30:00.000Z", "America/New_York");
    assert.equal(afterSpring.localDay, "2026-03-08");
    assert.equal(afterSpring.resetAt.toISOString(), "2026-03-09T04:00:00.000Z");

    const fallOverlap = guestLocalPeriod("2026-11-01T05:30:00.000Z", "America/New_York");
    assert.equal(fallOverlap.localDay, "2026-11-01");
    assert.equal(fallOverlap.resetAt.toISOString(), "2026-11-02T05:00:00.000Z");

    const afterFallback = guestLocalPeriod("2026-11-01T06:30:00.000Z", "America/New_York");
    assert.equal(afterFallback.resetAt.toISOString(), "2026-11-02T05:00:00.000Z");

    const summer = guestLocalPeriod("2026-07-14T03:30:00.000Z", "America/New_York");
    assert.equal(summer.resetAt.toISOString(), "2026-07-14T04:00:00.000Z");

    const winter = guestLocalPeriod("2026-01-15T04:30:00.000Z", "America/New_York");
    assert.equal(winter.resetAt.toISOString(), "2026-01-15T05:00:00.000Z");
  });

  test("an unknown or missing timezone falls back to Asia/Tokyo", () => {
    assert.equal(resolveGuestTimeZone(undefined), "Asia/Tokyo");
    assert.equal(resolveGuestTimeZone(""), "Asia/Tokyo");
    assert.equal(resolveGuestTimeZone("Mars/Olympus"), "Asia/Tokyo");
    assert.equal(resolveGuestTimeZone("America/New_York"), "America/New_York");
    assert.equal(resolveGuestTimeZone("UTC"), "UTC");

    const fallback = guestLocalPeriod("2026-12-04T06:30:00.000Z", "not a zone");
    assert.equal(fallback.timeZone, "Asia/Tokyo");
    assert.equal(fallback.resetAt.toISOString(), "2026-12-04T15:00:00.000Z");
  });
});

describe("guest daily check cap", { concurrency: 1 }, () => {
  afterEach(() => {
    console.error = originalConsoleError;
    resetGuestDailyCheckCap();
    if (originalCap === undefined) delete process.env.GUEST_DAILY_CHECK_CAP;
    else process.env.GUEST_DAILY_CHECK_CAP = originalCap;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  test("an unset or invalid cap uses 20", () => {
    assert.equal(resolveGuestDailyCheckCap(undefined), DEFAULT_GUEST_DAILY_CHECK_CAP);
    for (const raw of ["", "  ", "0", "-3", "1.5", "20abc", "abc", "+8"]) {
      assert.equal(resolveGuestDailyCheckCap(raw), DEFAULT_GUEST_DAILY_CHECK_CAP, raw);
    }
    assert.equal(resolveGuestDailyCheckCap("20"), 20);
    assert.equal(resolveGuestDailyCheckCap(" 4 "), 4);
  });

  test("one statement reserves until the cap, then stops", async () => {
    const db = createGuestDailyDb();
    const logged = [];
    console.error = (...args) => logged.push(args.join(" "));
    setGuestDailyCheckSql(db.sql);
    setGuestDailyCheckClock(() => new Date("2026-12-04T06:00:00.000Z"));
    process.env.GUEST_DAILY_CHECK_CAP = "2";
    delete process.env.DATABASE_URL;

    const first = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });
    const second = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });
    const third = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });

    assert.equal(first.allowed, true);
    assert.equal(first.guestLimit.used, 1);
    assert.equal(first.guestLimit.remaining, 1);
    assert.equal(first.guestLimit.limit, 2);
    assert.equal(second.guestLimit.remaining, 0);
    assert.equal(second.guestLimit.resetAt, "2026-12-04T15:00:00.000Z");
    assert.equal(third.allowed, false);
    assert.equal(third.reason, "cap");
    assert.equal(third.reserved, false);
    assert.equal(third.guestLimit.used, 2);
    assert.equal(third.guestLimit.remaining, 0);
    assert.equal(db.calls.length, 3);
    assert.equal(db.calls[0].text.includes(";"), false);

    const text = normalized(db.calls[0]);
    assert.match(text, /insert into public\.guest_daily_check_counts/);
    assert.match(text, /on conflict \(session_id, reset_at\) do update/);
    assert.match(text, /where guest_daily_check_counts\.count </);
    assert.match(text, /reset_at > input\.as_of/);
    assert.equal(text.includes("inet"), false);
    assert.equal(logged.length, 0);

    const other = await tryReserveGuestDailyCheck({ sessionId: "guest-b", timeZone: "Asia/Tokyo" });
    assert.equal(other.allowed, true);
    assert.equal(other.guestLimit.used, 1);
  });

  test("a timezone change does not start a new day before reset_at", async () => {
    const db = createGuestDailyDb();
    setGuestDailyCheckSql(db.sql);
    let now = new Date("2026-12-04T06:00:00.000Z");
    setGuestDailyCheckClock(() => now);
    process.env.GUEST_DAILY_CHECK_CAP = "20";

    const tokyo = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });
    const changed = await tryReserveGuestDailyCheck({
      sessionId: "guest-a",
      timeZone: "America/New_York"
    });

    assert.equal(tokyo.resetAt, "2026-12-04T15:00:00.000Z");
    assert.equal(changed.allowed, true);
    assert.equal(changed.count, 2);
    assert.equal(changed.resetAt, tokyo.resetAt);
    assert.equal(changed.timeZone, "Asia/Tokyo");
    assert.equal(db.rows.size, 1);
    assert.notEqual(new Date(db.calls[1].values[2]).toISOString(), tokyo.resetAt);

    now = new Date("2026-12-04T15:00:00.000Z");
    const next = await tryReserveGuestDailyCheck({
      sessionId: "guest-a",
      timeZone: "America/New_York"
    });
    assert.equal(next.allowed, true);
    assert.equal(next.count, 1);
    assert.equal(next.timeZone, "America/New_York");
    assert.equal(next.resetAt, "2026-12-05T05:00:00.000Z");
    assert.equal(db.rows.size, 2);
  });

  test("a missing table allows the check and does not log the error text", async () => {
    const db = createGuestDailyDb();
    const logged = [];
    console.error = (...args) => logged.push(args.map((part) => String(part)).join(" "));
    const error = new Error(
      'relation "guest_daily_check_counts" does not exist postgres://user:pass@db/prod UNIQUE_STUDENT_SENTENCE'
    );
    error.code = "42P01";
    db.fail(error);
    setGuestDailyCheckSql(db.sql);
    setGuestDailyCheckClock(() => new Date("2026-12-04T06:00:00.000Z"));

    const result = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "UTC" });
    assert.equal(result.allowed, true);
    assert.equal(result.reserved, false);
    assert.equal(result.reason, "missing_table");
    assert.equal(result.guestLimit.used, 0);
    assert.equal(result.guestLimit.remaining, 20);
    assert.deepEqual(logged, [MISSING_TABLE_LOG]);
    assert.equal(logged.join("\n").includes("UNIQUE_STUDENT_SENTENCE"), false);
    assert.equal(logged.join("\n").includes("postgres://"), false);
  });

  test("any other reservation error refuses the check", async () => {
    const db = createGuestDailyDb();
    const logged = [];
    console.error = (...args) => logged.push(args.map((part) => String(part)).join(" "));
    db.fail(new Error("connection refused postgres://user:pass@db/prod"));
    setGuestDailyCheckSql(db.sql);

    const result = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "error");
    assert.equal(result.guestLimit, null);
    assert.deepEqual(logged, [RESERVATION_FAILED_LOG]);
    assert.equal(logged.join("\n").includes("postgres://"), false);
  });

  test("a read does not reserve, and release returns the slot", async () => {
    const db = createGuestDailyDb();
    setGuestDailyCheckSql(db.sql);
    setGuestDailyCheckClock(() => new Date("2026-12-04T06:00:00.000Z"));
    process.env.GUEST_DAILY_CHECK_CAP = "2";

    const reserved = await tryReserveGuestDailyCheck({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });
    const read = await readGuestDailyLimit({ sessionId: "guest-a", timeZone: "America/New_York" });
    assert.equal(read.guestLimit.used, 1);
    assert.equal(read.guestLimit.remaining, 1);
    assert.equal(read.resetAt, reserved.resetAt);
    assert.equal(db.calls.filter((call) => call.text.includes("insert into")).length, 1);

    const released = await releaseGuestDailyCheck({
      sessionId: "guest-a",
      resetAt: reserved.resetAt
    });
    assert.equal(released.released, true);
    assert.equal(released.count, 0);
    const again = await readGuestDailyLimit({ sessionId: "guest-a", timeZone: "Asia/Tokyo" });
    assert.equal(again.guestLimit.used, 0);
    assert.equal(again.guestLimit.remaining, 2);
  });
});
