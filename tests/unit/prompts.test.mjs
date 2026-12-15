import { test } from "node:test";
import assert from "node:assert/strict";

const {
  SYSTEM_MESSAGE,
  SYSTEM_MESSAGE_VARIANTS,
  CONTENT_EVAL_SYSTEM_MESSAGE,
  CONTENT_EVAL_GROQ_SETTINGS,
  buildCheckPrompt,
  buildContentEvalPrompt,
  GROQ_SETTINGS
} = await import("../../src/config/prompts.js");

test("grammar prompt contains the student text and not the topic or PREP", () => {
  const prompt = buildCheckPrompt("Sample text.", "My hobby", { includePrepFeedback: true });
  assert.ok(prompt.includes("<student_text>"), "student text wrapper missing");
  assert.ok(prompt.includes("Sample text."), "student text missing");
  assert.equal(prompt.includes("<topic>"), false);
  assert.equal(prompt.includes("My hobby"), false);
  assert.equal(prompt.includes("topicFeedback"), false);
  assert.equal(prompt.includes("prepChecklist"), false);
  assert.equal(prompt.includes("point="), false);
});

test("content eval prompt includes the topic and the student text", () => {
  const prompt = buildContentEvalPrompt("I like soccer.", "What is your hobby?");
  assert.ok(prompt.includes("<topic>"), "topic wrapper missing");
  assert.ok(prompt.includes("What is your hobby?"), "topic text missing");
  assert.ok(prompt.includes("<student_text>"), "student text wrapper missing");
  assert.ok(prompt.includes("I like soccer."), "student text missing");
  assert.equal(prompt.includes("topicFeedback"), false);
  assert.equal(prompt.includes("prepChecklist"), false);
  assert.equal(prompt.includes("point="), false);
  assert.equal(prompt.includes("PREP"), false);
});

test("content eval system message uses the rubric and keeps comments Japanese", () => {
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.startsWith("You are a friendly reader"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("simple Japanese"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("Grammar, spelling, and punctuation are checked separately"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("RUBRIC"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("SCORING"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("FEEDBACK"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("do not rewrite"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("<student_text>"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes('"area_bands"'));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes('"weak_area"'));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes('"mark"'));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes('"good"'));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes('"improvements"'));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("new_information"));
  assert.ok(CONTENT_EVAL_SYSTEM_MESSAGE.includes("connections"));
  assert.equal(CONTENT_EVAL_SYSTEM_MESSAGE.includes("prepChecklist"), false);
  assert.equal(CONTENT_EVAL_SYSTEM_MESSAGE.includes("topicFeedback"), false);
});

test("content eval uses the grammar model with a 1500 token ceiling", () => {
  assert.equal(CONTENT_EVAL_GROQ_SETTINGS.model, GROQ_SETTINGS.model);
  assert.equal(CONTENT_EVAL_GROQ_SETTINGS.model, "openai/gpt-oss-20b");
  assert.equal(CONTENT_EVAL_GROQ_SETTINGS.reasoning_effort, "low");
  assert.equal(CONTENT_EVAL_GROQ_SETTINGS.max_tokens, 1500);
  assert.deepEqual(CONTENT_EVAL_GROQ_SETTINGS.response_format, { type: "json_object" });
  assert.equal(CONTENT_EVAL_GROQ_SETTINGS.temperature, GROQ_SETTINGS.temperature);
});

test("system message is English rules with Japanese explanations and skips server-owned surface rules", () => {
  assert.ok(SYSTEM_MESSAGE.startsWith("You are an English writing teacher"), "rules should be English");
  assert.ok(SYSTEM_MESSAGE.includes("easy Japanese"), "explanations must stay Japanese");
  assert.ok(
    SYSTEM_MESSAGE.includes("Sentence-start capitals, capital \"I\""),
    "should tell the model to skip server-owned surface rules"
  );
  assert.ok(
    SYSTEM_MESSAGE.includes("spacing around , . ? !"),
    "should tell the model to skip punctuation spacing (server-owned)"
  );
  assert.ok(
    SYSTEM_MESSAGE.includes('spelling: set to "" (empty). The server writes it.'),
    "spelling explanations should be left empty for the server"
  );
  assert.ok(
    SYSTEM_MESSAGE.includes("not a real English spelling"),
    "spelling should cover real misspellings"
  );
  assert.equal(
    SYSTEM_MESSAGE.includes("space before , or ."),
    false,
    "active prompt should not ask the model to reason about punctuation spacing"
  );
  assert.equal(
    SYSTEM_MESSAGE.includes("missing/wrong mid-sentence"),
    false,
    "active prompt should not ask the model to flag mid-sentence punct"
  );
});

test("prompt variants expose baseline JA and intermediate English for measurement", () => {
  assert.ok(SYSTEM_MESSAGE_VARIANTS.baseline_ja.includes("あなたは日本の中学生向け"));
  assert.ok(SYSTEM_MESSAGE_VARIANTS.en_rules.includes("space before , or ."));
  assert.equal(SYSTEM_MESSAGE_VARIANTS.en_rules_no_punct, SYSTEM_MESSAGE);
});

test("GROQ_SETTINGS: low reasoning, temp 0.3, seed for iteration", () => {
  assert.equal(GROQ_SETTINGS.reasoning_effort, "low");
  assert.equal(GROQ_SETTINGS.model, "openai/gpt-oss-20b");
  assert.equal(GROQ_SETTINGS.temperature, 0.3);
  assert.equal(GROQ_SETTINGS.seed, 42);
});
