import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DAILY_CHECK_CAP,
  jstCalendarDay,
  resetDailyCheckCap,
  resolveDailyCheckCap,
  setDailyCheckClock,
  setDailyCheckSql,
  tryReserveDailyCheck
} from "../../src/lib/dailyCheckCap.js";

const MISSING_TABLE_LOG = "daily_check_counts is missing; allowing the check";
const RESERVATION_FAILED_LOG = "daily check cap reservation failed; refusing the check";

const originalConsoleError = console.error;
const originalCap = process.env.DAILY_CHECK_CAP;
const originalDatabaseUrl = process.env.DATABASE_URL;

function createDailyCounts() {
  const rows = new Map();
  const calls = [];
  let failure = null;

  const sql = async (strings, ...values) => {
    calls.push({ text: strings.join(" "), values: [...values] });
    if (failure) throw failure;
    const day = String(values[0]);
    const cap = values[1];
    if (!rows.has(day)) {
      rows.set(day, 1);
      return [{ count: 1 }];
    }
    const current = rows.get(day);
    if (current < cap) {
      const next = current + 1;
      rows.set(day, next);
      return [{ count: next }];
    }
    return [];
  };

  return {
    sql,
    calls,
    rows,
    fail(error) {
      failure = error;
    }
  };
}

function normalizedSql(call) {
  return call.text.replace(/\s+/g, " ").trim().toLowerCase();
}

