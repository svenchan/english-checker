import { getSql } from "@/lib/db";
import { isDatabaseConfigured } from "@/lib/databaseUrl";
import { CHECKER_MODES } from "@/config/testMode";

const SIDEBAR_LIMIT = 20;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

function displayCreatedAt(value) {
  if (value instanceof Date) return value.toISOString();
  return value;
}

function serializeCheck(row) {
  const createdAt = displayCreatedAt(row.created_at);
  const cursorCreatedAt =
    typeof row.cursor_created_at === "string" && row.cursor_created_at
      ? row.cursor_created_at
      : createdAt;
  return {
    id: row.id,
    createdAt,
    cursorCreatedAt,
    studentText: row.student_text ?? "",
    topicText: row.topic_text ?? null,
    mode: row.mode,
    status: row.status,
    feedback: row.feedback ?? {}
  };
}

function offsetMinutes(zone) {
  if (zone === "Z") return 0;
  const sign = zone.startsWith("-") ? -1 : 1;
  const [hours, minutes] = zone.slice(1).split(":");
  const hour = Number(hours);
  const minute = Number(minutes);
  if (hour > 23 || minute > 59) return null;
  return sign * (hour * 60 + minute);
}

function parseTimestamp(value) {
  const match = TIMESTAMP_RE.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] ?? "";
  const zone = match[8];
  const offset = offsetMinutes(zone);
  if (offset === null) return null;

  // Date keeps milliseconds only. The returned text keeps all six microsecond digits.
  const micro = Number((fraction ?? "").padEnd(6, "0").slice(0, 6));
  const utcMillis = Date.UTC(year, month - 1, day, hour, minute - offset, second);
  if (Number.isNaN(utcMillis)) return null;

  const zoned = new Date(utcMillis + offset * 60_000);
  if (
    zoned.getUTCFullYear() !== year ||
    zoned.getUTCMonth() + 1 !== month ||
    zoned.getUTCDate() !== day ||
    zoned.getUTCHours() !== hour ||
    zoned.getUTCMinutes() !== minute ||
    zoned.getUTCSeconds() !== second
  ) {
    return null;
  }

  const utc = new Date(utcMillis);
  const pad = (value) => String(value).padStart(2, "0");
  return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}T${pad(utc.getUTCHours())}:${pad(utc.getUTCMinutes())}:${pad(utc.getUTCSeconds())}.${String(micro).padStart(6, "0")}Z`;
}

/**
 * `created_at` as UTC text with microsecond precision, then a comma, then a uuid.
 * Invalid input returns null so the caller can show the first page.
 * `createdAt` is the text passed to `timestamptz`, not a Date, so microseconds survive.
 */
export function parseCheckCursor(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const comma = trimmed.indexOf(",");
  if (comma <= 0 || comma !== trimmed.lastIndexOf(",")) return null;

  const createdAt = parseTimestamp(trimmed.slice(0, comma).trim());
  const id = trimmed.slice(comma + 1).trim();
  if (!createdAt || !UUID_RE.test(id)) return null;
  return { createdAt, id };
}

function modeValue(filter) {
  if (filter === CHECKER_MODES.TEST || filter === CHECKER_MODES.PRACTICE) return filter;
  return null;
}

function cursorDirection(before, after) {
  const beforeText = typeof before === "string" ? before.trim() : "";
  const afterText = typeof after === "string" ? after.trim() : "";
  const beforeProvided = beforeText !== "";
  const afterProvided = afterText !== "";

  // Neither cursor, or both at once, is the first page.
  if (beforeProvided === afterProvided) {
    return { direction: "first", cursor: null };
  }

  const cursor = parseCheckCursor(beforeProvided ? beforeText : afterText);
  if (!cursor) return { direction: "first", cursor: null };
  return { direction: beforeProvided ? "before" : "after", cursor };
}

// Cast through text. postgres.js rewrites a timestamptz parameter with Date#toISOString(),
// which drops microseconds. The text cast keeps the full cursor for Postgres to parse.
async function queryChecks(sql, { mode, direction, cursor, fetchLimit }) {
  if (direction === "before" && mode) {
    return sql`
      select id, created_at, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at, student_text, topic_text, mode, status, feedback
      from checks
      where mode = ${mode}
        and (created_at, id) < (${cursor.createdAt}::text::timestamptz, ${cursor.id}::uuid)
      order by created_at desc, id desc
      limit ${fetchLimit}
    `;
  }

  if (direction === "before") {
    return sql`
      select id, created_at, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at, student_text, topic_text, mode, status, feedback
      from checks
      where (created_at, id) < (${cursor.createdAt}::text::timestamptz, ${cursor.id}::uuid)
      order by created_at desc, id desc
      limit ${fetchLimit}
    `;
  }

  if (direction === "after" && mode) {
    return sql`
      select id, created_at, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at, student_text, topic_text, mode, status, feedback
      from checks
      where mode = ${mode}
        and (created_at, id) > (${cursor.createdAt}::text::timestamptz, ${cursor.id}::uuid)
      order by created_at asc, id asc
      limit ${fetchLimit}
    `;
  }

  if (direction === "after") {
    return sql`
      select id, created_at, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at, student_text, topic_text, mode, status, feedback
      from checks
      where (created_at, id) > (${cursor.createdAt}::text::timestamptz, ${cursor.id}::uuid)
      order by created_at asc, id asc
      limit ${fetchLimit}
    `;
  }

  if (mode) {
    return sql`
      select id, created_at, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at, student_text, topic_text, mode, status, feedback
      from checks
      where mode = ${mode}
      order by created_at desc, id desc
      limit ${fetchLimit}
    `;
  }

  return sql`
    select id, created_at, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_at, student_text, topic_text, mode, status, feedback
    from checks
    order by created_at desc, id desc
    limit ${fetchLimit}
  `;
}

function pageOf(rows, { direction, pageSize }) {
  const hasExtra = rows.length > pageSize;
  const pageRows = rows.slice(0, pageSize);
  if (direction === "after") pageRows.reverse();

  const hasOlder = direction === "after" ? true : hasExtra;
  const hasNewer = direction === "first" ? false : direction === "after" ? hasExtra : true;

  return {
    checks: pageRows.map(serializeCheck),
    loadError: false,
    disabled: false,
    hasOlder,
    hasNewer
  };
}

/**
 * One page of checks, newest first. `sql` is optional so tests can pass a
 * fake client. The teacher page does not.
 */
export async function fetchChecks({
  filter = "all",
  limit = SIDEBAR_LIMIT,
  before = null,
  after = null,
  sql = null
} = {}) {
  if (!sql && !isDatabaseConfigured()) {
    return { checks: [], loadError: false, disabled: true, hasOlder: false, hasNewer: false };
  }

  const pageSize = limit;
  const { direction, cursor } = cursorDirection(before, after);
  const mode = modeValue(filter);

  try {
    const db = sql ?? getSql();
    const rows = await queryChecks(db, {
      mode,
      direction,
      cursor,
      fetchLimit: pageSize + 1
    });
    return pageOf(rows, { direction, pageSize });
  } catch (error) {
    console.error("Failed to load checks:", error);
    return { checks: [], loadError: true, disabled: false, hasOlder: false, hasNewer: false };
  }
}

export async function fetchCheckById(id) {
  if (!isDatabaseConfigured() || !id) {
    return null;
  }

  try {
    const sql = getSql();
    const rows = await sql`
      select id, created_at, student_text, topic_text, mode, status, feedback
      from checks
      where id = ${id}
      limit 1
    `;
    return rows[0] ? serializeCheck(rows[0]) : null;
  } catch (error) {
    console.error("Failed to load check:", error);
    return null;
  }
}
