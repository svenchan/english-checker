import { randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { metricModel } from "./checkMetrics.js";
import { jstCalendarDay } from "./dailyCheckCap.js";
import { getSql, isDatabaseConfigured } from "./db.js";

/**
 * Operational alerts. One GitHub issue per alert type per Asia/Tokyo day.
 * The issue body is an allowlist: type, JST time, environment, counts,
 * duration, model id, cap, and a short error code. Student writing, topics,
 * feedback, names, identifiers, IP addresses, request bodies, raw Groq
 * errors, and secrets are never copied in.
 *
 * Failures are swallowed. A missing token does not write alert_events.
 */

export const GITHUB_TIMEOUT_MS = 5000;
export const SLOW_CHECK_MS = 20000;
export const DEFAULT_ALERT_REPO = "svenchan/english-checker";

const ALERT_LABEL = "alert";
const MISSING_TABLE = "42P01";
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const MISSING_TOKEN_LOG = "ALERT_GITHUB_TOKEN is unset; skipping alert";

const ALERT_TYPES = new Set([
  "check_error",
  "fallback_used",
  "slow_check",
  "cap_80",
  "cap_100",
  "groq_blocked",
  "test_alert"
]);

const ERROR_CODES = new Set([
  "blocked_api_access",
  "rate_limited",
  "check_failed",
  "exception"
]);

const ENVIRONMENTS = new Set(["production", "preview", "development"]);

const SKIPPED_REASONS = new Set([
  "missing_token",
  "missing_table",
  "missing_cron_secret",
  "unauthorized",
  "duplicate",
  "github_error",
  "invalid_repo",
  "invalid_alert",
  "no_database",
  "dedup_error",
  "error"
]);

let sqlOverride = null;
let fetchOverride = null;
let tail = Promise.resolve();

/**
 * Tests install a fake database client and fetch.
 * Production leaves both unset.
 */
export function setAlertSql(sql) {
  sqlOverride = typeof sql === "function" ? sql : null;
}

export function setAlertFetch(fetchImpl) {
  fetchOverride = typeof fetchImpl === "function" ? fetchImpl : null;
}

export function resetAlerts() {
  sqlOverride = null;
  fetchOverride = null;
  tail = Promise.resolve();
}

/** Resolves when alert work scheduled so far has finished. Tests use this. */
export function flushScheduledAlerts() {
  return tail;
}

function track(work) {
  const followed = Promise.resolve(work).catch((error) => {
    logAlertFailure(error, "run");
  });
  tail = tail.then(() => followed, () => followed);
  return followed;
}

/**
 * Run alert work after the response. next/server after() throws outside a
 * request, including unit tests. That throw must not change the response,
 * so the same work is started without being awaited.
 */
export function scheduleAlertWork(task) {
  const run = () => track(Promise.resolve().then(task));
  try {
    after(run);
  } catch {
    run();
  }
}

export function scheduleCheckAlerts(input) {
  try {
    if (evaluateAlertConditions(input).length === 0) return;
    const safe = safeAlertInput(input);
    scheduleAlertWork(() => emitCheckAlerts(safe));
  } catch (error) {
    logAlertFailure(error, "schedule");
  }
}

function logAlertFailure(error, context) {
  const code =
    error && typeof error === "object" && typeof error.code === "string" ? error.code : "";
  const safeCode = /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : "error";
  const where = typeof context === "string" && /^[a-z0-9_]{1,32}$/.test(context) ? context : "alert";
  console.error("alert failed", where, safeCode);
}

function safeInteger(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function nonNegativeInteger(value) {
  const parsed = safeInteger(value);
  if (parsed == null || parsed < 0) return null;
  return parsed;
}

function positiveInteger(value) {
  const parsed = safeInteger(value);
  if (parsed == null || parsed <= 0) return null;
  return parsed;
}

export function sanitizeAlertType(value) {
  return typeof value === "string" && ALERT_TYPES.has(value) ? value : "unknown";
}

export function sanitizeEnvironment(value) {
  return typeof value === "string" && ENVIRONMENTS.has(value) ? value : "unknown";
}

export function sanitizeErrorCode(value) {
  return typeof value === "string" && ERROR_CODES.has(value) ? value : null;
}

function safeAlertInput(input) {
  const source = input && typeof input === "object" ? input : {};
  return {
    status: source.status,
    usedFallback: source.usedFallback,
    durationMs: source.durationMs,
    model: source.model,
    count: source.count,
    cap: source.cap,
    errorCode: source.errorCode,
    groqBlocked: source.groqBlocked,
    now: source.now instanceof Date ? source.now : undefined,
    environment: source.environment
  };
}

/**
 * Alert types for one saved check.
 * too_short is not an error. 80% uses integer arithmetic (count/cap >= 4/5).
 * A duration of exactly 20000ms is slow. The cap boundary is exact too.
 */
export function evaluateAlertConditions(input) {
  const source = input && typeof input === "object" ? input : {};
  const alerts = [];
  if (source.status === "error") alerts.push("check_error");
  if (source.usedFallback === true) alerts.push("fallback_used");

  const duration = nonNegativeInteger(source.durationMs);
  if (duration != null && duration >= SLOW_CHECK_MS) alerts.push("slow_check");

  const cap = positiveInteger(source.cap);
  const count = nonNegativeInteger(source.count);
  if (cap != null && count != null) {
    if (BigInt(count) * 5n >= BigInt(cap) * 4n) alerts.push("cap_80");
    if (count >= cap) alerts.push("cap_100");
  }

  if (source.groqBlocked === true) alerts.push("groq_blocked");
  return alerts;
}

export function jstTimestamp(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return null;
  let day;
  try {
    day = jstCalendarDay(date);
  } catch {
    return null;
  }
  const shifted = new Date(date.getTime() + JST_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
  if (shifted.toISOString().slice(0, 10) !== day) return null;
  return `${day}T${hh}:${mm}:${ss}+09:00`;
}

/** YYYY-MM-DD that is a real calendar day. Used as the alert_events day. */
export function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const date = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || date < 1) return false;
  const utc = new Date(Date.UTC(year, month - 1, date));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === date
  );
}

