import test from "node:test";
import assert from "node:assert/strict";
import { CONTENT_EVAL_MESSAGES, contentEvalGate } from "../../src/lib/contentEvalGate.js";
import { countEffectiveWords, countSentences } from "../../src/lib/wordCount.js";

const TOPIC = "What did you do last weekend?";

function writing({ words, sentences, extra = "" }) {
  const counts = Array.from({ length: sentences }, () => 0);
  for (let index = 0; index < words; index += 1) counts[index % sentences] += 1;
  return counts
    .map((count, index) => {
      const tokens = [];
      for (let word = 0; word < count; word += 1) tokens.push(word === 0 ? "I" : "cats");
      if (extra && index === sentences - 1) tokens.splice(1, 0, extra);
      return `${tokens.join(" ")}.`;
    })
    .join(" ");
}

test("24 effective words stay closed and 25 words with 3 sentences open", () => {
  const short = writing({ words: 24, sentences: 3 });
  const ready = writing({ words: 25, sentences: 3 });
  assert.equal(countEffectiveWords(short), 24);
  assert.equal(countSentences(short), 3);
  assert.equal(countEffectiveWords(ready), 25);
  assert.equal(countSentences(ready), 3);

  const below = contentEvalGate({ text: short, topicText: TOPIC });
  const above = contentEvalGate({ text: ready, topicText: TOPIC });
  assert.equal(below.available, false);
  assert.equal(below.reason, CONTENT_EVAL_MESSAGES.needTopicAndLength);
  assert.equal(above.available, true);
  assert.equal(above.reason, "");
});

test("sentence count does not affect the gate at 25 words", () => {
  const one = writing({ words: 25, sentences: 1 });
  const two = writing({ words: 25, sentences: 2 });
  const three = writing({ words: 25, sentences: 3 });
  assert.equal(countSentences(one), 1);
  assert.equal(countSentences(two), 2);
  assert.equal(countEffectiveWords(one), 25);
  assert.equal(countEffectiveWords(two), 25);
  assert.equal(countSentences(three), 3);

  assert.equal(contentEvalGate({ text: one, topicText: TOPIC }).available, true);
  assert.equal(contentEvalGate({ text: two, topicText: TOPIC }).available, true);
  assert.equal(contentEvalGate({ text: three, topicText: TOPIC }).available, true);
});

test("loanwords and mid-sentence proper nouns do not count toward 25 words", () => {
  const withLoanword = writing({ words: 24, sentences: 3, extra: "sushi" });
  const loanwordStillShort = contentEvalGate({ text: withLoanword, topicText: TOPIC });
  assert.equal(countEffectiveWords(withLoanword), 24);
  assert.equal(loanwordStillShort.available, false);

  const loanwordEnough = writing({ words: 25, sentences: 3, extra: "sushi" });
  assert.equal(countEffectiveWords(loanwordEnough), 25);
  assert.equal(contentEvalGate({ text: loanwordEnough, topicText: TOPIC }).available, true);

  const withName = writing({ words: 24, sentences: 3, extra: "Ken" });
  assert.equal(countEffectiveWords(withName), 24);
  assert.equal(contentEvalGate({ text: withName, topicText: TOPIC }).available, false);

  const nameEnough = writing({ words: 25, sentences: 3, extra: "Tokyo" });
  assert.equal(countEffectiveWords(nameEnough), 25);
  assert.equal(contentEvalGate({ text: nameEnough, topicText: TOPIC }).available, true);
});

test("an empty topic stays closed", () => {
  const text = writing({ words: 25, sentences: 3 });
  assert.equal(contentEvalGate({ text, topicText: "" }).available, false);
  assert.equal(contentEvalGate({ text, topicText: "   " }).available, false);
  assert.equal(contentEvalGate({ text, topicText: null }).available, false);
});

test("too_short submissions stay closed even when the counts would pass", () => {
  const text = writing({ words: 25, sentences: 3 });
  const result = contentEvalGate({ text, topicText: TOPIC, status: "too_short" });
  assert.equal(result.available, false);
  assert.equal(result.reason, CONTENT_EVAL_MESSAGES.tooShort);
});

test("a short test answer uses the length message, and only legacy too_short uses the 15-word message", () => {
  const text = writing({ words: 10, sentences: 3 });
  const testMode = contentEvalGate({ text, topicText: TOPIC, mode: "test", status: "ok" });
  const practice = contentEvalGate({ text, topicText: TOPIC, mode: "practice", status: "ok" });
  const legacy = contentEvalGate({ text, topicText: TOPIC, mode: "test", status: "too_short" });
  const missingStatus = contentEvalGate({ text, topicText: TOPIC, mode: "test" });
  assert.equal(testMode.available, false);
  assert.equal(testMode.reason, CONTENT_EVAL_MESSAGES.needTopicAndLength);
  assert.equal(practice.available, false);
  assert.equal(practice.reason, CONTENT_EVAL_MESSAGES.needTopicAndLength);
  assert.equal(legacy.available, false);
  assert.equal(legacy.reason, CONTENT_EVAL_MESSAGES.tooShort);
  assert.equal(missingStatus.reason, CONTENT_EVAL_MESSAGES.needTopicAndLength);
});
