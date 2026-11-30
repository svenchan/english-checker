// src/features/writing-checker/services/checkingService.js

import { CHECKER_MODES } from "@/config/testMode";
import { parseRetryAfterSeconds } from "@/lib/retryAfter";
import { studentFacingMessage } from "../lib/checkCooldown";

const CHECK_ENDPOINT = "/api/check";

/**
 * Submit writing for grammar checking.
 * @param {{ text: string; topicText?: string | null; mode?: string }} payload
 * @returns {Promise<import("../types/checker.types").FeedbackResponse>}
 */
export async function submitWritingCheck(payload) {
  const mode =
    payload?.mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE;
  const requestPayload = {
    ...payload,
    mode,
    testMode: mode === CHECKER_MODES.TEST
  };

  const response = await fetch(CHECK_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
