import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTENT_EVAL_BAND_LABELS,
  CONTENT_EVAL_CHECK_LABELS,
  CONTENT_EVAL_MAX_COMMENT,
  CONTENT_EVAL_MAX_EXAMPLE,
  CONTENT_EVAL_MAX_NOTE,
  CONTENT_EVAL_MAX_POINTS,
  CONTENT_EVAL_MAX_QUESTION,
  CONTENT_EVAL_MAX_QUOTE,
  CONTENT_EVAL_MAX_SUMMARY,
  contentEvalProgressMessage,
  isLegacyContentEvaluation,
  validateContentEvaluation
} from "../../src/lib/contentEvaluation.js";
import { buildCopyText } from "../../src/lib/utils.js";

test("validateContentEvaluation rejects payloads with no usable evaluation", () => {
  assert.equal(validateContentEvaluation(null), null);
  assert.equal(validateContentEvaluation({ foo: "bar" }), null);
  assert.equal(validateContentEvaluation({ mark: 99 }), null);
  assert.equal(validateContentEvaluation({ good: null }), null);
});

test("validateContentEvaluation normalizes the rubric and caps improvements", () => {
  const result = validateContentEvaluation({
    area_bands: {
      topic: "7-8",
      new_information: "5-6",
      structure: "7-8",
      connections: "3-4"
    },
    weak_area: "connections",
    mark: 5,
    good: {
      quote: "  My favorite animal is the dog.  ",
      comment: "  最初に一番言いたいことを書いているので、何の話かすぐに分かるよ。  "
    },
    improvements: [
      {
        check: "connections",
        quote: "I like dogs. I cannot have one.",
        comment: "反対のことを言うときは but でつなぐと分かりやすいよ。",
        question: null,
        before: "I like dogs. I cannot have one.",
        after: "I like dogs, but I cannot have one."
      },
      {
        check: "new_information",
        quote: "I have a dog.",
        comment: "理由を一つ足すともっと伝わるよ。",
        question: "どんな犬ですか？",
        before: null,
        after: null
      },
      {
        check: "structure",
        quote: "third",
        comment: "third",
        question: "",
        before: "",
        after: ""
      }
    ],
    secret: "do not keep"
  });

  assert.deepEqual(result, {
    mark: 5,
    areaBands: {
      topic: "7-8",
      newInformation: "5-6",
      structure: "7-8",
      connections: "3-4"
    },
    weakArea: "connections",
    good: {
      quote: "My favorite animal is the dog.",
      comment: "最初に一番言いたいことを書いているので、何の話かすぐに分かるよ。"
    },
    improvements: [
      {
        check: "connections",
        quote: "I like dogs. I cannot have one.",
        comment: "反対のことを言うときは but でつなぐと分かりやすいよ。",
        question: "",
        before: "I like dogs. I cannot have one.",
        after: "I like dogs, but I cannot have one."
      },
      {
        check: "newInformation",
        quote: "I have a dog.",
        comment: "理由を一つ足すともっと伝わるよ。",
        question: "どんな犬ですか？",
        before: "",
        after: ""
      }
    ]
  });
  assert.equal(Object.hasOwn(result, "secret"), false);
});

test("validateContentEvaluation keeps mark zero and accepts camelCase keys", () => {
  const result = validateContentEvaluation({
    mark: 0,
    areaBands: { topic: null, newInformation: null, structure: null, connections: null },
    weakArea: null,
    good: null,
    improvements: [{ check: "topic", question: "好きな食べ物は何ですか？" }]
  });

  assert.equal(result.mark, 0);
  assert.equal(result.good, null);
  assert.equal(result.improvements.length, 1);
  assert.equal(result.improvements[0].check, "topic");
});

test("validateContentEvaluation caps long strings", () => {
  const result = validateContentEvaluation({
    mark: 5,
    area_bands: { topic: "7-8" },
    good: {
      quote: "q".repeat(CONTENT_EVAL_MAX_QUOTE + 10),
      comment: "c".repeat(CONTENT_EVAL_MAX_COMMENT + 10)
    },
    improvements: [{
      check: "topic",
      quote: "q".repeat(CONTENT_EVAL_MAX_QUOTE + 10),
      comment: "c".repeat(CONTENT_EVAL_MAX_COMMENT + 10),
      question: "s".repeat(CONTENT_EVAL_MAX_QUESTION + 10),
      before: "b".repeat(CONTENT_EVAL_MAX_EXAMPLE + 10),
      after: "a".repeat(CONTENT_EVAL_MAX_EXAMPLE + 10)
    }]
  });

  assert.equal(result.good.quote.length, CONTENT_EVAL_MAX_QUOTE);
  assert.equal(result.good.comment.length, CONTENT_EVAL_MAX_COMMENT);
  assert.equal(result.improvements[0].quote.length, CONTENT_EVAL_MAX_QUOTE);
  assert.equal(result.improvements[0].comment.length, CONTENT_EVAL_MAX_COMMENT);
  assert.equal(result.improvements[0].question.length, CONTENT_EVAL_MAX_QUESTION);
  assert.equal(result.improvements[0].before.length, CONTENT_EVAL_MAX_EXAMPLE);
  assert.equal(result.improvements[0].after.length, CONTENT_EVAL_MAX_EXAMPLE);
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

test("contentEvalProgressMessage uses qualitative text without a score", () => {
  for (let mark = 0; mark <= 8; mark += 1) {
    const message = contentEvalProgressMessage(mark);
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
});

test("copy text includes the rubric without numeric scores", () => {
  const text = "I like cats.";
  const loaded = buildCopyText(text, {
    overallScore: 90,
    mistakes: [],
    topicFeedback: { onTopicSummary: "古いPREP" },
    contentEvaluation: {
      area_bands: {
        topic: "7-8",
        new_information: "5-6",
        structure: "7-8",
        connections: "3-4"
      },
      weak_area: "connections",
      mark: 5,
      good: {
        quote: "My favorite animal is the dog.",
        comment: "最初に一番言いたいことを書いているので、何の話かすぐに分かるよ。"
      },
      improvements: [{
        check: "connections",
        quote: "I like dogs. I cannot have one.",
        comment: "反対のことを言うときは but でつなぐと分かりやすいよ。",
        before: "I like dogs. I cannot have one.",
        after: "I like dogs, but I cannot have one."
      }]
    }
  });

  assert.equal(loaded.includes("【内容】"), true);
  assert.equal(loaded.includes("よく書けています。"), true);
  assert.equal(loaded.includes("テーマ: とてもよい"), true);
  assert.equal(loaded.includes("新しい情報: よい"), true);
  assert.equal(loaded.includes("特に伸ばしたいところ: つながり"), true);
  assert.equal(loaded.includes("【よかったところ】"), true);
  assert.equal(loaded.includes("【改善ポイント】"), true);
  assert.equal(loaded.includes("前: I like dogs. I cannot have one."), true);
  assert.equal(loaded.includes("後: I like dogs, but I cannot have one."), true);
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
