import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_EVAL_BAND_LABELS,
  CONTENT_EVAL_CHECK_KEYS,
  CONTENT_EVAL_CHECK_LABELS,
  CONTENT_EVAL_MAX_NOTE,
  CONTENT_EVAL_MAX_POINTS,
  CONTENT_EVAL_MAX_SUMMARY,
  contentEvalBand,
  contentEvalAreaScores,
  contentEvalOverallScore,
  contentEvalProgressMessage,
  isLegacyContentEvaluation,
  validateContentEvaluation
} from "../../src/lib/contentEvaluation.js";
import { buildCopyText } from "../../src/lib/utils.js";

const SCORES = { topic: 6, understandability: 4, structure: 5, connections: 3 };

test("validateContentEvaluation rejects payloads with no usable evaluation", () => {
  assert.equal(validateContentEvaluation(null), null);
  assert.equal(validateContentEvaluation({ foo: "bar" }), null);
  assert.equal(validateContentEvaluation({ scores: null }), null);
  assert.equal(validateContentEvaluation({ scores: [] }), null);
});

test("validateContentEvaluation rejects the old rubric shape", () => {
  assert.equal(validateContentEvaluation({
    mark: 5,
    area_bands: { topic: "7-8", new_information: "5-6", structure: "7-8", connections: "3-4" },
    weak_area: "connections",
    good: { quote: "q", comment: "c" },
    improvements: [{ check: "connections", quote: "q", comment: "c" }]
  }), null);
  assert.equal(validateContentEvaluation({ mark: 0 }), null);
  assert.equal(validateContentEvaluation({ good: null }), null);
});

test("validateContentEvaluation requires four whole numbers from 1 to 8", () => {
  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    assert.equal(validateContentEvaluation({ scores: { ...SCORES, [key]: 0 } }), null, key);
    assert.equal(validateContentEvaluation({ scores: { ...SCORES, [key]: 9 } }), null, key);
    assert.equal(validateContentEvaluation({ scores: { ...SCORES, [key]: 4.5 } }), null, key);
    assert.equal(validateContentEvaluation({ scores: { ...SCORES, [key]: "4" } }), null, key);
    assert.equal(validateContentEvaluation({ scores: { ...SCORES, [key]: null } }), null, key);
    const missing = { ...SCORES };
    delete missing[key];
    assert.equal(validateContentEvaluation({ scores: missing }), null, key);
  }
});

test("validateContentEvaluation keeps only the four scores", () => {
  const result = validateContentEvaluation({
    scores: { ...SCORES, extra: 8 },
    mark: 5,
    good: { quote: "q", comment: "c" },
    improvements: [],
    secret: "do not keep"
  });

  assert.deepEqual(result, { scores: SCORES });
  assert.equal(Object.hasOwn(result, "secret"), false);
  assert.equal(Object.hasOwn(result, "mark"), false);
  assert.equal(Object.hasOwn(result, "good"), false);
  assert.equal(Object.hasOwn(result, "improvements"), false);
});

test("validateContentEvaluation accepts scores at the 1 and 8 edges", () => {
  const low = validateContentEvaluation({
    scores: { topic: 1, understandability: 1, structure: 1, connections: 1 }
  });
  const high = validateContentEvaluation({
    scores: { topic: 8, understandability: 8, structure: 8, connections: 8 }
  });
  assert.deepEqual(low.scores, { topic: 1, understandability: 1, structure: 1, connections: 1 });
  assert.deepEqual(high.scores, { topic: 8, understandability: 8, structure: 8, connections: 8 });
  assert.equal(contentEvalOverallScore(low), 1);
  assert.equal(contentEvalOverallScore(high), 8);
});

test("validateContentEvaluation still normalizes legacy PREP rows", () => {
  const notes = [1, 2, 3, 4, 5].map((index) => ({ note: `点${index}` }));
  const result = validateContentEvaluation({
    onTopic: "no",
    onTopicSummary: "  テーマからずれています。  ",
    vaguePoints: [{ note: "" }, { note: "  いつかがあいまいです。  " }, ...notes],
    missingPoints: [{}, { note: "理由がありません。" }, "skip"],
    suggestions: "理由を書きましょう。",
    secret: "do not keep"
  });

  assert.equal(isLegacyContentEvaluation(result), true);
  assert.equal(result.onTopic, "no");
  assert.equal(result.onTopicSummary, "テーマからずれています。");
  assert.equal(result.suggestions, "理由を書きましょう。");
  assert.equal(result.vaguePoints.length, CONTENT_EVAL_MAX_POINTS);
  assert.deepEqual(result.vaguePoints[0], { note: "いつかがあいまいです。" });
  assert.deepEqual(result.missingPoints, [{ note: "理由がありません。" }]);
  assert.equal(Object.hasOwn(result, "secret"), false);
});

test("validateContentEvaluation caps legacy strings", () => {
  const result = validateContentEvaluation({
    onTopic: "yes",
    onTopicSummary: "あ".repeat(CONTENT_EVAL_MAX_SUMMARY + 40),
    vaguePoints: [{ note: "い".repeat(CONTENT_EVAL_MAX_NOTE + 40) }],
    suggestions: "う".repeat(CONTENT_EVAL_MAX_SUMMARY + 10)
  });
  assert.equal(result.onTopicSummary.length, CONTENT_EVAL_MAX_SUMMARY);
  assert.equal(result.vaguePoints[0].note.length, CONTENT_EVAL_MAX_NOTE);
  assert.equal(result.suggestions.length, CONTENT_EVAL_MAX_SUMMARY);
});

