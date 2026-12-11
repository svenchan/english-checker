import { jstCalendarDay, resolveDailyCheckCap } from "./dailyCheckCap.js";
import { getSql, isDatabaseConfigured } from "./db.js";
import {
  SLOW_CHECK_MS,
  digestAlertKey,
  emitDigestIssue,
  isIsoDate,
  jstTimestamp,
  sanitizeEnvironment
} from "./alerts.js";

/**
 * Once-a-day digest. Read yesterday's aggregates and open one GitHub issue
 * when a threshold is crossed. The issue body is an allowlist of those
 * numbers. Student writing, topics, and feedback are never selected.
 * A healthy day does not write alert_events and does not call GitHub.
 *
 * Thresholds live here. A digest is posted when any one of them is met.
 * errors and fallback are >=. Slow duration is >=, the same 20000ms as a
 * slow check. Cap usage is >= 4/5. The reservation gap is strict: the
 * reserved count must exceed saved checks by more than 5 and by more than 10%.
 */
export const DIGEST_THRESHOLDS = Object.freeze({
  errorsAtLeast: 1,
  fallbackAtLeast: 1,
  slowDurationMs: SLOW_CHECK_MS,
  capNumerator: 4,
  capDenominator: 5,
  gapNumerator: 1,
  gapDenominator: 10,
  gapCountGreaterThan: 5
});

/** Nano-USD per token. $0.075 and $0.30 per 1,000,000 tokens. An estimate. */
const INPUT_NANO_USD_PER_TOKEN = 75n;
const OUTPUT_NANO_USD_PER_TOKEN = 300n;

export const DIGEST_COST_BASIS = "estimate";

const CONDITION_IDS = ["errors", "fallback", "slow_check", "cap_80", "reservation_gap"];

const DIGEST_REASONS = new Set([
  "healthy",
  "duplicate",
  "missing_token",
  "missing_table",
  "missing_cron_secret",
  "unauthorized",
  "github_error",
  "invalid_repo",
  "invalid_day",
  "no_database",
  "dedup_error",
  "error"
]);

const MISSING_TABLE = "42P01";
const UNDEFINED_COLUMN = "42703";
const MISSING_CONTENT_EVAL_COLUMN_LOG =
  "content_eval_count is missing; digest treats it as 0";
const CONTENT_TOKEN_COLUMNS = ["content_prompt_tokens", "content_completion_tokens"];
const MISSING_CONTENT_METRIC_COLUMN_LOG =
  "content metric columns are missing; digest counts 0 content tokens";

let clock = () => new Date();
let sqlOverride = null;
let loggedMissingContentEvalColumn = false;
let loggedMissingContentMetricColumn = false;

export function setDigestClock(nextClock) {
  if (typeof nextClock === "function") {
    clock = nextClock;
    return;
  }
  const date = nextClock instanceof Date ? nextClock : new Date(nextClock);
  clock = () => date;
}

export function setDigestSql(sql) {
  sqlOverride = typeof sql === "function" ? sql : null;
}

export function resetDigest() {
  clock = () => new Date();
  sqlOverride = null;
  loggedMissingContentEvalColumn = false;
  loggedMissingContentMetricColumn = false;
}

export function isDigestDay(value) {
  return isIsoDate(value);
}

