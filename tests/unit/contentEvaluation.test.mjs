import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_EVAL_MAX_NOTE,
  CONTENT_EVAL_MAX_POINTS,
  CONTENT_EVAL_MAX_SUMMARY,
  validateContentEvaluation
} from "../../src/lib/contentEvaluation.js";
import { buildCopyText } from "../../src/lib/utils.js";

test("validateContentEvaluation defaults every field", () => {
  assert.deepEqual(validateContentEvaluation(null), {
    onTopic: "partially",
    onTopicSummary: "",
    vaguePoints: [],
    missingPoints: [],
    suggestions: ""
  });

  assert.deepEqual(validateContentEvaluation({ onTopic: "maybe", vaguePoints: "nope" }), {
    onTopic: "partially",
    onTopicSummary: "",
    vaguePoints: [],
    missingPoints: [],
    suggestions: ""
  });
});

test("validateContentEvaluation keeps a valid payload and caps the lists", () => {
  const notes = [1, 2, 3, 4, 5].map((index) => ({ note: `点${index}` }));
  const result = validateContentEvaluation({
    onTopic: "no",
    onTopicSummary: "  テーマからずれています。  ",
    vaguePoints: [{ note: "" }, { note: "  いつかがあいまいです。  " }, ...notes],
    missingPoints: [{}, { note: "理由がありません。" }, "skip"],
    suggestions: "理由を書きましょう。",
    secret: "do not keep"
  });

  assert.equal(result.onTopic, "no");
  assert.equal(result.onTopicSummary, "テーマからずれています。");
  assert.equal(result.suggestions, "理由を書きましょう。");
  assert.equal(result.vaguePoints.length, CONTENT_EVAL_MAX_POINTS);
  assert.deepEqual(result.vaguePoints[0], { note: "いつかがあいまいです。" });
  assert.deepEqual(result.missingPoints, [{ note: "理由がありません。" }]);
  assert.equal(Object.hasOwn(result, "secret"), false);
});

test("validateContentEvaluation caps long strings", () => {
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

test("copy text includes content evaluation and skips PREP once that exists", () => {
  const text = "I like cats.";
  const fresh = buildCopyText(text, {
    overallScore: 100,
    mistakes: [],
    topicFeedback: null
  });
  assert.equal(fresh.includes("【テーマフィードバック】"), false);
  assert.equal(fresh.includes("【内容】"), false);
  assert.equal(fresh.includes("PREP"), false);

  const loaded = buildCopyText(text, {
    overallScore: 90,
    mistakes: [],
    topicFeedback: {
      onTopicSummary: "古いPREP",
      prepChecklist: { point: { met: true, note: "主張" } },
      improvementTips: "古いヒント"
    },
    contentEvaluation: {
      onTopic: "partially",
      onTopicSummary: "一部だけテーマに合っています。",
      vaguePoints: [{ note: "いつかがあいまいです。" }],
      missingPoints: [{ note: "理由がありません。" }],
      suggestions: "理由を一つ書きましょう。"
    }
  });
  assert.equal(loaded.includes("【内容】"), true);
  assert.equal(loaded.includes("テーマに一部合っている"), true);
  assert.equal(loaded.includes("いつかがあいまいです。"), true);
  assert.equal(loaded.includes("理由がありません。"), true);
  assert.equal(loaded.includes("理由を一つ書きましょう。"), true);
  assert.equal(loaded.includes("【テーマフィードバック】"), false);
  assert.equal(loaded.includes("古いPREP"), false);

  const legacy = buildCopyText(text, {
    overallScore: 80,
    mistakes: [],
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
