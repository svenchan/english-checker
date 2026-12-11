import { NextResponse } from "next/server";
import { fetchGroqFeedback } from "../check/groqFeedback";
import {
  CONTENT_EVAL_GROQ_SETTINGS,
  CONTENT_EVAL_SYSTEM_MESSAGE,
  buildContentEvalPrompt
} from "@/config/prompts";
import { ERRORS, HTTP_STATUS } from "@/config/errors";
import { CHECKER_MODES } from "@/config/testMode";
import { MAX_CHAR_COUNT } from "@/features/writing-checker/constants";
import { metricsFromGroq } from "@/lib/checkMetrics";
import { CHECK_RATE_LIMIT_SECONDS } from "@/lib/checkRateLimit";
import { CONTENT_EVAL_MESSAGES, contentEvalGate } from "@/lib/contentEvalGate";
import { validateContentEvaluation } from "@/lib/contentEvaluation";
import {
  releaseContentEvalSession,
  tryConsumeContentEvalSession
} from "@/lib/contentEvalSessionLimit";
import {
  feedbackObject,
  readCheckForContentEval,
  recordContentEvaluationMetrics,
  sameTopic,
  saveContentEvaluation
} from "@/lib/contentEvaluationStore";
import { tryReserveContentEvaluation } from "@/lib/dailyCheckCap";
import { attachGuestCookie, getGuestSession } from "@/lib/guestSession";
import { normalizeTopicText } from "@/lib/normalizeTopicText";
import { parseRetryAfterSeconds } from "@/lib/retryAfter";
import { sanitizeInput } from "@/lib/sanitize";

// Same ceiling as a grammar check: Groq, a JSON retry, and the fallback model
// can run past 20 seconds. 300 seconds is the Fluid Compute maximum.
export const maxDuration = 300;

const CLASS11_API_KEY = process.env.GROQ_API_KEY_11;

function jsonError(error, status, extra = {}, headers) {
  return NextResponse.json(
    extra && Object.keys(extra).length > 0 ? { error, ...extra } : { error },
    { status, headers }
  );
}

function rateLimitedResponse(retryAfterSeconds) {
  const seconds = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 1));
  return jsonError(
    ERRORS.RATE_LIMIT_EXCEEDED,
    HTTP_STATUS.RATE_LIMIT,
    { retryAfterSeconds: seconds },
    { "Retry-After": String(seconds) }
  );
}

function evaluationResponse(contentEvaluation) {
  return NextResponse.json({ contentEvaluation }, { status: HTTP_STATUS.OK });
}

