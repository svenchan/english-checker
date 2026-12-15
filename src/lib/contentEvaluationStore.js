import { isDatabaseConfigured } from "./databaseUrl.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const READ_FAILED_LOG = "Failed to read check for content evaluation";
const SAVE_FAILED_LOG = "Failed to save content evaluation";

const CONTENT_METRIC_COLUMNS = [
  "content_duration_ms",
  "content_model",
  "content_used_fallback",
  "content_prompt_tokens",
  "content_completion_tokens"
];

let sqlOverride = null;

/**
 * Tests install a fake tagged-template client.
 * Production leaves this unset and uses the shared Neon client.
 * checks has no session id column, so callers match id + text + topic.
 */
export function setContentEvalSql(sql) {
  sqlOverride = typeof sql === "function" ? sql : null;
}

export function resetContentEvalSql() {
  sqlOverride = null;
}

export function isContentEvalId(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

async function resolveSql() {
  if (sqlOverride) return sqlOverride;
  if (!isDatabaseConfigured()) return null;
  const { getSql } = await import("./db.js");
  return getSql();
}

function logCode(label, error) {
  const code = error && typeof error === "object" && error.code ? String(error.code) : "";
  console.error(label, code);
}

/**
 * True when Postgres rejected an update because one of the content metric
 * columns is not there yet. The caller then keeps the feedback-only merge.
 */
export function isMissingContentMetricColumnError(error) {
  if (!error || String(error.code) !== "42703") return false;
  if (typeof error.column === "string" && CONTENT_METRIC_COLUMNS.includes(error.column)) {
    return true;
  }
  const message = typeof error.message === "string" ? error.message : "";
  return CONTENT_METRIC_COLUMNS.some((column) => message.includes(`"${column}"`));
}

/**
 * A plain object is the only shape that can hold contentEvaluation.
 * An array or a non-object string is a corrupted value: treat it as empty
 * so the caller does not crash and does not reuse a cache that is not there.
 * A JSON string is accepted only when it parses to a plain object.
 */
export function feedbackObject(value) {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      return {};
    }
    return {};
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

export function sameTopic(stored, normalized) {
  const left = stored == null || stored === "" ? null : String(stored);
  const right = normalized == null || normalized === "" ? null : String(normalized);
  return left === right;
}

export async function readCheckForContentEval(id) {
  if (!isContentEvalId(id)) return { configured: true, row: null, error: false };
  const sql = await resolveSql();
  if (!sql) return { configured: false, row: null, error: false };

  try {
    const rows = await sql`
      select id, student_text, topic_text, mode, status, feedback
      from checks
      where id = ${id}::uuid
      limit 1
    `;
    const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    if (row) row.feedback = feedbackObject(row.feedback);
    return { configured: true, row, error: false };
  } catch (error) {
    logCode(READ_FAILED_LOG, error);
    return { configured: true, row: null, error: true };
  }
}

/**
 * Merge contentEvaluation into feedback only while the row still has the
 * same text and topic. A failure is logged and swallowed by the route.
 * Returns true when a row was updated.
 */
export async function mergeContentEvaluation(id, text, topicText, evaluation) {
  const sql = await resolveSql();
  if (!sql || !isContentEvalId(id)) return false;

  try {
    // sql.json sends one jsonb object (same as saveCheck). A pre-stringified
    // JSON text is encoded again, and `object || jsonb string` stores an array.
    // Only an object column is merged, so a corrupted array is left unchanged.
    const rows = await sql`
      update checks
      set feedback = feedback || ${sql.json({ contentEvaluation: evaluation })}
      where id = ${id}::uuid
        and student_text = ${text}
        and topic_text is not distinct from ${topicText}
        and status = 'ok'
        and jsonb_typeof(feedback) = 'object'
      returning id
    `;
    return Array.isArray(rows) && rows.length > 0;
  } catch (error) {
    logCode(SAVE_FAILED_LOG, error);
    return false;
  }
}

/**
 * Merge contentEvaluation into feedback and record the content metrics on the
 * same row, only while the row still has the same text, topic, and status.
 * Before the content metric columns exist, fall back to the feedback-only
 * merge so the evaluation is still shown. Returns true when a row was updated.
 */
export async function saveContentEvaluation(id, text, topicText, evaluation, metrics) {
  const sql = await resolveSql();
  if (!sql || !isContentEvalId(id)) return false;

  try {
    const rows = await sql`
      update checks
      set feedback = feedback || ${sql.json({ contentEvaluation: evaluation })},
          content_duration_ms = ${metrics.durationMs},
          content_model = ${metrics.model},
          content_used_fallback = ${metrics.usedFallback},
          content_prompt_tokens = ${metrics.promptTokens},
          content_completion_tokens = ${metrics.completionTokens}
      where id = ${id}::uuid
        and student_text = ${text}
        and topic_text is not distinct from ${topicText}
        and status = 'ok'
        and jsonb_typeof(feedback) = 'object'
      returning id
    `;
    return Array.isArray(rows) && rows.length > 0;
  } catch (error) {
    if (isMissingContentMetricColumnError(error)) {
      return mergeContentEvaluation(id, text, topicText, evaluation);
    }
    logCode(SAVE_FAILED_LOG, error);
    return false;
  }
}

/**
 * Record content metrics only, with no feedback merge. Used when a content
 * evaluation failed or returned an unusable shape, so there is no evaluation
 * to store but duration and fallback use are still worth keeping.
 * Returns true when a row was updated.
 */
export async function recordContentEvaluationMetrics(id, text, topicText, metrics) {
  const sql = await resolveSql();
  if (!sql || !isContentEvalId(id)) return false;

  try {
    const rows = await sql`
      update checks
      set content_duration_ms = ${metrics.durationMs},
          content_model = ${metrics.model},
          content_used_fallback = ${metrics.usedFallback},
          content_prompt_tokens = ${metrics.promptTokens},
          content_completion_tokens = ${metrics.completionTokens}
      where id = ${id}::uuid
        and student_text = ${text}
        and topic_text is not distinct from ${topicText}
        and status = 'ok'
      returning id
    `;
    return Array.isArray(rows) && rows.length > 0;
  } catch (error) {
    if (isMissingContentMetricColumnError(error)) return false;
    logCode(SAVE_FAILED_LOG, error);
    return false;
  }
}
