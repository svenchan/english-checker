export const CONTENT_EVAL_MAX_POINTS = 3;
export const CONTENT_EVAL_MAX_SUMMARY = 400;
export const CONTENT_EVAL_MAX_NOTE = 200;

export const CONTENT_EVAL_BANDS = Object.freeze(["1-2", "3-4", "5-6", "7-8"]);
export const CONTENT_EVAL_CHECK_KEYS = Object.freeze([
  "topic",
  "understandability",
  "structure",
  "connections"
]);
export const CONTENT_EVAL_CHECK_LABELS = Object.freeze({
  topic: "テーマ",
  understandability: "わかりやすさ",
  structure: "構成",
  connections: "つながり"
});
export const CONTENT_EVAL_BAND_LABELS = Object.freeze({
  "1-2": "これから",
  "3-4": "もう少し",
  "5-6": "よい",
  "7-8": "とてもよい"
});
export const CONTENT_EVAL_DESCRIPTIONS = Object.freeze({
  topic: Object.freeze({
    "1-2": "トピックに合うことが少し書けている",
    "3-4": "一部はトピックに合っている",
    "5-6": "ほとんどがトピックに合っている",
    "7-8": "全部がトピックに合っていて、分かりやすい"
  }),
  understandability: Object.freeze({
    "1-2": "分かる単語や表現がある",
    "3-4": "だいたいの意味は考えれば分かるが、「だれが・何を・なぜ」が分からないところが多い",
    "5-6": "ほとんど分かるが、「だれが・何を・なぜ」が少し分かりにくいところがある",
    "7-8": "「だれが・何を・なぜ」がはっきり分かる"
  }),
  structure: Object.freeze({
    "1-2": "「はじめ・中・おわり」のうち、1つは分かる",
    "3-4": "「はじめ・中・おわり」のうち、2つは分かる",
    "5-6": "「はじめ・中・おわり」があるが、弱いところがある",
    "7-8": "「はじめ・中・おわり」がはっきりしている"
  }),
  connections: Object.freeze({
    "1-2": "つながっている考えが少しある",
    "3-4": "つながっているところもあるが、読む人が考えないと分からないところがある",
    "5-6": "ほとんどつながっているが、足りない、または合わないつなぎ言葉が少しある",
    "7-8": "考えが自然な流れでつながっている"
  })
});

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

function asScore(value) {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 1 || value > 8) return null;
  return value;
}

function validateScores(source) {
  const raw = source.scores;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const scores = {};
  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    const score = asScore(raw[key]);
    if (score == null) return null;
    scores[key] = score;
  }
  return { scores, feedback: contentEvalFeedback(scores) };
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

function looksLikeScores(source) {
  return Object.hasOwn(source, "scores");
}

function looksLikeLegacy(source) {
  return Object.hasOwn(source, "onTopic")
    || Object.hasOwn(source, "onTopicSummary")
    || Object.hasOwn(source, "vaguePoints")
    || Object.hasOwn(source, "missingPoints")
    || Object.hasOwn(source, "suggestions");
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

export function contentEvalBand(score) {
  if (!Number.isInteger(score)) return null;
  if (score >= 7 && score <= 8) return "7-8";
  if (score >= 5 && score <= 6) return "5-6";
  if (score >= 3 && score <= 4) return "3-4";
  if (score >= 1 && score <= 2) return "1-2";
  return null;
}

/**
 * The Japanese descriptor for one area's achieved level. Each pair of scores
 * shares one descriptor. An unusable score has no descriptor.
 */
export function contentEvalDescription(key, score) {
  const band = contentEvalBand(score);
  if (!band) return "";
  const descriptions = CONTENT_EVAL_DESCRIPTIONS[key];
  return descriptions ? descriptions[band] || "" : "";
}

/**
 * Build the per-area feedback field from the four area scores. The descriptor
 * is chosen on the server, never by the model, and the field can later carry
 * more personalised feedback without changing its shape.
 */
export function contentEvalFeedback(scores) {
  if (!scores || typeof scores !== "object" || Array.isArray(scores)) return {};
  const feedback = {};
  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    const score = asScore(scores[key]);
    if (score == null) continue;
    const description = contentEvalDescription(key, score);
    if (description) feedback[key] = description;
  }
  return feedback;
}

/**
 * A qualitative message for the 8-band progress bar. It intentionally contains
 * no score, so a low score still reads as room to grow.
 */
export function contentEvalProgressMessage(score) {
  if (!Number.isInteger(score)) return "";
  if (score <= 2) return "これから伸びるところがたくさんあります。";
  if (score <= 4) return "もう少しで伝わるようになります。";
  if (score <= 6) return "よく書けています。";
  return "とてもよく書けています。";
}

/**
 * One whole-number bar position for the four area scores, used only by the
 * qualitative progress bar.
 */
export function contentEvalOverallScore(evaluation) {
  const scores = evaluation && typeof evaluation === "object" ? evaluation.scores : null;
  if (!scores || typeof scores !== "object" || Array.isArray(scores)) return null;
  const values = [];
  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    const score = asScore(scores[key]);
    if (score == null) return null;
    values.push(score);
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  return Math.round(total / values.length);
}

/**
 * The four area scores in display order (topic, understandability, structure,
 * connections), each with its band. Returns an empty list when any score is
 * missing or out of range, so the UI never renders a partial bar set.
 */
export function contentEvalAreaScores(evaluation) {
  const scores = evaluation && typeof evaluation === "object" ? evaluation.scores : null;
  if (!scores || typeof scores !== "object" || Array.isArray(scores)) return [];
  const areas = [];
  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    const score = asScore(scores[key]);
    if (score == null) return [];
    const storedFeedback = evaluation.feedback && typeof evaluation.feedback === "object"
      ? evaluation.feedback[key]
      : "";
    areas.push({
      key,
      label: CONTENT_EVAL_CHECK_LABELS[key],
      score,
      band: contentEvalBand(score),
      feedback: typeof storedFeedback === "string" && storedFeedback.trim()
        ? storedFeedback.trim()
        : contentEvalDescription(key, score)
    });
  }
  return areas;
}

/**
 * Normalize the content scores, or a legacy PREP-era response, into a shape
 * the UI can render. Returns null when the payload has no usable evaluation.
 * Fresh model output passes allowLegacy: false so an old shape is rejected
 * instead of being stored as if it were the current scores.
 */
export function validateContentEvaluation(raw, options = {}) {
  const allowLegacy = options.allowLegacy !== false;
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!source) return null;

  if (looksLikeScores(source)) {
    return validateScores(source);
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
  return Boolean(source) && looksLikeLegacy(source) && !looksLikeScores(source);
}