test("contentEvalBand maps scores to the four bands", () => {
  assert.equal(contentEvalBand(1), "1-2");
  assert.equal(contentEvalBand(2), "1-2");
  assert.equal(contentEvalBand(3), "3-4");
  assert.equal(contentEvalBand(4), "3-4");
  assert.equal(contentEvalBand(5), "5-6");
  assert.equal(contentEvalBand(6), "5-6");
  assert.equal(contentEvalBand(7), "7-8");
  assert.equal(contentEvalBand(8), "7-8");
  assert.equal(contentEvalBand(0), null);
  assert.equal(contentEvalBand(9), null);
  assert.equal(contentEvalBand(null), null);
});

test("contentEvalOverallScore averages the four areas and rejects missing scores", () => {
  assert.equal(contentEvalOverallScore({ scores: SCORES }), 5);
  assert.equal(contentEvalOverallScore({ scores: { ...SCORES, topic: 8 } }), 5);
  assert.equal(contentEvalOverallScore({ scores: { topic: 6, structure: 5 } }), null);
  assert.equal(contentEvalOverallScore({}), null);
  assert.equal(contentEvalOverallScore(null), null);
});

test("contentEvalAreaScores returns the four areas stacked in display order", () => {
  const areas = contentEvalAreaScores({ scores: SCORES });
  assert.deepEqual(areas.map((area) => area.key), [
    "topic",
    "understandability",
    "structure",
    "connections"
  ]);
  assert.deepEqual(areas.map((area) => area.score), [6, 4, 5, 3]);
  assert.deepEqual(areas.map((area) => area.band), ["5-6", "3-4", "5-6", "3-4"]);
  assert.deepEqual(areas.map((area) => area.label), [
    CONTENT_EVAL_CHECK_LABELS.topic,
    CONTENT_EVAL_CHECK_LABELS.understandability,
    CONTENT_EVAL_CHECK_LABELS.structure,
    CONTENT_EVAL_CHECK_LABELS.connections
  ]);
});

test("contentEvalAreaScores returns no bars when a score is missing or unusable", () => {
  assert.deepEqual(contentEvalAreaScores({ scores: { topic: 6, structure: 5 } }), []);
  assert.deepEqual(contentEvalAreaScores({ scores: { ...SCORES, topic: 9 } }), []);
  assert.deepEqual(contentEvalAreaScores({ scores: { ...SCORES, topic: 4.5 } }), []);
  assert.deepEqual(contentEvalAreaScores({}), []);
  assert.deepEqual(contentEvalAreaScores(null), []);
});

test("contentEvalProgressMessage uses qualitative text without a score", () => {
  for (let score = 1; score <= 8; score += 1) {
    const message = contentEvalProgressMessage(score);
    assert.ok(message.length > 0);
    assert.equal(/\d/.test(message), false);
  }
  assert.equal(contentEvalProgressMessage(null), "");
});

test("band and check labels stay qualitative", () => {
  for (const label of Object.values(CONTENT_EVAL_BAND_LABELS)) {
    assert.equal(/\d/.test(label), false);
  }
  for (const label of Object.values(CONTENT_EVAL_CHECK_LABELS)) {
    assert.equal(/\d/.test(label), false);
  }
  assert.equal(Object.hasOwn(CONTENT_EVAL_CHECK_LABELS, "newInformation"), false);
  assert.equal(Object.hasOwn(CONTENT_EVAL_CHECK_LABELS, "understandability"), true);
});

test("copy text includes the rubric without numeric scores", () => {
  const text = "I like cats.";
  const loaded = buildCopyText(text, {
    overallScore: 90,
    mistakes: [],
    topicFeedback: { onTopicSummary: "古いPREP" },
    contentEvaluation: { scores: { ...SCORES, understandability: 6 } }
  });

  assert.equal(loaded.includes("【内容】"), true);
  assert.equal(loaded.includes("よく書けています。"), true);
  assert.equal(loaded.includes("テーマ: よい"), true);
  assert.equal(loaded.includes("わかりやすさ: よい"), true);
  assert.equal(loaded.includes("構成: よい"), true);
  assert.equal(loaded.includes("つながり: もう少し"), true);
  assert.equal(loaded.includes("6 / 8"), false);
  assert.equal(loaded.includes("5 / 8"), false);
  assert.equal(loaded.includes("7-8"), false);
  assert.equal(loaded.includes("古いPREP"), false);
});

test("copy text falls back to PREP when contentEvaluation is unusable", () => {
  const text = "I like cats.";
  const legacy = buildCopyText(text, {
    overallScore: 80,
    mistakes: [],
    contentEvaluation: { foo: "bar" },
    topicFeedback: {
      onTopicSummary: "古いまとめ",
      prepChecklist: { point: { met: false, note: "主張がない" } },
      improvementTips: "主張から書きましょう。"
    }
  });

  assert.equal(legacy.includes("【テーマフィードバック】"), true);
  assert.equal(legacy.includes("古いまとめ"), true);
  assert.equal(legacy.includes("P ×: 主張がない"), true);
  assert.equal(legacy.includes("【内容】"), false);
});

test("copy text keeps the legacy content format for old saved evaluations", () => {
  const text = "I like cats.";
  const legacy = buildCopyText(text, {
    overallScore: 80,
    mistakes: [],
    contentEvaluation: {
      onTopic: "partially",
      onTopicSummary: "一部だけテーマに合っています。",
      vaguePoints: [{ note: "いつかがあいまいです。" }],
      missingPoints: [{ note: "理由がありません。" }],
      suggestions: "理由を一つ書きましょう。"
    }
  });

  assert.equal(legacy.includes("【内容】"), true);
  assert.equal(legacy.includes("テーマに一部合っている"), true);
  assert.equal(legacy.includes("いつかがあいまいです。"), true);
  assert.equal(legacy.includes("理由がありません。"), true);
  assert.equal(legacy.includes("理由を一つ書きましょう。"), true);
});
