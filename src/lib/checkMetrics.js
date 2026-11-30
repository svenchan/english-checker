/**
 * Non-personal fields stored on a check row.
 * Model ids and token counts only. No writing, topic, or name.
 */

const PG_INT_MAX = 2147483647;
const MODEL_ID = /^[A-Za-z0-9_./:-]{1,128}$/;

export function metricModel(value) {
  return typeof value === "string" && MODEL_ID.test(value) ? value : null;
}

export function metricTokenCount(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const rounded = Math.round(value);
  if (rounded > PG_INT_MAX) return null;
  return rounded;
}

export function metricDurationMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const rounded = Math.round(value);
  if (rounded > PG_INT_MAX) return null;
  return rounded;
}

export function metricUsedFallback(value) {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

/**
 * Metrics for one saved check. Token counts and model come from the response
 * that answered. An error has no answering model, so those fields are null.
 * usedFallback is still true when the fallback model was called.
 */
export function metricsFromGroq(groqResult, startedAt, now = Date.now()) {
  const answered = groqResult?.ok === true;
  const usedFallback = metricUsedFallback(groqResult ? groqResult.usedFallback : false);
  return {
    durationMs: metricDurationMs(now - startedAt),
    model: answered ? metricModel(groqResult.model) : null,
    usedFallback: usedFallback === true,
    promptTokens: answered ? metricTokenCount(groqResult.promptTokens) : null,
    completionTokens: answered ? metricTokenCount(groqResult.completionTokens) : null
  };
}