function previousCalendarDay(day) {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  const utc = new Date(Date.UTC(year, month - 1, date));
  utc.setUTCDate(utc.getUTCDate() - 1);
  const y = String(utc.getUTCFullYear()).padStart(4, "0");
  const m = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utc.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The Asia/Tokyo calendar day before `now`. */
export function jstYesterday(now = new Date()) {
  return previousCalendarDay(jstCalendarDay(now));
}

function logDigestFailure(error, context) {
  const code =
    error && typeof error === "object" && typeof error.code === "string" ? error.code : "";
  const safeCode = /^[A-Za-z0-9_]{1,32}$/.test(code) ? code : "error";
  const where = typeof context === "string" && /^[a-z0-9_]{1,32}$/.test(context) ? context : "digest";
  console.error("digest failed", where, safeCode);
}

function isMissingTable(error) {
  return Boolean(error && typeof error === "object" && String(error.code) === MISSING_TABLE);
}

function isMissingContentEvalColumn(error) {
  if (!error || typeof error !== "object") return false;
  if (String(error.code) !== UNDEFINED_COLUMN) return false;
  if (error.column === "content_eval_count") return true;
  const message = typeof error.message === "string" ? error.message : "";
  return message.includes("content_eval_count");
}

function noteMissingContentEvalColumn() {
  if (loggedMissingContentEvalColumn) return;
  console.error(MISSING_CONTENT_EVAL_COLUMN_LOG);
  loggedMissingContentEvalColumn = true;
}

function isMissingContentMetricColumn(error) {
  if (!error || typeof error !== "object") return false;
  if (String(error.code) !== UNDEFINED_COLUMN) return false;
  if (typeof error.column === "string" && CONTENT_TOKEN_COLUMNS.includes(error.column)) {
    return true;
  }
  const message = typeof error.message === "string" ? error.message : "";
  return CONTENT_TOKEN_COLUMNS.some((column) => message.includes(column));
}

function noteMissingContentMetricColumn() {
  if (loggedMissingContentMetricColumn) return;
  console.error(MISSING_CONTENT_METRIC_COLUMN_LOG);
  loggedMissingContentMetricColumn = true;
}

function readSafeInt(value) {
  if (typeof value === "bigint") {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(value);
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function readToken(value) {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

function readTenths(value) {
  if (value == null) return { ok: true, value: null };
  let numeric = null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) numeric = value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) numeric = Number(value);
  if (numeric == null || !Number.isFinite(numeric)) return { ok: false, value: null };
  const scaled = numeric * 10;
  const rounded = Math.round(scaled);
  return { ok: true, value: rounded / 10 };
}

function readCountField(row, key) {
  if (!row || row[key] == null) return { ok: true, value: 0 };
  const parsed = readSafeInt(row[key]);
  if (parsed == null) return { ok: false, value: 0 };
  return { ok: true, value: parsed };
}

/**
 * USD estimate at the labelled rates, rounded half up to 6 decimal places.
 * @param {bigint} promptTokens
 * @param {bigint} completionTokens
 */
export function estimateDigestCostUsd(promptTokens, completionTokens) {
  const prompt = promptTokens >= 0n ? promptTokens : 0n;
  const completion = completionTokens >= 0n ? completionTokens : 0n;
  const nano = prompt * INPUT_NANO_USD_PER_TOKEN + completion * OUTPUT_NANO_USD_PER_TOKEN;
  const micro = (nano + 500n) / 1000n;
  const whole = micro / 1000000n;
  const frac = micro % 1000000n;
  return `${whole}.${String(frac).padStart(6, "0")}`;
}

function emptyStats(cap) {
  return {
    checks: 0,
    practice: 0,
    test: 0,
    errors: 0,
    too_short: 0,
    fallback: 0,
    checks_with_metrics: 0,
    median_duration_ms: null,
    max_duration_ms: null,
    p95_duration_ms: null,
    prompt_tokens: 0n,
    completion_tokens: 0n,
    estimated_cost_usd: "0.000000",
    cost_basis: DIGEST_COST_BASIS,
    reserved: null,
    content_eval_count: 0,
    cap
  };
}

/**
 * Copy only numeric aggregates. Extra fields, including writing, are dropped.
 * Returns null when a count that should be a number is not.
 */
export function sanitizeDigestStats(input, { reserved } = {}) {
  const source = input && typeof input === "object" ? input : {};
  const capFromSource = readSafeInt(source.cap);
  const cap = capFromSource != null && capFromSource > 0 ? capFromSource : resolveDailyCheckCap();
  const stats = emptyStats(cap);
  const counts = [
    "checks",
    "practice",
    "test",
    "errors",
    "too_short",
    "fallback",
    "checks_with_metrics"
  ];
  for (const key of counts) {
    const read = readCountField(source, key);
    if (!read.ok) return null;
    stats[key] = read.value;
  }

  const median = readTenths(source.median_duration_ms);
  const p95 = readTenths(source.p95_duration_ms);
  if (!median.ok) stats.median_duration_ms = null;
  else stats.median_duration_ms = median.value;
  if (!p95.ok) stats.p95_duration_ms = null;
  else stats.p95_duration_ms = p95.value;

  if (source.max_duration_ms == null) stats.max_duration_ms = null;
  else {
    const max = readSafeInt(source.max_duration_ms);
    stats.max_duration_ms = max;
  }

  const prompt = source.prompt_tokens == null ? 0n : readToken(source.prompt_tokens);
  const completion = source.completion_tokens == null ? 0n : readToken(source.completion_tokens);
  stats.prompt_tokens = prompt == null ? 0n : prompt;
  stats.completion_tokens = completion == null ? 0n : completion;
  stats.estimated_cost_usd = estimateDigestCostUsd(stats.prompt_tokens, stats.completion_tokens);
  stats.cost_basis = DIGEST_COST_BASIS;

  if (reserved === undefined) {
    if (source.reserved == null) stats.reserved = null;
    else stats.reserved = readSafeInt(source.reserved);
  } else if (reserved === null) {
    stats.reserved = null;
  } else {
    stats.reserved = readSafeInt(reserved);
  }
  const contentEval = readCountField(source, "content_eval_count");
  if (!contentEval.ok) return null;
  stats.content_eval_count = contentEval.value;
  return stats;
}

function capReached(reserved, cap) {
  if (reserved == null || cap == null || cap <= 0) return false;
  return (
    BigInt(reserved) * BigInt(DIGEST_THRESHOLDS.capDenominator) >=
    BigInt(cap) * BigInt(DIGEST_THRESHOLDS.capNumerator)
  );
}

function reservationGap(reserved, checks, contentEvalCount = 0) {
  if (reserved == null) return false;
  const evalCount = contentEvalCount == null ? 0 : contentEvalCount;
  const excess = BigInt(reserved) - BigInt(evalCount) - BigInt(checks);
  if (excess <= BigInt(DIGEST_THRESHOLDS.gapCountGreaterThan)) return false;
  return (
    excess * BigInt(DIGEST_THRESHOLDS.gapDenominator) >
    BigInt(checks) * BigInt(DIGEST_THRESHOLDS.gapNumerator)
  );
}

export function evaluateDigestConditions(input) {
  const stats = sanitizeDigestStats(input);
  if (!stats) return [];
  const tripped = [];
  if (stats.errors >= DIGEST_THRESHOLDS.errorsAtLeast) tripped.push("errors");
  if (stats.fallback >= DIGEST_THRESHOLDS.fallbackAtLeast) tripped.push("fallback");
  if (
    stats.max_duration_ms != null &&
    stats.max_duration_ms >= DIGEST_THRESHOLDS.slowDurationMs
  ) {
    tripped.push("slow_check");
  }
  if (capReached(stats.reserved, stats.cap)) tripped.push("cap_80");
  if (reservationGap(stats.reserved, stats.checks, stats.content_eval_count)) {
    tripped.push("reservation_gap");
  }
  return tripped;
}

function formatDuration(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "none";
  return value.toFixed(1);
}

function formatTokens(value) {
  if (typeof value === "bigint") return value.toString();
  const parsed = readToken(value);
  return parsed == null ? "0" : parsed.toString();
}

function grammarReservations(stats) {
  if (stats.reserved == null) return null;
  return stats.reserved - (stats.content_eval_count ?? 0);
}

function reservationExcess(stats) {
  const grammar = grammarReservations(stats);
  if (grammar == null) return "unknown";
  return String(grammar - stats.checks);
}

export function buildDigestIssueTitle(input) {
  const source = input && typeof input === "object" ? input : {};
  const day = isIsoDate(source.day) ? source.day : "unknown";
  return `[digest] ${day} (${sanitizeEnvironment(source.environment)})`;
}

/**
 * Issue body. Only the day, environment, tripped conditions, and aggregates
 * are read. Anything else on the object is ignored.
 */
export function buildDigestIssueBody(input) {
  const source = input && typeof input === "object" ? input : {};
  const stats = sanitizeDigestStats(source.stats) ?? sanitizeDigestStats({});
  const conditions = Array.isArray(source.conditions)
    ? source.conditions.filter((id) => CONDITION_IDS.includes(id))
    : [];
  const day = isIsoDate(source.day) ? source.day : "unknown";
  const stamp = jstTimestamp(source.now instanceof Date ? source.now : new Date());
  const lines = [
    "kind: digest",
    `day: ${day}`,
    `time_jst: ${stamp ?? "unknown"}`,
    `environment: ${sanitizeEnvironment(source.environment)}`
  ];
  if (source.force === true) lines.push("force: true");
  lines.push(`conditions: ${conditions.length === 0 ? "none" : conditions.join(", ")}`);
  lines.push(`checks: ${stats.checks}`);
  lines.push(`practice: ${stats.practice}`);
  lines.push(`test: ${stats.test}`);
  lines.push(`errors: ${stats.errors}`);
  lines.push(`too_short: ${stats.too_short}`);
  lines.push(`fallback: ${stats.fallback}`);
  lines.push(`checks_with_metrics: ${stats.checks_with_metrics}`);
  lines.push(`median_duration_ms: ${formatDuration(stats.median_duration_ms)}`);
  lines.push(
    `max_duration_ms: ${stats.max_duration_ms == null ? "none" : String(stats.max_duration_ms)}`
  );
  lines.push(`p95_duration_ms: ${formatDuration(stats.p95_duration_ms)}`);
  lines.push(`prompt_tokens: ${formatTokens(stats.prompt_tokens)}`);
  lines.push(`completion_tokens: ${formatTokens(stats.completion_tokens)}`);
  lines.push(`estimated_cost_usd: ${stats.estimated_cost_usd}`);
  lines.push(`cost_basis: ${DIGEST_COST_BASIS}`);
  lines.push(`reserved: ${stats.reserved == null ? "unknown" : String(stats.reserved)}`);
  lines.push(`content_eval_count: ${stats.content_eval_count}`);
  lines.push(`cap: ${stats.cap}`);
  lines.push(`reservation_excess: ${reservationExcess(stats)}`);
  return lines.join("\n");
}

async function resolveDigestSql() {
  if (sqlOverride) return sqlOverride;
  if (!isDatabaseConfigured()) return null;
  return getSql();
}

function reservationFromRows(reservedRows, contentEvalCount) {
  if (!Array.isArray(reservedRows) || reservedRows.length === 0) {
    return { ok: true, reserved: 0, contentEvalCount: contentEvalCount ?? 0 };
  }
  const reserved = readSafeInt(reservedRows[0]?.reserved);
  if (reserved == null) {
    logDigestFailure(null, "cap");
    return { ok: false, reason: "error" };
  }
  if (contentEvalCount != null) {
    return { ok: true, reserved, contentEvalCount };
  }
  const read = readCountField(reservedRows[0], "content_eval_count");
  if (!read.ok) {
    logDigestFailure(null, "cap");
    return { ok: false, reason: "error" };
  }
  return { ok: true, reserved, contentEvalCount: read.value };
}

/**
 * `count` is every Groq reservation. `content_eval_count` is the subset
 * that were content evaluations. A missing column is 0, logged once.
 */
async function readDailyReservation(sql, day) {
  try {
    const reservedRows = await sql`
      select daily_check_counts.count as reserved,
             daily_check_counts.content_eval_count as content_eval_count
      from public.daily_check_counts
      where daily_check_counts.day = ${day}::date
    `;
    return reservationFromRows(reservedRows);
  } catch (error) {
    if (isMissingTable(error)) {
      console.error("daily_check_counts is missing; digest cap is unknown");
      return { ok: true, reserved: null, contentEvalCount: 0 };
    }
    if (!isMissingContentEvalColumn(error)) {
      logDigestFailure(error, "cap");
      return { ok: false, reason: "error" };
    }
    noteMissingContentEvalColumn();
    try {
      const reservedRows = await sql`
        select daily_check_counts.count as reserved
        from public.daily_check_counts
        where daily_check_counts.day = ${day}::date
      `;
      return reservationFromRows(reservedRows, 0);
    } catch (retryError) {
      if (isMissingTable(retryError)) {
        console.error("daily_check_counts is missing; digest cap is unknown");
        return { ok: true, reserved: null, contentEvalCount: 0 };
      }
      logDigestFailure(retryError, "cap");
      return { ok: false, reason: "error" };
    }
  }
}

/**
 * Content-evaluation token totals for one Asia/Tokyo day. Grammar token
 * columns are summed in loadDigestStats; content columns are read separately
 * so a missing column counts as 0 instead of failing the whole digest.
 */
async function readContentTokens(sql, day) {
  try {
    const rows = await sql`
      select
        coalesce(sum(content_prompt_tokens), 0)::bigint as prompt_tokens,
        coalesce(sum(content_completion_tokens), 0)::bigint as completion_tokens
      from public.checks
      where (created_at at time zone 'Asia/Tokyo')::date = ${day}::date
    `;
    const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : {};
    const prompt = readToken(row.prompt_tokens);
    const completion = readToken(row.completion_tokens);
    return {
      ok: true,
      promptTokens: prompt == null ? 0n : prompt,
      completionTokens: completion == null ? 0n : completion
    };
  } catch (error) {
    if (isMissingContentMetricColumn(error)) {
      noteMissingContentMetricColumn();
      return { ok: true, promptTokens: 0n, completionTokens: 0n };
    }
    logDigestFailure(error, "content_tokens");
    return { ok: false, reason: "error" };
  }
}

/**
 * Read-only aggregates for one Asia/Tokyo day.
 * Never selects student_text, topic_text, or feedback.
 */
export async function loadDigestStats(day, sql) {
  if (!isIsoDate(day)) return { ok: false, reason: "invalid_day" };

  let checksRows;
  try {
    checksRows = await sql`
      select
        count(*)::int as checks,
        count(*) filter (where mode = 'practice')::int as practice,
        count(*) filter (where mode = 'test')::int as test,
        count(*) filter (where status = 'error')::int as errors,
        count(*) filter (where status = 'too_short')::int as too_short,
        count(*) filter (where used_fallback is true)::int as fallback,
        count(*) filter (
          where duration_ms is not null
            or model is not null
            or used_fallback is not null
            or prompt_tokens is not null
            or completion_tokens is not null
        )::int as checks_with_metrics,
        max(duration_ms)::int as max_duration_ms,
        round((percentile_cont(0.5) within group (order by duration_ms))::numeric, 1) as median_duration_ms,
        round((percentile_cont(0.95) within group (order by duration_ms))::numeric, 1) as p95_duration_ms,
        coalesce(sum(prompt_tokens), 0)::bigint as prompt_tokens,
        coalesce(sum(completion_tokens), 0)::bigint as completion_tokens
      from public.checks
      where (created_at at time zone 'Asia/Tokyo')::date = ${day}::date
    `;
  } catch (error) {
    if (isMissingTable(error)) {
      console.error("checks is missing; skipping digest");
      return { ok: false, reason: "missing_table" };
    }
    logDigestFailure(error, "checks");
    return { ok: false, reason: "error" };
  }

  const checksRow = Array.isArray(checksRows) && checksRows.length > 0 ? checksRows[0] : {};
  const stats = sanitizeDigestStats(checksRow, { reserved: null });
  if (!stats) {
    logDigestFailure(null, "checks");
    return { ok: false, reason: "error" };
  }
  stats.cap = resolveDailyCheckCap();

  try {
    const reserved = await readDailyReservation(sql, day);
    if (!reserved.ok) return reserved;
    stats.reserved = reserved.reserved;
    stats.content_eval_count = reserved.contentEvalCount;
  } catch (error) {
    logDigestFailure(error, "cap");
    return { ok: false, reason: "error" };
  }

  try {
    const content = await readContentTokens(sql, day);
    if (!content.ok) return content;
    stats.prompt_tokens = stats.prompt_tokens + content.promptTokens;
    stats.completion_tokens = stats.completion_tokens + content.completionTokens;
  } catch (error) {
    logDigestFailure(error, "content_tokens");
    return { ok: false, reason: "error" };
  }

  stats.estimated_cost_usd = estimateDigestCostUsd(stats.prompt_tokens, stats.completion_tokens);
  return { ok: true, stats };
}

function publicToken(value) {
  const parsed = readToken(value);
  if (parsed == null) return 0;
  if (parsed <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(parsed);
  return parsed.toString();
}

function publicStats(input) {
  const stats = sanitizeDigestStats(input);
  if (!stats) return null;
  return {
    checks: stats.checks,
    practice: stats.practice,
    test: stats.test,
    errors: stats.errors,
    too_short: stats.too_short,
    fallback: stats.fallback,
    checks_with_metrics: stats.checks_with_metrics,
    median_duration_ms: stats.median_duration_ms,
    max_duration_ms: stats.max_duration_ms,
    p95_duration_ms: stats.p95_duration_ms,
    prompt_tokens: publicToken(stats.prompt_tokens),
    completion_tokens: publicToken(stats.completion_tokens),
    estimated_cost_usd: stats.estimated_cost_usd,
    cost_basis: DIGEST_COST_BASIS,
    reserved: stats.reserved,
    content_eval_count: stats.content_eval_count,
    cap: stats.cap,
    reservation_excess: grammarReservations(stats) == null
      ? null
      : grammarReservations(stats) - stats.checks
  };
}

export function digestResultJson(result) {
  const source = result && typeof result === "object" ? result : {};
  const posted = source.posted === true;
  const body = { posted };
  if (!posted) {
    const reason = typeof source.reason === "string" ? source.reason : "";
    body.reason = DIGEST_REASONS.has(reason) ? reason : "error";
  }
  if (isIsoDate(source.day)) body.day = source.day;
  if (Array.isArray(source.conditions)) {
    body.conditions = source.conditions.filter((id) => CONDITION_IDS.includes(id));
  }
  if (source.stats) {
    const stats = publicStats(source.stats);
    if (stats) body.stats = stats;
  }
  if (
    posted &&
    Number.isInteger(source.issueNumber) &&
    source.issueNumber > 0 &&
    source.issueNumber <= 2147483647
  ) {
    body.issue_number = source.issueNumber;
  }
  if (source.forced === true) body.forced = true;
  return body;
}

function mapReason(value) {
  return typeof value === "string" && DIGEST_REASONS.has(value) ? value : "error";
}

/**
 * Load one day's stats and post when a threshold is crossed.
 * force posts even when the day is healthy, and uses a unique dedup key.
 * This function does not throw for a database, token, or GitHub failure.
 */
export async function runDailyDigest({ day, force, now } = {}) {
  try {
    const issuedAt = now instanceof Date ? now : clock();
    const statsDay = day == null ? jstYesterday(issuedAt) : day;
    if (!isIsoDate(statsDay)) return { posted: false, reason: "invalid_day" };

    const sql = await resolveDigestSql();
    if (!sql) {
      console.info("digest database is not configured; skipping digest");
      return { posted: false, reason: "no_database", day: statsDay };
    }

    const loaded = await loadDigestStats(statsDay, sql);
    if (!loaded.ok) return { posted: false, reason: loaded.reason, day: statsDay };

    const conditions = evaluateDigestConditions(loaded.stats);
    const forced = force === true;
    if (conditions.length === 0 && !forced) {
      return {
        posted: false,
        reason: "healthy",
        day: statsDay,
        conditions,
        stats: loaded.stats
      };
    }

    const environment = process.env.VERCEL_ENV;
    const title = buildDigestIssueTitle({ day: statsDay, environment });
    const body = buildDigestIssueBody({
      day: statsDay,
      environment,
      now: issuedAt,
      force: forced,
      conditions,
      stats: loaded.stats
    });
    const published = await emitDigestIssue(
      {
        alertKey: digestAlertKey(forced),
        day: statsDay,
        title,
        body
      },
      { sql }
    );

    return {
      posted: published.created === true,
      reason: published.created === true ? undefined : mapReason(published.skippedReason),
      day: statsDay,
      conditions,
      stats: loaded.stats,
      issueNumber: published.issueNumber,
      forced
    };
  } catch (error) {
    logDigestFailure(error, "run");
    return { posted: false, reason: "error" };
  }
}