describe("daily check cap", { concurrency: 1 }, () => {
  afterEach(() => {
    console.error = originalConsoleError;
    resetDailyCheckCap();
    if (originalCap === undefined) delete process.env.DAILY_CHECK_CAP;
    else process.env.DAILY_CHECK_CAP = originalCap;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  test("an unset or invalid cap uses 2000", () => {
    assert.equal(resolveDailyCheckCap(undefined), DEFAULT_DAILY_CHECK_CAP);
    for (const raw of ["", "  ", "0", "-3", "1.5", "2000abc", "abc", "+8", "9007199254740993"]) {
      assert.equal(resolveDailyCheckCap(raw), DEFAULT_DAILY_CHECK_CAP, raw);
    }
    assert.equal(resolveDailyCheckCap("2000"), 2000);
    assert.equal(resolveDailyCheckCap(" 8 "), 8);
  });

  test("the calendar day follows Asia/Tokyo across midnight", () => {
    assert.equal(jstCalendarDay(new Date("2026-11-29T14:59:59.999Z")), "2026-11-29");
    assert.equal(jstCalendarDay(new Date("2026-11-29T15:00:00.000Z")), "2026-11-30");
    assert.equal(jstCalendarDay(new Date("2026-11-30T14:59:59.999Z")), "2026-11-30");
    assert.equal(jstCalendarDay(new Date("2026-11-30T15:00:00.000Z")), "2026-12-01");
    assert.equal(jstCalendarDay(new Date("2026-12-31T15:00:00.000Z")), "2027-01-01");
  });

  test("one upsert reserves slots until the cap, then stops", async () => {
    const db = createDailyCounts();
    setDailyCheckSql(db.sql);
    setDailyCheckClock(() => new Date("2026-11-30T03:00:00.000Z"));
    process.env.DAILY_CHECK_CAP = "2";

    const first = await tryReserveDailyCheck();
    const second = await tryReserveDailyCheck();
    const third = await tryReserveDailyCheck();

    assert.equal(first.allowed, true);
    assert.equal(first.count, 1);
    assert.equal(second.allowed, true);
    assert.equal(second.count, 2);
    assert.deepEqual(third, {
      allowed: false,
      reserved: false,
      reason: "cap",
      day: "2026-11-30",
      cap: 2
    });
    assert.equal(db.rows.get("2026-11-30"), 2);
    assert.equal(db.calls.length, 3);

    const text = normalizedSql(db.calls[0]);
    assert.match(text, /insert into daily_check_counts \(day, count\)/);
    assert.match(text, /on conflict \(day\) do update/);
    assert.match(text, /set count = daily_check_counts\.count \+ 1/);
    assert.match(text, /where daily_check_counts\.count </);
    assert.match(text, /returning count/);
    assert.equal(text.includes("select"), false);
    assert.deepEqual(db.calls[0].values, ["2026-11-30", 2]);
  });

  test("a new JST day starts the count again", async () => {
    const db = createDailyCounts();
    setDailyCheckSql(db.sql);
    let now = new Date("2026-11-30T14:59:00.000Z");
    setDailyCheckClock(() => now);
    process.env.DAILY_CHECK_CAP = "1";

    assert.equal((await tryReserveDailyCheck()).allowed, true);
    assert.equal((await tryReserveDailyCheck()).allowed, false);

    now = new Date("2026-11-30T15:00:00.000Z");
    const nextDay = await tryReserveDailyCheck();
    assert.equal(nextDay.allowed, true);
    assert.equal(nextDay.day, "2026-12-01");
    assert.equal(db.rows.get("2026-11-30"), 1);
    assert.equal(db.rows.get("2026-12-01"), 1);
    assert.deepEqual(db.calls.at(-1).values, ["2026-12-01", 1]);
  });

  test("a missing table allows the check and logs one fixed line", async () => {
    const logged = [];
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
    const db = createDailyCounts();
    const error = new Error(
      'relation "daily_check_counts" does not exist postgres://user:pass@db/prod STUDENT_TEXT'
    );
    error.code = "42P01";
    db.fail(error);
    setDailyCheckSql(db.sql);

    const result = await tryReserveDailyCheck();
    assert.equal(result.allowed, true);
    assert.equal(result.reason, "missing_table");
    assert.deepEqual(logged, [MISSING_TABLE_LOG]);
    assert.equal(logged.join("\n").includes("STUDENT_TEXT"), false);
    assert.equal(logged.join("\n").includes("postgres://"), false);
  });

  test("a missing-table message without a code still allows the check", async () => {
    console.error = () => {};
    const db = createDailyCounts();
    db.fail(new Error('relation "public.daily_check_counts" does not exist'));
    setDailyCheckSql(db.sql);

    const result = await tryReserveDailyCheck();
    assert.equal(result.allowed, true);
    assert.equal(result.reason, "missing_table");
  });

  test("any other reservation error refuses the check", async () => {
    const logged = [];
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
    const db = createDailyCounts();
    const error = new Error("connection refused postgres://user:pass@db/prod STUDENT_TEXT");
    error.code = "08006";
    db.fail(error);
    setDailyCheckSql(db.sql);
    setDailyCheckClock(() => new Date("2026-11-30T01:00:00.000Z"));

    const result = await tryReserveDailyCheck();
    assert.deepEqual(result, {
      allowed: false,
      reserved: false,
      reason: "error",
      cap: DEFAULT_DAILY_CHECK_CAP
    });
    assert.deepEqual(logged, [RESERVATION_FAILED_LOG]);
    assert.equal(logged.join("\n").includes("STUDENT_TEXT"), false);
    assert.equal(logged.join("\n").includes("postgres://"), false);
  });

  test("a missing column is not treated as a missing table", async () => {
    console.error = () => {};
    const db = createDailyCounts();
    const error = new Error('column "count" of relation "daily_check_counts" does not exist');
    error.code = "42703";
    db.fail(error);
    setDailyCheckSql(db.sql);

    const result = await tryReserveDailyCheck();
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "error");
  });

  test("a broken clock refuses the check", async () => {
    const logged = [];
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
    setDailyCheckSql(createDailyCounts().sql);
    setDailyCheckClock(() => new Date("not-a-date"));

    const result = await tryReserveDailyCheck();
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "error");
    assert.deepEqual(logged, [RESERVATION_FAILED_LOG]);
  });

  test("a database that is not configured allows the check without a query", async () => {
    delete process.env.DATABASE_URL;
    const result = await tryReserveDailyCheck();
    assert.equal(result.allowed, true);
    assert.equal(result.reason, "no_database");
    assert.equal(result.reserved, false);
  });
});
