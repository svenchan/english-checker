import { isDatabaseConfigured } from "./databaseUrl.js";

/**
 * Shared daily cap on Groq checks. The count lives in Neon, one row per
 * Asia/Tokyo day, so it holds across Vercel instances.
 *
 * A missing daily_check_counts table means the migration is not applied yet,
 * and the check continues. Any other reservation error refuses the check.
 */

export const DEFAULT_DAILY_CHECK_CAP = 2000;

const JST_TIME_ZONE = "Asia/Tokyo";
const MISSING_DAILY_COUNT_TABLE = "42P01";
const UNDEFINED_COLUMN = "42703";
const MISSING_TABLE_LOG = "daily_check_counts is missing; allowing the check";
const RESERVATION_FAILED_LOG = "daily check cap reservation failed; refusing the check";
const MISSING_CONTENT_EVAL_COLUMN_LOG =
  "content_eval_count is missing; reserving the daily slot without it";

let clock = () => new Date();
let sqlOverride = null;
let loggedMissingContentEvalColumn = false;

/**
 * Tests install a clock and a fake tagged-template client.
 * Production leaves both unset.
 */
export function setDailyCheckClock(nextClock) {
  if (typeof nextClock === "function") {
    clock = nextClock;
    return;
  }
  const date = nextClock instanceof Date ? nextClock : new Date(nextClock);
  clock = () => date;
}

export function setDailyCheckSql(sql) {
  sqlOverride = typeof sql === "function" ? sql : null;
}

export function resetDailyCheckCap() {
  clock = () => new Date();
  sqlOverride = null;
  loggedMissingContentEvalColumn = false;
}

/**
 * Positive integer from DAILY_CHECK_CAP. Unset or invalid values use 2000.
 * @param {string | undefined} [raw]
 */
export function resolveDailyCheckCap(raw = process.env.DAILY_CHECK_CAP) {
  if (typeof raw !== "string") return DEFAULT_DAILY_CHECK_CAP;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return DEFAULT_DAILY_CHECK_CAP;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || String(value) !== trimmed) {
    return DEFAULT_DAILY_CHECK_CAP;
  }
  return value;
}

/**
 * Calendar day in Asia/Tokyo, YYYY-MM-DD. JST is UTC+9 and has no daylight saving.
 * @param {Date | string | number} [now]
 */
export function jstCalendarDay(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("Invalid daily check clock");
  }

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: JST_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  const year = value("year");
  const month = value("month");
  const day = value("day");
  if (!year || !month || !day) {
    throw new TypeError("Invalid daily check clock");
  }
  return `${year}-${month}-${day}`;
}

function isMissingDailyCountTable(error) {
  if (!error || typeof error !== "object") return false;
  if (String(error.code) === MISSING_DAILY_COUNT_TABLE) return true;
  if (error.code) return false;
  const message = typeof error.message === "string" ? error.message : "";
  return /relation ["'](?:public\.)?daily_check_counts["'] does not exist/i.test(message);
}

function isMissingContentEvalColumn(error) {
  if (!error || typeof error !== "object") return false;
  if (String(error.code) !== UNDEFINED_COLUMN) return false;
  if (error.column === "content_eval_count") return true;
  const message = typeof error.message === "string" ? error.message : "";
  return message.includes("content_eval_count");
}

async function databaseSql() {
  const { getSql } = await import("./db.js");
  return getSql();
}

function refused(cap) {
  console.error(RESERVATION_FAILED_LOG);
  return { allowed: false, reserved: false, reason: "error", cap };
}

/**
 * Atomically take one slot for today, or report that the cap is already met.
 * One statement: insert the day at 1, or increment while count is still under the cap.
 */
export async function tryReserveDailyCheck() {
  const cap = resolveDailyCheckCap();
  let day;
  try {
    day = jstCalendarDay(clock());
  } catch {
    return refused(cap);
  }

  if (!sqlOverride && !isDatabaseConfigured()) {
    return { allowed: true, reserved: false, reason: "no_database", day, cap };
  }

  try {
    const sql = sqlOverride || (await databaseSql());
    const rows = await sql`
      insert into daily_check_counts (day, count)
      values (${day}::date, 1)
      on conflict (day) do update
        set count = daily_check_counts.count + 1
      where daily_check_counts.count < ${cap}
      returning count
    `;

    if (Array.isArray(rows) && rows.length > 0) {
      return {
        allowed: true,
        reserved: true,
        reason: "reserved",
        day,
        cap,
        count: rows[0]?.count ?? null
      };
    }

    return { allowed: false, reserved: false, reason: "cap", day, cap };
  } catch (error) {
    if (isMissingDailyCountTable(error)) {
      console.error(MISSING_TABLE_LOG);
      return { allowed: true, reserved: false, reason: "missing_table", day, cap };
    }
    return refused(cap);
  }
}

/**
 * Reserve one shared daily slot and count it as a content evaluation.
 * `count` is the cap total (grammar checks plus content evaluations).
 * `content_eval_count` is the subset that were content evaluations.
 * One statement does both, so a failure does not increment only one of them.
 * Before the column exists, log once and reserve `count` only, the same
 * statement /api/check uses. A Groq failure after this returns still keeps
 * the slot, matching /api/check.
 */
export async function tryReserveContentEvaluation() {
  const cap = resolveDailyCheckCap();
  let day;
  try {
    day = jstCalendarDay(clock());
  } catch {
    return refused(cap);
  }

  if (!sqlOverride && !isDatabaseConfigured()) {
    return { allowed: true, reserved: false, reason: "no_database", day, cap };
  }

  try {
    const sql = sqlOverride || (await databaseSql());
    const rows = await sql`
      insert into daily_check_counts (day, count, content_eval_count)
      values (${day}::date, 1, 1)
      on conflict (day) do update
        set count = daily_check_counts.count + 1,
            content_eval_count = daily_check_counts.content_eval_count + 1
      where daily_check_counts.count < ${cap}
      returning count, content_eval_count
    `;

    if (Array.isArray(rows) && rows.length > 0) {
      return {
        allowed: true,
        reserved: true,
        reason: "reserved",
        day,
        cap,
        count: rows[0]?.count ?? null,
        contentEvalCount: rows[0]?.content_eval_count ?? null
      };
    }

    return { allowed: false, reserved: false, reason: "cap", day, cap };
  } catch (error) {
    if (isMissingDailyCountTable(error)) {
      console.error(MISSING_TABLE_LOG);
      return { allowed: true, reserved: false, reason: "missing_table", day, cap };
    }
    if (isMissingContentEvalColumn(error)) {
      if (!loggedMissingContentEvalColumn) {
        console.error(MISSING_CONTENT_EVAL_COLUMN_LOG);
        loggedMissingContentEvalColumn = true;
      }
      return tryReserveDailyCheck();
    }
    return refused(cap);
  }
}
