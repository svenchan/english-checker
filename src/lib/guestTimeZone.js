export const FALLBACK_GUEST_TIME_ZONE = "Asia/Tokyo";
export const GUEST_TIME_ZONE_HEADER = "x-guest-timezone";

let supportedTimeZones = null;

function timeZoneSet() {
  if (!supportedTimeZones) {
    supportedTimeZones = new Set(Intl.supportedValuesOf("timeZone"));
  }
  return supportedTimeZones;
}

function dateTimeFormatAccepts(timeZone) {
  try {
    Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * IANA zone from the client, or Asia/Tokyo.
 * Names must be in Intl.supportedValuesOf("timeZone").
 * "UTC" is accepted as well: some runtimes omit it from that list even though
 * DateTimeFormat and browsers use the name.
 * @param {unknown} raw
 */
export function resolveGuestTimeZone(raw) {
  if (typeof raw !== "string") return FALLBACK_GUEST_TIME_ZONE;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 100) return FALLBACK_GUEST_TIME_ZONE;
  if (timeZoneSet().has(trimmed)) return trimmed;
  if ((trimmed === "UTC" || trimmed === "Etc/UTC") && dateTimeFormatAccepts("UTC")) {
    return "UTC";
  }
  return FALLBACK_GUEST_TIME_ZONE;
}

/**
 * Zone the browser will send. Falls back when the runtime cannot name one.
 */
export function browserTimeZone() {
  try {
    return resolveGuestTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return FALLBACK_GUEST_TIME_ZONE;
  }
}

/**
 * Body, then the header, then ?timeZone=. Missing or unknown becomes Asia/Tokyo.
 * @param {{ headers?: { get?: (name: string) => string | null }, url?: string } | null | undefined} req
 * @param {{ timeZone?: unknown } | null | undefined} body
 */
export function readRequestTimeZone(req, body) {
  const fromBody = typeof body?.timeZone === "string" ? body.timeZone : "";
  let fromHeader = "";
  try {
    fromHeader = req?.headers?.get?.(GUEST_TIME_ZONE_HEADER) || "";
  } catch {
    fromHeader = "";
  }
  let fromQuery = "";
  try {
    fromQuery = new URL(req?.url || "http://localhost").searchParams.get("timeZone") || "";
  } catch {
    fromQuery = "";
  }
  return resolveGuestTimeZone(fromBody || fromHeader || fromQuery);
}

function wallClockParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

function offsetMs(date, timeZone) {
  const parts = wallClockParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  return asUtc - date.getTime();
}

function zonedDateTimeToUtc(year, month, day, hour, minute, second, timeZone) {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = wallAsUtc;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = wallAsUtc - offsetMs(new Date(utc), timeZone);
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

function addCalendarDays(year, month, day, days) {
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + days);
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate()
  };
}

function formatYmd(year, month, day) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The guest's current local calendar day and the next local midnight.
 * The midnight instant follows daylight-saving changes.
 * @param {Date | string | number} now
 * @param {string} timeZone
 */
export function guestLocalPeriod(now, timeZone) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("Invalid guest check clock");
  }
  const zone = resolveGuestTimeZone(timeZone);
  const parts = wallClockParts(date, zone);
  const next = addCalendarDays(parts.year, parts.month, parts.day, 1);
  return {
    timeZone: zone,
    localDay: formatYmd(parts.year, parts.month, parts.day),
    resetAt: zonedDateTimeToUtc(next.year, next.month, next.day, 0, 0, 0, zone)
  };
}

/**
 * Month and day of an instant in a guest timezone. 1-based, no leading zeros.
 * @param {Date | string | number} instant
 * @param {string} timeZone
 */
export function localMonthDay(instant, timeZone) {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) return null;
  const zone = resolveGuestTimeZone(timeZone);
  const parts = wallClockParts(date, zone);
  if (!parts.month || !parts.day) return null;
  return { month: parts.month, day: parts.day };
}
