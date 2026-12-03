import { TEST_MODE } from "../config/testMode.js";
import { countEffectiveWords, countSentences } from "./wordCount.js";

export const CONTENT_EVAL_MIN_WORDS = 25;
export const CONTENT_EVAL_MIN_SENTENCES = 3;

export const CONTENT_EVAL_MESSAGES = Object.freeze({
  tooShort: "15語未満の提出には、内容のフィードバックはありません。",
  needTopicAndLength: "内容のフィードバックは、テーマがあり、25語以上・3文以上のときに使えます。",
  needCheck: "チェックしたあと、テーマがあり、25語以上・3文以上で使えます。",
  needSubmit: "提出したあと、テーマがあり、25語以上・3文以上で使えます。",
  unavailable: "この提出には内容のフィードバックがありません。",
  mismatch: "このチェックの内容は確認できませんでした。"
});

function topicValue(topicText) {
  return typeof topicText === "string" ? topicText.trim() : "";
}

function isTooShortSubmission({ status, mode, wordCount }) {
  if (status === "too_short") return true;
  if (status === "ok" || status === "error") return false;
  return mode === "test" && wordCount < TEST_MODE.minWords;
}

/**
 * Content feedback is available only for a non-empty topic, at least 25
 * effective words, and at least 3 sentences. too_short test submissions
 * are never available, even if the counts would otherwise pass.
 */
export function contentEvalGate({ text = "", topicText = null, status = null, mode = null } = {}) {
  const source = typeof text === "string" ? text : "";
  const wordCount = countEffectiveWords(source);
  const sentenceCount = countSentences(source);
  const topic = topicValue(topicText);

  if (isTooShortSubmission({ status, mode, wordCount })) {
    return {
      available: false,
      reason: CONTENT_EVAL_MESSAGES.tooShort,
      wordCount,
      sentenceCount
    };
  }

  if (!topic || wordCount < CONTENT_EVAL_MIN_WORDS || sentenceCount < CONTENT_EVAL_MIN_SENTENCES) {
    return {
      available: false,
      reason: CONTENT_EVAL_MESSAGES.needTopicAndLength,
      wordCount,
      sentenceCount
    };
  }

  return {
    available: true,
    reason: "",
    wordCount,
    sentenceCount
  };
}

/**
 * Why the 内容 tab is disabled. A finished check uses the gate.
 * Before a check exists, the reason depends on practice vs time attack.
 */
export function contentEvalDisabledReason({
  hasResult = false,
  mode = null,
  text = "",
  topicText = null,
  status = null
} = {}) {
  if (!hasResult) {
    return mode === "test" ? CONTENT_EVAL_MESSAGES.needSubmit : CONTENT_EVAL_MESSAGES.needCheck;
  }
  return contentEvalGate({ text, topicText, status, mode }).reason;
}

export function contentEvalCacheKey({ submissionId = null, text = "", topicText = null } = {}) {
  if (typeof submissionId === "string" && submissionId.trim()) {
    return `id:${submissionId.trim()}`;
  }
  const raw = `${topicValue(topicText)}\u0000${typeof text === "string" ? text : ""}`;
  let hash = 5381;
  for (let index = 0; index < raw.length; index += 1) {
    hash = Math.imul(hash, 33) ^ raw.charCodeAt(index);
  }
  return `text:${(hash >>> 0).toString(16)}:${raw.length}`;
}
