// src/features/writing-checker/services/checkingService.js

import { ERRORS } from "@/config/errors";
import { CHECKER_MODES } from "@/config/testMode";
import { CONTENT_EVAL_MESSAGES } from "@/lib/contentEvalGate";
import { browserTimeZone, GUEST_TIME_ZONE_HEADER } from "@/lib/guestTimeZone";
import { parseRetryAfterSeconds } from "@/lib/retryAfter";
import { studentFacingMessage } from "../lib/checkCooldown";

const CONTENT_EVAL_ENDPOINT = "/api/content-eval";
const CONTENT_EVAL_ERROR_MESSAGES = new Set([
  ...Object.values(ERRORS),
  ...Object.values(CONTENT_EVAL_MESSAGES)
]);

const CHECK_ENDPOINT = "/api/check";

/**
 * Submit writing for grammar checking.
 * @param {{ text: string; topicText?: string | null; mode?: string }} payload
 * @returns {Promise<import("../types/checker.types").FeedbackResponse>}
 */
export async function submitWritingCheck(payload) {
  const mode =
    payload?.mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE;
  const timeZone = browserTimeZone();
  const requestPayload = {
    ...payload,
    mode,
    testMode: mode === CHECKER_MODES.TEST,
    timeZone
  };

  const response = await fetch(CHECK_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [GUEST_TIME_ZONE_HEADER]: timeZone
    },
    body: JSON.stringify(requestPayload)
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const payload = data && typeof data === "object" ? data : {};
    const error = new Error(studentFacingMessage(response.status, payload));
    error.status = response.status;
    error.payload = payload;
    error.retryAfterSeconds = parseRetryAfterSeconds(
      payload.retryAfterSeconds,
      Date.now(),
      parseRetryAfterSeconds(response.headers.get("Retry-After"), Date.now(), null)
    );
    throw error;
  }

  return data;
}

function contentEvalErrorMessage(status, payload) {
  if (Number(status) === 429) return ERRORS.RATE_LIMIT_EXCEEDED;
  const candidate = payload && typeof payload === "object" ? payload.error : null;
  if (typeof candidate === "string" && CONTENT_EVAL_ERROR_MESSAGES.has(candidate)) {
    return candidate;
  }
  return ERRORS.SERVER_ERROR;
}

/**
 * Ask for content feedback. The student page calls this the first time
 * 「内容」 is opened. Teacher replay does not.
 * @param {{ text: string, topicText?: string | null, mode?: string, submissionId?: string | null }} payload
 */
export async function requestContentEvaluation(payload) {
  const response = await fetch(CONTENT_EVAL_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: payload?.text ?? "",
      topicText: payload?.topicText ?? null,
      mode: payload?.mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE,
      submissionId: payload?.submissionId || undefined
    })
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(contentEvalErrorMessage(response.status, data));
    error.status = response.status;
    throw error;
  }

  const evaluation = data?.contentEvaluation;
  if (!evaluation || typeof evaluation !== "object") {
    throw new Error(ERRORS.SERVER_ERROR);
  }
  return evaluation;
}
