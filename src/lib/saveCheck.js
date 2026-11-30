import { getSql, isDatabaseConfigured } from "@/lib/db";
import {
  metricDurationMs,
  metricModel,
  metricTokenCount,
  metricUsedFallback
} from "@/lib/checkMetrics";

const METRIC_COLUMNS = [
  "duration_ms",
  "model",
  "used_fallback",
  "prompt_tokens",
  "completion_tokens"
];

/**
 * True when Postgres rejected the insert because one of the new metrics
 * columns is not there yet. Retry only for those columns.
 */
export function isMissingMetricsColumnError(error) {
  if (!error || String(error.code) !== "42703") return false;
  if (typeof error.column === "string" && METRIC_COLUMNS.includes(error.column)) {
    return true;
  }
  const message = typeof error.message === "string" ? error.message : "";
  return METRIC_COLUMNS.some((column) => message.includes(`"${column}"`));
}

function metricValues(input) {
  return {
    studentText: input.studentText,
    topicText: input.topicText,
    mode: input.mode,
    status: input.status,
    feedback: input.feedback,
    durationMs: metricDurationMs(input.durationMs),
    model: metricModel(input.model),
    usedFallback: metricUsedFallback(input.usedFallback),
    promptTokens: metricTokenCount(input.promptTokens),
    completionTokens: metricTokenCount(input.completionTokens)
  };
}

async function insertWithMetrics(sql, row) {
  const rows = await sql`
    insert into checks (
      student_text,
      topic_text,
      mode,
      status,
      feedback,
      duration_ms,
      model,
      used_fallback,
      prompt_tokens,
      completion_tokens
    )
    values (
      ${row.studentText},
      ${row.topicText},
      ${row.mode},
      ${row.status},
      ${sql.json(row.feedback ?? {})},
      ${row.durationMs},
      ${row.model},
      ${row.usedFallback},
      ${row.promptTokens},
      ${row.completionTokens}
    )
    returning id
  `;
  return rows[0]?.id ?? null;
}

async function insertWithoutMetrics(sql, row) {
  const rows = await sql`
    insert into checks (student_text, topic_text, mode, status, feedback)
    values (
      ${row.studentText},
      ${row.topicText},
      ${row.mode},
      ${row.status},
      ${sql.json(row.feedback ?? {})}
    )
    returning id
  `;
  return rows[0]?.id ?? null;
}

/**
 * Insert one check. If the metrics columns have not been migrated yet, insert
 * the original columns only. Log a fixed line on that retry. A Postgres error
 * can carry query parameters, and those parameters include the writing.
 */
export async function insertCheckRow(sql, input) {
  const row = metricValues(input);
  try {
    return await insertWithMetrics(sql, row);
  } catch (error) {
    if (!isMissingMetricsColumnError(error)) throw error;
    console.error("checks metrics columns are missing; saved the check without them");
    return insertWithoutMetrics(sql, row);
  }
}

/**
 * Persist a completed check. Returns the new row id, or null if logging fails.
 * A missing database is not an error: the checker still returns feedback.
 * `sql` is optional so tests can pass a fake client. The route does not.
 */
export async function saveCheck(input, sql = null) {
  if (!sql) {
    if (!isDatabaseConfigured()) return null;
    sql = getSql();
  }

  try {
    return await insertCheckRow(sql, input);
  } catch (error) {
    console.error("Failed to insert check:", error);
    return null;
  }
}