/**
 * Issue body. Only the allowlisted operational fields are read.
 * Anything else on the object is ignored, including writing and secrets.
 */
export function buildAlertIssueBody(input) {
  const source = input && typeof input === "object" ? input : {};
  const stamp = jstTimestamp(source.now instanceof Date ? source.now : new Date());
  const lines = [
    `type: ${sanitizeAlertType(source.type)}`,
    `time_jst: ${stamp ?? "unknown"}`,
    `environment: ${sanitizeEnvironment(source.environment)}`
  ];
  const count = nonNegativeInteger(source.count);
  const cap = positiveInteger(source.cap);
  const duration = nonNegativeInteger(source.durationMs);
  const model = metricModel(source.model);
  const errorCode = sanitizeErrorCode(source.errorCode);
  if (count != null) lines.push(`count: ${count}`);
  if (cap != null) lines.push(`cap: ${cap}`);
  if (duration != null) lines.push(`duration_ms: ${duration}`);
  if (model) lines.push(`model: ${model}`);
  if (errorCode) lines.push(`error_code: ${errorCode}`);
  return lines.join("\n");
}

export function buildAlertIssueTitle(input) {
  const source = input && typeof input === "object" ? input : {};
  const stamp = jstTimestamp(source.now instanceof Date ? source.now : new Date());
  const day = stamp ? stamp.slice(0, 10) : "unknown";
  return `[alert] ${sanitizeAlertType(source.type)} on ${day} (${sanitizeEnvironment(source.environment)})`;
}

export function testAlertKey(force) {
  if (force === true) return `test_alert:${randomUUID()}`;
  return "test_alert";
}

function presentedBearer(authorization) {
  if (typeof authorization !== "string") return "";
  const prefix = "Bearer ";
  if (!authorization.startsWith(prefix)) return "";
  return authorization.slice(prefix.length);
}

/** Constant-time compare of an Authorization header with the cron secret. */
export function bearerTokenMatches(authorization, secret) {
  if (typeof secret !== "string" || secret.length === 0) return false;
  const left = Buffer.from(presentedBearer(authorization));
  const right = Buffer.from(secret);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}

/** Trimmed CRON_SECRET. Empty when unset, so callers can answer 503. */
export function readCronSecret() {
  const raw = process.env.CRON_SECRET;
  if (typeof raw !== "string") return "";
  return raw.trim();
}

export function alertResultJson(result) {
  const created = result?.created === true;
  const body = { created };
  if (
    created &&
    Number.isInteger(result.issueNumber) &&
    result.issueNumber > 0 &&
    result.issueNumber <= 2147483647
  ) {
    body.issue_number = result.issueNumber;
  }
  if (
    !created &&
    typeof result?.skippedReason === "string" &&
    SKIPPED_REASONS.has(result.skippedReason)
  ) {
    body.skipped_reason = result.skippedReason;
  }
  return body;
}

function hasControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function alertGithubToken() {
  const raw = process.env.ALERT_GITHUB_TOKEN;
  if (typeof raw !== "string") return null;
  const token = raw.trim();
  if (!token || token.length > 512 || hasControlChar(token)) return null;
  return token;
}

function alertGithubRepo() {
  const raw = process.env.ALERT_GITHUB_REPO;
  const value = typeof raw === "string" && raw.trim() ? raw.trim() : DEFAULT_ALERT_REPO;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) return null;
  return value;
}

