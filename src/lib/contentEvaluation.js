export const CONTENT_EVAL_MAX_IMPROVEMENTS = 2;
export const CONTENT_EVAL_MAX_QUOTE = 400;
export const CONTENT_EVAL_MAX_COMMENT = 400;
export const CONTENT_EVAL_MAX_QUESTION = 240;
export const CONTENT_EVAL_MAX_EXAMPLE = 400;

export const CONTENT_EVAL_BANDS = Object.freeze(["1-2", "3-4", "5-6", "7-8"]);
export const CONTENT_EVAL_CHECK_KEYS = Object.freeze([
  "topic",
  "newInformation",
  "structure",
  "connections"
]);
export const CONTENT_EVAL_CHECK_LABELS = Object.freeze({
  topic: "テーマ",
  newInformation: "新しい情報",
  structure: "構成",
  connections: "つながり"
});
export const CONTENT_EVAL_BAND_LABELS = Object.freeze({
  "1-2": "これから",
  "3-4": "もう少し",
  "5-6": "よい",
  "7-8": "とてもよい"
});

// Legacy PREP-era fields. Old saved rows still render through these.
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

function asBand(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value >= 7 && value <= 8) return "7-8";
    if (value >= 5 && value <= 6) return "5-6";
    if (value >= 3 && value <= 4) return "3-4";
    if (value >= 1 && value <= 2) return "1-2";
    return null;
  }
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/[–—]/g, "-").replace(/\s+/g, "");
  return CONTENT_EVAL_BANDS.includes(normalized) ? normalized : null;
}

function asMark(value) {
  const numeric = typeof value === "number"
    ? value
    : (typeof value === "string" && value.trim() ? Number(value) : NaN);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 8) return null;
  return numeric;
}

function normalizeCheck(value) {
  if (typeof value !== "string") return null;
  const compact = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (compact === "new_information" || compact === "newinformation") return "newInformation";
  if (compact === "topic" || compact === "structure" || compact === "connections") {
    return compact;
  }
  return null;
}

function readAreaBand(source, key) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const aliases = key === "newInformation"
    ? ["newInformation", "new_information", "new information"]
    : [key];
  for (const alias of aliases) {
    if (Object.hasOwn(source, alias)) return asBand(source[alias]);
  }
  return null;
}

function asAreaBands(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const result = {};
  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    result[key] = readAreaBand(source, key);
  }
  return result;
}

function asGood(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const quote = asText(value.quote, CONTENT_EVAL_MAX_QUOTE);
  const comment = asText(value.comment, CONTENT_EVAL_MAX_COMMENT);
  if (!quote && !comment) return null;
  return { quote, comment };
}

function asImprovements(value) {
  if (!Array.isArray(value)) return [];
  const improvements = [];
  for (const entry of value) {
    if (improvements.length >= CONTENT_EVAL_MAX_IMPROVEMENTS) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const improvement = {
      check: normalizeCheck(entry.check),
      quote: asText(entry.quote, CONTENT_EVAL_MAX_QUOTE),
      comment: asText(entry.comment, CONTENT_EVAL_MAX_COMMENT),
      question: asText(entry.question, CONTENT_EVAL_MAX_QUESTION),
      before: asText(entry.before, CONTENT_EVAL_MAX_EXAMPLE),
      after: asText(entry.after, CONTENT_EVAL_MAX_EXAMPLE)
    };
    if (
      !improvement.quote
      && !improvement.comment
      && !improvement.question
      && !improvement.before
      && !improvement.after
    ) {
      continue;
    }
    improvements.push(improvement);
  }
  return improvements;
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

function looksLikeRubric(source) {
  return Object.hasOwn(source, "area_bands")
    || Object.hasOwn(source, "areaBands")
    || Object.hasOwn(source, "weak_area")
    || Object.hasOwn(source, "weakArea")
    || Object.hasOwn(source, "mark")
    || Object.hasOwn(source, "good")
    || Object.hasOwn(source, "improvements");
}

function looksLikeLegacy(source) {
  return Object.hasOwn(source, "onTopic")
    || Object.hasOwn(source, "onTopicSummary")
    || Object.hasOwn(source, "vaguePoints")
    || Object.hasOwn(source, "missingPoints")
    || Object.hasOwn(source, "suggestions");
}

function hasAnyBand(areaBands) {
  return CONTENT_EVAL_CHECK_KEYS.some((key) => Boolean(areaBands[key]));
}

function validateRubric(source) {
  return {
    mark: asMark(source.mark),
    areaBands: asAreaBands(source.areaBands ?? source.area_bands),
    weakArea: normalizeCheck(source.weakArea ?? source.weak_area),
    good: asGood(source.good),
    improvements: asImprovements(source.improvements)
  };
}

function validateLegacy(source) {
  return {
    onTopic: ON_TOPIC_VALUES.has(source.onTopic) ? source.onTopic : "partially",
    onTopicSummary: asText(source.onTopicSummary, CONTENT_EVAL_MAX_SUMMARY),
    vaguePoints: asPoints(source.vaguePoints),
    missingPoints: asPoints(source.missingPoints),
    suggestions: asText(source.suggestions, CONTENT_EVAL_MAX_SUMMARY)
  };
}

/**
 * A qualitative message for the 8-band progress bar. It intentionally contains
 * no score, so a low mark still reads as room to grow.
 */
export function contentEvalProgressMessage(mark) {
  if (!Number.isInteger(mark)) return "";
  if (mark <= 2) return "これから伸びるところがたくさんあります。";
  if (mark <= 4) return "もう少しで伝わるようになります。";
  if (mark <= 6) return "よく書けています。";
  return "とてもよく書けています。";
}

/**
 * Normalize the rubric response, or a legacy PREP-era response, into a shape
 * the UI can render. Returns null when the payload has no usable evaluation.
 * Fresh model output passes allowLegacy: false so an old shape is rejected
 * instead of being stored as if it were the rubric.
 */
export function validateContentEvaluation(raw, options = {}) {
  const allowLegacy = options.allowLegacy !== false;
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!source) return null;

  if (looksLikeRubric(source)) {
    const result = validateRubric(source);
    if (
      result.mark == null
      && !hasAnyBand(result.areaBands)
      && !result.good
      && result.improvements.length === 0
    ) {
      return null;
    }
    return result;
  }

  if (allowLegacy && looksLikeLegacy(source)) {
    return validateLegacy(source);
  }

  return null;
}

export function hasContentEvaluation(value) {
  return validateContentEvaluation(value) !== null;
}

export function isLegacyContentEvaluation(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : null;
  return Boolean(source) && looksLikeLegacy(source) && !looksLikeRubric(source);
}