export async function POST(req) {
  // Captured before the check is read so content_duration_ms includes the
  // whole request, the same way a grammar check times its queue wait.
  const startedAt = Date.now();
  const sessionInfo = getGuestSession(req);
  let sessionSlot = null;

  function releaseSessionSlot() {
    if (!sessionSlot?.consumedAt) return;
    releaseContentEvalSession(sessionInfo.sessionId, sessionSlot.consumedAt);
    sessionSlot = null;
  }

  function finish(response) {
    attachGuestCookie(response, sessionInfo);
    return response;
  }

  try {
    const body = await req.json().catch(() => ({}));
    const text = sanitizeInput(body?.text ?? "");
    const topicText = normalizeTopicText(body?.topicText ?? body?.topic);
    const mode = body?.mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE;
    const submissionId = typeof body?.submissionId === "string" ? body.submissionId.trim() : "";

    if (!text) {
      return finish(jsonError(ERRORS.NO_TEXT, HTTP_STATUS.BAD_REQUEST));
    }
    if (text.length > MAX_CHAR_COUNT) {
      return finish(jsonError(ERRORS.TEXT_TOO_LONG, HTTP_STATUS.BAD_REQUEST));
    }

    let row = null;
    if (submissionId) {
      const loaded = await readCheckForContentEval(submissionId);
      if (loaded.error) {
        return finish(jsonError(ERRORS.SERVER_ERROR, HTTP_STATUS.SERVER_ERROR));
      }
      row = loaded.row;
      const textMatches = Boolean(row)
        && row.student_text === text
        && sameTopic(row.topic_text, topicText);
      if (!loaded.configured || !textMatches) {
        return finish(jsonError(CONTENT_EVAL_MESSAGES.mismatch, HTTP_STATUS.BAD_REQUEST));
      }
      if (row.status !== "ok" && row.status !== "too_short") {
        return finish(jsonError(CONTENT_EVAL_MESSAGES.mismatch, HTTP_STATUS.BAD_REQUEST));
      }
      const stored = validateContentEvaluation(feedbackObject(row.feedback).contentEvaluation);
      if (row.status === "ok" && stored) {
        return finish(evaluationResponse(stored));
      }
    }

    const gate = contentEvalGate({
      text,
      topicText,
      status: row?.status ?? null,
      mode
    });
    if (!gate.available) {
      return finish(jsonError(gate.reason, HTTP_STATUS.BAD_REQUEST));
    }

    if (!CLASS11_API_KEY) {
      console.error("Missing required server configuration (Groq API key)");
      return finish(jsonError(ERRORS.SERVER_ERROR, HTTP_STATUS.SERVER_ERROR));
    }

    // Saved checks are limited by the daily cap and by the stored result.
    // Calls with no check id get a separate, lighter session limit.
    if (!submissionId) {
      sessionSlot = tryConsumeContentEvalSession(sessionInfo.sessionId);
      if (sessionSlot.limited) {
        return finish(rateLimitedResponse(sessionSlot.retryAfterSeconds));
      }
    }

    const dailyCap = await tryReserveContentEvaluation();
    if (!dailyCap.allowed) {
      releaseSessionSlot();
      return finish(jsonError(ERRORS.DAILY_CAP_REACHED, HTTP_STATUS.SERVICE_UNAVAILABLE));
    }

    const groqResult = await fetchGroqFeedback({
      apiKey: CLASS11_API_KEY,
      prompt: buildContentEvalPrompt(text, topicText),
      systemMessage: CONTENT_EVAL_SYSTEM_MESSAGE,
      settings: CONTENT_EVAL_GROQ_SETTINGS
    });

    if (!groqResult.ok) {
      releaseSessionSlot();
      if (submissionId) {
        await recordContentEvaluationMetrics(
          submissionId,
          text,
          topicText,
          metricsFromGroq(groqResult, startedAt)
        );
      }
      if (groqResult.rateLimited) {
        return finish(rateLimitedResponse(
          parseRetryAfterSeconds(
            groqResult.retryAfterSeconds,
            Date.now(),
            CHECK_RATE_LIMIT_SECONDS
          )
        ));
      }
      if (groqResult.spendLimited) {
        return finish(jsonError(ERRORS.SPEND_LIMIT_REACHED, HTTP_STATUS.SERVICE_UNAVAILABLE));
      }
      return finish(jsonError(
        groqResult.publicError || ERRORS.SERVER_ERROR,
        HTTP_STATUS.SERVER_ERROR
      ));
    }

    const contentEvaluation = validateContentEvaluation(groqResult.parsed, { allowLegacy: false });
    if (!contentEvaluation) {
      console.error("Content evaluation returned an unusable shape");
      if (submissionId) {
        await recordContentEvaluationMetrics(
          submissionId,
          text,
          topicText,
          metricsFromGroq(groqResult, startedAt)
        );
      }
      return finish(jsonError(ERRORS.SERVER_ERROR, HTTP_STATUS.SERVER_ERROR));
    }
    if (submissionId) {
      await saveContentEvaluation(
        submissionId,
        text,
        topicText,
        contentEvaluation,
        metricsFromGroq(groqResult, startedAt)
      );
    }

    return finish(evaluationResponse(contentEvaluation));
  } catch (error) {
    releaseSessionSlot();
    const code = error && typeof error === "object" && error.code ? String(error.code) : "";
    console.error("Content evaluation failed", code);
    return finish(jsonError(ERRORS.SERVER_ERROR, HTTP_STATUS.SERVER_ERROR));
  }
}
