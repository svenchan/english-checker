import { isDatabaseConfigured } from "./databaseUrl.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const READ_FAILED_LOG = "Failed to read check for content evaluation";
const SAVE_FAILED_LOG = "Failed to save content evaluation";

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

export function feedbackObject(value) {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  if (typeof value === "object" && !Array.isArray(value)) return value;
  return {};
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
    const patch = JSON.stringify({ contentEvaluation: evaluation });
    const rows = await sql`
      update checks
      set feedback = coalesce(feedback, '{}'::jsonb) || ${patch}::jsonb
      where id = ${id}::uuid
        and student_text = ${text}
        and topic_text is not distinct from ${topicText}
      returning id
    `;
    return Array.isArray(rows) && rows.length > 0;
  } catch (error) {
    logCode(SAVE_FAILED_LOG, error);
    return false;
  }
}
