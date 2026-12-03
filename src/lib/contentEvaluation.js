export const CONTENT_EVAL_MAX_POINTS = 3;
export const CONTENT_EVAL_MAX_SUMMARY = 400;
export const CONTENT_EVAL_MAX_NOTE = 200;

const ON_TOPIC_VALUES = new Set(["yes", "partially", "no"]);

export const ON_TOPIC_LABELS = Object.freeze({
  yes: "テーマに合っている",
  partially: "テーマに一部合っている",
  no: "テーマからずれている"
});

function asText(value, max) {
  if (typeof value !== "string") return "";
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return "";
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function asPoints(value) {
  if (!Array.isArray(value)) return [];
  const points = [];
  for (const item of value) {
    if (points.length >= CONTENT_EVAL_MAX_POINTS) break;
    const note = asText(item && typeof item === "object" ? item.note : "", CONTENT_EVAL_MAX_NOTE);
    if (!note) continue;
    points.push({ note });
  }
  return points;
}

/**
 * Every public field is present after this runs. Unknown onTopic values
 * become "partially". Point lists are capped at 3 and empty notes are dropped.
 */
export function validateContentEvaluation(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    onTopic: ON_TOPIC_VALUES.has(source.onTopic) ? source.onTopic : "partially",
    onTopicSummary: asText(source.onTopicSummary, CONTENT_EVAL_MAX_SUMMARY),
    vaguePoints: asPoints(source.vaguePoints),
    missingPoints: asPoints(source.missingPoints),
    suggestions: asText(source.suggestions, CONTENT_EVAL_MAX_SUMMARY)
  };
}

export function hasContentEvaluation(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