function sanitizeAlertKey(value, type) {
  if (typeof value === "string" && ALERT_TYPES.has(value)) return value;
  if (
    type === "test_alert" &&
    typeof value === "string" &&
    /^test_alert:[0-9a-f-]{36}$/.test(value)
  ) {
    return value;
  }
  return null;
}

async function resolveSql(explicit) {
  if (typeof explicit === "function") return explicit;
  if (sqlOverride) return sqlOverride;
  if (!isDatabaseConfigured()) return null;
  return getSql();
}

function resolveFetch(explicit) {
  if (typeof explicit === "function") return explicit;
  if (fetchOverride) return fetchOverride;
  return globalThis.fetch;
}

function isMissingAlertTable(error) {
  return Boolean(error && typeof error === "object" && String(error.code) === MISSING_TABLE);
}

function httpStatus(response) {
  const status = response?.status;
  return Number.isInteger(status) ? status : null;
}

function issueNumberFrom(data) {
  const number = data && typeof data === "object" ? data.number : null;
  if (!Number.isInteger(number) || number <= 0 || number > 2147483647) return null;
  return number;
}

function githubFetch(url, { token, method, body, fetchImpl }) {
  return fetchImpl(url, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "english-checker-alerts",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    body: body == null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS)
  });
}

async function openGithubIssue({ repo, token, title, body, fetchImpl }) {
  const labelUrl = `https://api.github.com/repos/${repo}/labels`;
  const issueUrl = `https://api.github.com/repos/${repo}/issues`;
  let labelReady = false;

  try {
    const labelResponse = await githubFetch(labelUrl, {
      token,
      method: "POST",
      fetchImpl,
      body: {
        name: ALERT_LABEL,
        color: "b60205",
        description: "Operational alert"
      }
    });
    labelReady = Boolean(labelResponse && (labelResponse.ok || labelResponse.status === 422));
  } catch {
    labelReady = false;
  }

  const withLabel = { title, body, labels: [ALERT_LABEL] };
  const withoutLabel = { title, body };
  let response;
  try {
    response = await githubFetch(issueUrl, {
      token,
      method: "POST",
      fetchImpl,
      body: labelReady ? withLabel : withoutLabel
    });
  } catch {
    return { ok: false };
  }

  // The label may have been rejected after we thought it existed.
  // Creating the issue still has to succeed without it.
  if (response && labelReady && response.status === 422) {
    try {
      response = await githubFetch(issueUrl, {
        token,
        method: "POST",
        fetchImpl,
        body: withoutLabel
      });
    } catch {
      return { ok: false };
    }
  }

  if (!response || !response.ok) {
    return { ok: false, status: httpStatus(response) };
  }

  const data = await response.json().catch(() => null);
  return { ok: true, issueNumber: issueNumberFrom(data) };
}

function missingTokenResult() {
  console.info(MISSING_TOKEN_LOG);
  return { created: false, skippedReason: "missing_token" };
}

/**
 * Insert one alert_events row. Empty means the slot was already taken.
 * Postgres 42P01 is a skip, not a throw.
 */
async function claimAlertSlot(sql, alertKey, day) {
  let rows;
  try {
    rows = await sql`
      insert into alert_events (alert_key, day)
      values (${alertKey}, ${day}::date)
      on conflict (alert_key, day) do nothing
      returning alert_key
    `;
  } catch (error) {
    if (isMissingAlertTable(error)) {
      console.error("alert_events is missing; skipping alert");
      return { ok: false, skippedReason: "missing_table" };
    }
    logAlertFailure(error, "dedup");
    return { ok: false, skippedReason: "dedup_error" };
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, skippedReason: "duplicate" };
  }
  return { ok: true };
}

async function publishAlertIssue({ sql, token, repo, fetchImpl, alertKey, day, title, body, logType }) {
  let opened;
  try {
    opened = await openGithubIssue({
      repo,
      token,
      title,
      body,
      fetchImpl
    });
  } catch (error) {
    logAlertFailure(error, "github");
    return { created: false, skippedReason: "github_error" };
  }

  if (!opened.ok) {
    const status = Number.isInteger(opened.status) ? opened.status : "error";
    const label =
      typeof logType === "string" && /^[a-z0-9_]{1,32}$/.test(logType) ? logType : "alert";
    console.error("alert issue was not created", label, status);
    return { created: false, skippedReason: "github_error" };
  }

  if (Number.isInteger(opened.issueNumber)) {
    try {
      await sql`
        update alert_events
        set issue_number = ${opened.issueNumber}
        where alert_key = ${alertKey} and day = ${day}::date
      `;
    } catch (error) {
      logAlertFailure(error, "issue_number");
    }
  }

  const result = { created: true };
  if (Number.isInteger(opened.issueNumber)) result.issueNumber = opened.issueNumber;
  return result;
}

