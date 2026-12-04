import test from "node:test";
import assert from "node:assert/strict";
import { buildCheckPrompt } from "../../src/config/prompts.js";
import { CHECKER_MODES, buildTooShortFeedback } from "../../src/config/testMode.js";
import { validateAndFixResponse } from "../../src/lib/validators.js";
import { sanitizeInput } from "../../src/lib/sanitize.js";
import { buildCopyText, UNSCORED_SCORE_LABEL } from "../../src/lib/utils.js";

function generateSampleText(length = 600) {
  return Array.from({ length }, (_, idx) => String.fromCharCode(65 + (idx % 26))).join("");
}

test("buildCheckPrompt truncates input to 400 characters", () => {
  const input = generateSampleText(600);
  const prompt = buildCheckPrompt(input);
  const truncated = input.slice(0, 400);

  const match = prompt.match(/<student_text>\n([\s\S]*)\n<\/student_text>/);
  assert.ok(match, "Prompt should contain the student text wrapper");
  assert.equal(
    match[1],
    truncated,
    "Prompt should embed only the first 400 characters"
  );
});

test("validateAndFixResponse normalizes mistakes and scores", () => {
  const raw = {
    mistakes: [
      {
        original: "I go to school yesterday.",
        corrected: "I went to school yesterday.",
      }
    ],
    overallScore: 100
  };

  const normalized = validateAndFixResponse(raw);

  assert.equal(normalized.mistakes.length, 1, "Mistake should be preserved");
  assert.equal(
    normalized.mistakes[0].explanation,
    "説明がありません",
    "Missing explanations should default"
  );
  assert.match(
    normalized.mistakes[0].type,
    /grammar|vocabulary|spelling/,
    "Mistake type should fall back to grammar"
  );
  assert.ok(
    normalized.overallScore < 100,
    "Score should be reduced when mistakes are present"
  );

  const perfect = validateAndFixResponse({ mistakes: [], overallScore: 70 });
  assert.equal(perfect.overallScore, 100, "Perfect submissions should normalize to full score");
});

test("validateAndFixResponse ensures topicFeedback defaults", () => {
  const normalized = validateAndFixResponse({ mistakes: [] }, { expectTopicFeedback: true });
  assert.ok(normalized.topicFeedback, "topicFeedback should exist");
  assert.equal(typeof normalized.topicFeedback.onTopicSummary, "string");
  assert.equal(typeof normalized.topicFeedback.improvementTips, "string");
  assert.ok(normalized.topicFeedback.prepChecklist, "prepChecklist should exist");
  assert.equal(typeof normalized.topicFeedback.prepChecklist.point.met, "boolean");
});

test("validateAndFixResponse omits topicFeedback when not expected", () => {
  const normalized = validateAndFixResponse({ mistakes: [] }, { expectTopicFeedback: false });
  assert.equal(normalized.topicFeedback, null);
});

test("sanitizeInput strips HTML tags and scripts", () => {
  const unsafe = '<script>alert("x")</script><div>Hello <b>world</b>!</div>';
  const sanitized = sanitizeInput(unsafe);
  assert.equal(sanitized, "Hello world!");
});

test("an unscored test answer copies the no-score label and keeps the mistakes", () => {
  const text = "I word word.";
  const feedback = {
    status: "ok",
    unscored: true,
    overallScore: null,
    mistakes: [{ original: "word", corrected: "words", explanation: "note" }]
  };
  const copy = buildCopyText(text, feedback);
  assert.match(copy, new RegExp(`【スコア】\\n${UNSCORED_SCORE_LABEL}`));
  assert.match(copy, /word → words/);
  assert.equal(copy.includes("null"), false);

  const legacy = buildCopyText(text, buildTooShortFeedback("Sample Topic"));
  assert.match(legacy, /【スコア】\n0点/);
  assert.equal(legacy.includes(UNSCORED_SCORE_LABEL), false);
});

test("buildTooShortFeedback returns deterministic payload", () => {
  const feedback = buildTooShortFeedback("Sample Topic", CHECKER_MODES.TEST);
  assert.equal(feedback.status, "too_short");
  assert.equal(feedback.topicText, "Sample Topic");
  assert.equal(feedback.mode, CHECKER_MODES.TEST);
  assert.equal(feedback.mistakes.length, 0);
  assert.ok(feedback.pointsForImprovement.length > 0);
});
