import { isDatabaseConfigured } from "./databaseUrl.js";
import { guestLocalPeriod, resolveGuestTimeZone } from "./guestTimeZone.js";

/**
 * Per-guest daily cap on grammar checks. The count lives in Neon, one row
 * per wc_session_id until the next local midnight, so it holds across
 * Vercel instances. Content evaluation does not use this table.
 *
 * A missing guest_daily_check_counts table means the migration is not applied
 * yet, and the grammar check continues. Any other reservation error refuses
 * the check. The shared daily_check_counts cap is unchanged.
 */

export const DEFAULT_GUEST_DAILY_CHECK_CAP = 20;

const MISSING_TABLE = "42P01";
const MISSING_TABLE_LOG = "guest_daily_check_counts is missing; allowing the check";
const RESERVATION_FAILED_LOG = "guest daily check reservation failed; refusing the check";
const RELEASE_FAILED_LOG = "guest daily check release failed";

let clock = () => new Date();
let sqlOverride = null;
let loggedMissingTable = false;

/**
 * Tests install a clock and a fake tagged-template client.
 * Production leaves both unset.
 */
export function setGuestDailyCheckClock(nextClock) {
  if (typeof nextClock === "function") {
    clock = nextClock;
    return;
  }
  const date = nextClock instanceof Date ? nextClock : new Date(nextClock);
  clock = () => date;
}

export function setGuestDailyCheckSql(sql) {
  sqlOverride = typeof sql === "function" ? sql : null;
}

export function resetGuestDailyCheckCap() {
  clock = () => new Date();
  sqlOverride = null;
  loggedMissingTable = false;
}

function logMissingTable() {
  if (loggedMissingTable) return;
  loggedMissingTable = true;
  console.error(MISSING_TABLE_LOG);
}

/**
 * Positive integer from GUEST_DAILY_CHECK_CAP. Unset or invalid values use 20.
 * @param {string | undefined} [raw]
 */
export function resolveGuestDailyCheckCap(raw = process.env.GUEST_DAILY_CHECK_CAP) {
  if (typeof raw !== "string") return DEFAULT_GUEST_DAILY_CHECK_CAP;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return DEFAULT_GUEST_DAILY_CHECK_CAP;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || String(value) !== trimmed) {
    return DEFAULT_GUEST_DAILY_CHECK_CAP;
  }
  return value;
}

/**
 * @param {number} cap
 * @param {number} used
 * @param {Date | string} resetAt
 */
export function toGuestLimit(cap, used, resetAt) {
  const safeUsed = Number.isFinite(Number(used)) ? Math.max(0, Math.trunc(Number(used))) : 0;
  const resetDate = resetAt instanceof Date ? resetAt : new Date(resetAt);
  return {
    limit: cap,
    used: safeUsed,
    remaining: Math.max(0, cap - safeUsed),
    resetAt: resetDate.toISOString()
  };
}