function skipped(reason) {
  return { created: false, skippedReason: reason };
}

/**
 * Claim today's slot, then open one issue. A conflict does not open another.
 * GitHub errors are returned, not thrown. Postgres 42P01 skips the alert.
 */
export async function emitAlert(input = {}, deps = {}) {
  const source = input && typeof input === "object" ? input : {};
  const type = sanitizeAlertType(source.type);
  const alertKey = sanitizeAlertKey(source.alertKey ?? source.type, source.type);
  if (!alertKey || type === "unknown") {
    return skipped("invalid_alert");
  }

  const token = alertGithubToken();
  if (!token) return missingTokenResult();

  const repo = alertGithubRepo();
  if (!repo) {
    console.error("ALERT_GITHUB_REPO is invalid; skipping alert");
    return skipped("invalid_repo");
  }

  const now = source.now instanceof Date ? source.now : new Date();
  let day;
  try {
    day = jstCalendarDay(now);
  } catch {
    return skipped("invalid_alert");
  }

  let sql;
  try {
    sql = await resolveSql(deps.sql);
  } catch (error) {
    logAlertFailure(error, "database");
    return skipped("no_database");
  }
  if (!sql) {
    console.info("alert database is not configured; skipping alert");
    return skipped("no_database");
  }

  const claimed = await claimAlertSlot(sql, alertKey, day);
  if (!claimed.ok) return skipped(claimed.skippedReason);

  const environment = source.environment ?? process.env.VERCEL_ENV;
  const title = buildAlertIssueTitle({ type, now, environment });
  const body = buildAlertIssueBody({
    type,
    now,
    environment,
    count: source.count,
    cap: source.cap,
    durationMs: source.durationMs,
    model: source.model,
    errorCode: source.errorCode
  });

  return publishAlertIssue({
    sql,
    token,
    repo,
    fetchImpl: resolveFetch(deps.fetchImpl),
    alertKey,
    day,
    title,
    body,
    logType: type
  });
}

export function digestAlertKey(force) {
  if (force === true) return `digest:${randomUUID()}`;
  return "digest";
}

function sanitizeDigestKey(value) {
  if (value === "digest") return value;
  if (typeof value === "string" && /^digest:[0-9a-f-]{36}$/.test(value)) return value;
  return null;
}

function digestIssueText(value, max, allowNewlines) {
  if (typeof value !== "string" || value.length === 0 || value.length > max) return null;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowNewlines && code === 10) continue;
    if (code <= 31 || code === 127) return null;
  }
  return value;
}

/**
 * Claim (alert_key, stats day) and open one digest issue.
 * The title and body are already allowlisted by the caller.
 * A missing token does not write alert_events. GitHub errors are not thrown.
 */
export async function emitDigestIssue(input = {}, deps = {}) {
  const source = input && typeof input === "object" ? input : {};
  const alertKey = sanitizeDigestKey(source.alertKey);
  const day = isIsoDate(source.day) ? source.day : null;
  const title = digestIssueText(source.title, 240, false);
  const body = digestIssueText(source.body, 8000, true);
  if (!alertKey || !day || !title || !body) return skipped("invalid_alert");

  const token = alertGithubToken();
  if (!token) return missingTokenResult();

  const repo = alertGithubRepo();
  if (!repo) {
    console.error("ALERT_GITHUB_REPO is invalid; skipping alert");
    return skipped("invalid_repo");
  }

  let sql;
  try {
    sql = await resolveSql(deps.sql);
  } catch (error) {
    logAlertFailure(error, "database");
    return skipped("no_database");
  }
  if (!sql) {
    console.info("alert database is not configured; skipping alert");
    return skipped("no_database");
  }

  const claimed = await claimAlertSlot(sql, alertKey, day);
  if (!claimed.ok) return skipped(claimed.skippedReason);

  return publishAlertIssue({
    sql,
    token,
    repo,
    fetchImpl: resolveFetch(deps.fetchImpl),
    alertKey,
    day,
    title,
    body,
    logType: "digest"
  });
}

/**
 * Open one issue per matching condition. A missing token logs once for the
 * whole check and does not write alert_events.
 */
export async function emitCheckAlerts(input = {}, deps = {}) {
  const safe = safeAlertInput(input);
  const types = evaluateAlertConditions(safe);
  if (types.length === 0) return [];
  if (!alertGithubToken()) {
    missingTokenResult();
    return types.map(() => ({ created: false, skippedReason: "missing_token" }));
  }

  const results = [];
  for (const type of types) {
    results.push(
      await emitAlert(
        {
          ...safe,
          type,
          alertKey: type
        },
        deps
      )
    );
  }
  return results;
}