function isMissingGuestTable(error) {
  if (!error || typeof error !== "object") return false;
  if (String(error.code) === MISSING_TABLE) return true;
  if (error.code) return false;
  const message = typeof error.message === "string" ? error.message : "";
  return /relation ["'](?:public\.)?guest_daily_check_counts["'] does not exist/i.test(message);
}

async function databaseSql() {
  const { getSql } = await import("./db.js");
  return getSql();
}

function openLimit(cap, period, reason) {
  return {
    allowed: true,
    reserved: false,
    reason,
    cap,
    count: 0,
    resetAt: period.resetAt.toISOString(),
    timeZone: period.timeZone,
    localDay: period.localDay,
    guestLimit: toGuestLimit(cap, 0, period.resetAt)
  };
}

function refused(cap) {
  console.error(RESERVATION_FAILED_LOG);
  return {
    allowed: false,
    reserved: false,
    reason: "error",
    cap,
    guestLimit: null
  };
}

function periodOrRefused(cap, timeZone) {
  try {
    return { cap, period: guestLocalPeriod(clock(), resolveGuestTimeZone(timeZone)) };
  } catch {
    return { cap, period: null };
  }
}

/**
 * Read the open period. Does not insert or increment.
 * @param {{ sessionId?: string, timeZone?: string }} input
 */
export async function readGuestDailyLimit({ sessionId, timeZone } = {}) {
  const cap = resolveGuestDailyCheckCap();
  const timed = periodOrRefused(cap, timeZone);
  if (!timed.period) return refused(cap);
  const { period } = timed;

  if (!sessionId || (!sqlOverride && !isDatabaseConfigured())) {
    return openLimit(cap, period, sessionId ? "no_database" : "no_session");
  }

  try {
    const sql = sqlOverride || (await databaseSql());
    const now = clock();
    // Bindings, in order: sessionId, now.
    const rows = await sql`
      select count, reset_at, time_zone, local_day
      from public.guest_daily_check_counts
      where session_id = ${sessionId}
        and reset_at > ${now}::timestamptz
      order by reset_at desc
      limit 1
    `;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return openLimit(cap, period, "none");
    const resetAt = row.reset_at instanceof Date ? row.reset_at : new Date(row.reset_at);
    const count = Number(row.count) || 0;
    return {
      allowed: count < cap,
      reserved: false,
      reason: "read",
      cap,
      count,
      resetAt: resetAt.toISOString(),
      timeZone: typeof row.time_zone === "string" ? row.time_zone : period.timeZone,
      localDay: row.local_day ?? period.localDay,
      guestLimit: toGuestLimit(cap, count, resetAt)
    };
  } catch (error) {
    if (isMissingGuestTable(error)) {
      logMissingTable();
      return openLimit(cap, period, "missing_table");
    }
    return refused(cap);
  }
}

/**
 * Atomically take one grammar-check slot for this guest's open local day.
 * One statement: keep the locked timezone until reset_at, otherwise start
 * the requested period, and increment only while count is still under the cap.
 * @param {{ sessionId?: string, timeZone?: string }} input
 */
export async function tryReserveGuestDailyCheck({ sessionId, timeZone } = {}) {
  const cap = resolveGuestDailyCheckCap();
  const timed = periodOrRefused(cap, timeZone);
  if (!timed.period) return refused(cap);
  const { period } = timed;

  if (!sessionId) return openLimit(cap, period, "no_session");
  if (!sqlOverride && !isDatabaseConfigured()) return openLimit(cap, period, "no_database");

  try {
    const sql = sqlOverride || (await databaseSql());
    const now = clock();
    // Bindings, in order: sessionId, now, resetAt, timeZone, localDay, cap.
    const rows = await sql`
      with input as (
        select
          ${sessionId}::text as session_id,
          ${now}::timestamptz as as_of,
          ${period.resetAt}::timestamptz as reset_at,
          ${period.timeZone}::text as time_zone,
          ${period.localDay}::date as local_day
      ),
      open_period as (
        select
          guest_daily_check_counts.reset_at,
          guest_daily_check_counts.time_zone,
          guest_daily_check_counts.local_day,
          guest_daily_check_counts.count
        from public.guest_daily_check_counts
        join input
          on guest_daily_check_counts.session_id = input.session_id
        where guest_daily_check_counts.reset_at > input.as_of
        order by guest_daily_check_counts.reset_at desc
        limit 1
      ),
      chosen as (
        select
          input.session_id,
          coalesce(open_period.reset_at, input.reset_at) as reset_at,
          coalesce(open_period.time_zone, input.time_zone) as time_zone,
          coalesce(open_period.local_day, input.local_day) as local_day,
          open_period.count as open_count
        from input
        left join open_period on true
      ),
      upserted as (
        insert into public.guest_daily_check_counts (
          session_id,
          reset_at,
          time_zone,
          local_day,
          count
        )
        select
          chosen.session_id,
          chosen.reset_at,
          chosen.time_zone,
          chosen.local_day,
          1
        from chosen
        on conflict (session_id, reset_at) do update
          set count = guest_daily_check_counts.count + 1,
              updated_at = now()
          where guest_daily_check_counts.count < ${cap}
        returning count, reset_at, time_zone, local_day
      )
      select
        coalesce(upserted.count, chosen.open_count, 0) as count,
        coalesce(upserted.reset_at, chosen.reset_at) as reset_at,
        coalesce(upserted.time_zone, chosen.time_zone) as time_zone,
        coalesce(upserted.local_day, chosen.local_day) as local_day,
        (upserted.count is not null) as reserved
      from chosen
      left join upserted on true
    `;

    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return refused(cap);

    const reserved = row.reserved === true || row.reserved === "t";
    const count = Number(row.count);
    const resetAt = row.reset_at instanceof Date ? row.reset_at : new Date(row.reset_at);
    if (!Number.isFinite(count) || Number.isNaN(resetAt.getTime())) return refused(cap);

    const result = {
      allowed: reserved,
      reserved,
      reason: reserved ? "reserved" : "cap",
      cap,
      count,
      resetAt: resetAt.toISOString(),
      timeZone: typeof row.time_zone === "string" ? row.time_zone : period.timeZone,
      localDay: row.local_day ?? period.localDay,
      guestLimit: toGuestLimit(cap, count, resetAt)
    };

    if (reserved) return result;
    if (count >= cap) return result;
    return refused(cap);
  } catch (error) {
    if (isMissingGuestTable(error)) {
      logMissingTable();
      return openLimit(cap, period, "missing_table");
    }
    return refused(cap);
  }
}

/**
 * Give back a slot after the shared daily cap refuses the check.
 * A Groq failure does not call this.
 * @param {{ sessionId?: string, resetAt?: string | Date }} input
 */
export async function releaseGuestDailyCheck({ sessionId, resetAt } = {}) {
  if (!sessionId || !resetAt) return { released: false };
  if (!sqlOverride && !isDatabaseConfigured()) return { released: false, reason: "no_database" };

  try {
    const sql = sqlOverride || (await databaseSql());
    const resetDate = resetAt instanceof Date ? resetAt : new Date(resetAt);
    // Bindings, in order: sessionId, resetAt.
    const rows = await sql`
      update public.guest_daily_check_counts
      set count = guest_daily_check_counts.count - 1,
          updated_at = now()
      where session_id = ${sessionId}
        and reset_at = ${resetDate}::timestamptz
        and count > 0
      returning count, reset_at
    `;
    const row = Array.isArray(rows) ? rows[0] : null;
    return { released: Boolean(row), count: row ? Number(row.count) : null };
  } catch (error) {
    if (!isMissingGuestTable(error)) console.error(RELEASE_FAILED_LOG);
    return { released: false, reason: "error" };
  }
}
