import { NextResponse } from "next/server";
import { enqueue } from "./queue";
import { fetchGroqFeedback } from "./groqFeedback";
import { buildCheckPrompt } from "@/config/prompts";
import { ERRORS, HTTP_STATUS } from "@/config/errors";
import { validateAndFixResponse } from "@/lib/validators";
import { applyFeedbackPolicy } from "@/lib/applyFeedbackPolicy";
import { saveCheck } from "@/lib/saveCheck";
import { metricsFromGroq } from "@/lib/checkMetrics";
import { MAX_CHAR_COUNT } from "@/features/writing-checker/constants";
import { sanitizeInput } from "@/lib/sanitize";
import { normalizeTopicText } from "@/lib/normalizeTopicText";
import { CHECKER_MODES, TEST_MODE } from "@/config/testMode";
import { countEffectiveWords } from "@/lib/wordCount";
import { attachGuestCookie, getGuestSession } from "@/lib/guestSession";
import {
  CHECK_RATE_LIMIT_SECONDS,
  releaseCheckRateLimit,
  retryAfterFromTimestamp,
  tryConsumeCheckRateLimit
} from "@/lib/checkRateLimit";
import { parseRetryAfterSeconds } from "@/lib/retryAfter";
import { tryReserveDailyCheck } from "@/lib/dailyCheckCap";
import {
  releaseGuestDailyCheck,
  tryReserveGuestDailyCheck
} from "@/lib/guestDailyCheckCap";
import { readRequestTimeZone } from "@/lib/guestTimeZone";
import { scheduleCheckAlerts } from "@/lib/alerts";

// A check can wait in the process-local queue, call Groq, retry JSON
// formatting, and then call the fallback model. That can run past 20 seconds.
// 300 seconds is the Fluid Compute default and the Hobby plan maximum, and
// a value set here overrides a shorter project setting.
export const maxDuration = 300;

const CLASS11_API_KEY = process.env.GROQ_API_KEY_11;

function dailyCapResponse() {
  return NextResponse.json(
    { error: ERRORS.DAILY_CAP_REACHED },
    { status: HTTP_STATUS.SERVICE_UNAVAILABLE }
  );
}

function guestLimitResponse(guestLimit) {
  return NextResponse.json(
    {
      error: ERRORS.GUEST_DAILY_LIMIT_REACHED,
      guestLimit
    },
    { status: HTTP_STATUS.SERVICE_UNAVAILABLE }
  );
}

function rateLimitedResponse(retryAfterSeconds) {
  const seconds = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 1));
  return NextResponse.json(
    {
      error: ERRORS.RATE_LIMIT_EXCEEDED,
      retryAfterSeconds: seconds
    },
    {
      status: HTTP_STATUS.RATE_LIMIT,
      headers: { "Retry-After": String(seconds) }
    }
  );
}

async function releaseAcquiredSlot(slot) {
  if (!slot?.acquired) return;
  await releaseCheckRateLimit(slot.sessionId, slot.previousCheckedAt);
}

export async function POST(req) {
  // Captured before enqueue so duration_ms includes time spent waiting.
  const startedAt = Date.now();
  const sessionInfo = getGuestSession(req);

  function alertErrorCode(groqResult, thrown) {
    if (groqResult?.spendLimited) return "blocked_api_access";
    if (groqResult?.rateLimited) return "rate_limited";
    if (thrown) return "exception";
    if (groqResult && groqResult.ok === false) return "check_failed";
    return null;
  }

  // Alerts run after the row is saved. They must not change the response.
  async function persistCheck(fields, groqResult = null, dailyCap = null, thrown = false) {
    const row = {
      ...fields,
      ...metricsFromGroq(groqResult, startedAt)
    };
    const id = await saveCheck(row);
    const reserved = dailyCap?.reason === "reserved";
    scheduleCheckAlerts({
      status: row.status,
      usedFallback: row.usedFallback === true,
      durationMs: row.durationMs,
      model: row.model,
      count: reserved ? dailyCap.count : null,
      cap: reserved ? dailyCap.cap : null,
      errorCode: alertErrorCode(groqResult, thrown),
      groqBlocked: groqResult?.spendLimited === true
    });
    return id;
  }

  try {
    const response = await enqueue(req, async (r) => {
      const body = await r.json().catch(() => ({}));
      const text = sanitizeInput(body?.text ?? "");
      const requestedMode =
        body?.mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE;
      const isTestMode = requestedMode === CHECKER_MODES.TEST;

      const topicText = normalizeTopicText(body?.topicText ?? body?.topic);
      if (isTestMode && !topicText) {
        return NextResponse.json({ error: ERRORS.NO_TOPIC }, { status: HTTP_STATUS.BAD_REQUEST });
      }

      if (!text && !isTestMode) {
        return NextResponse.json({ error: ERRORS.NO_TEXT }, { status: HTTP_STATUS.BAD_REQUEST });
      }

      if (text.length > MAX_CHAR_COUNT) {
        return NextResponse.json({ error: ERRORS.TEXT_TOO_LONG }, { status: HTTP_STATUS.BAD_REQUEST });
      }

      if (!CLASS11_API_KEY) {
        console.error("Missing required server configuration (Groq API key)");
        return NextResponse.json({ error: ERRORS.SERVER_ERROR }, { status: HTTP_STATUS.SERVER_ERROR });
      }

      const wordCount = countEffectiveWords(text);

      const timeZone = readRequestTimeZone(r, body);

      // A test answer with no effective words is not saved. 1–14 words continue
      // into the normal check below and come back status "ok" with no score.
      if (isTestMode && wordCount === 0) {
        return NextResponse.json({ error: ERRORS.NO_TEXT }, { status: HTTP_STATUS.BAD_REQUEST });
      }

      const consumedAtMs = Date.now();
      const rateLimit = await tryConsumeCheckRateLimit(sessionInfo.sessionId);
      if (rateLimit.limited) {
        return rateLimitedResponse(rateLimit.retryAfterSeconds);
      }

      const prompt = buildCheckPrompt(text);

      // Validation and the 60s throttle returned above, so they do not take
      // a guest slot or a global slot. A test answer of 1–14 words does.
      // The guest slot is taken
      // before the global cap. A global refusal gives the guest slot back.
      // A Groq failure below keeps both slots.
      const guestCap = await tryReserveGuestDailyCheck({
        sessionId: sessionInfo.sessionId,
        timeZone
      });
      if (!guestCap.allowed) {
        await releaseAcquiredSlot(rateLimit);
        if (guestCap.reason === "cap" && guestCap.guestLimit) {
          return guestLimitResponse(guestCap.guestLimit);
        }
        return NextResponse.json(
          { error: ERRORS.SERVER_ERROR },
          { status: HTTP_STATUS.SERVER_ERROR }
        );
      }

      const dailyCap = await tryReserveDailyCheck();
      if (!dailyCap.allowed) {
        if (guestCap.reserved) {
          await releaseGuestDailyCheck({
            sessionId: sessionInfo.sessionId,
            resetAt: guestCap.resetAt
          });
        }
        await releaseAcquiredSlot(rateLimit);
        return dailyCapResponse();
      }

      let groqResult = null;
      try {
        groqResult = await fetchGroqFeedback({
          apiKey: CLASS11_API_KEY,
          prompt
        });

        if (!groqResult.ok) {
          await releaseAcquiredSlot(rateLimit);
          await persistCheck({
            studentText: text,
            topicText,
            mode: requestedMode,
            status: "error",
            feedback: { status: "error", mode: requestedMode, topicText: topicText || null }
          }, groqResult, dailyCap);
          if (groqResult.rateLimited) {
            return rateLimitedResponse(
              parseRetryAfterSeconds(
                groqResult.retryAfterSeconds,
                Date.now(),
                CHECK_RATE_LIMIT_SECONDS
              )
            );
          }
          if (groqResult.spendLimited) {
            return NextResponse.json(
              { error: ERRORS.SPEND_LIMIT_REACHED },
              { status: HTTP_STATUS.SERVICE_UNAVAILABLE }
            );
          }
          return NextResponse.json(
            { error: groqResult.publicError || ERRORS.SERVER_ERROR },
            { status: HTTP_STATUS.SERVER_ERROR }
          );
        }

        let parsedFeedback = validateAndFixResponse(groqResult.parsed, {
          expectTopicFeedback: false
        });
        parsedFeedback.mode = requestedMode;
        parsedFeedback.status = "ok";

        if (parsedFeedback) {
          parsedFeedback.topicText = topicText || null;
          parsedFeedback = applyFeedbackPolicy(text, parsedFeedback);
          // Practice mode still scores short writing. A test answer under
          // minWords keeps the mistake list, but overallScore is null and
          // unscored is true. Status stays "ok". Older too_short rows are
          // left as they were; this path does not write that status.
          if (isTestMode && wordCount < TEST_MODE.minWords) {
            parsedFeedback = {
              ...parsedFeedback,
              overallScore: null,
              unscored: true
            };
          }
        }

        const checkId = await persistCheck({
          studentText: text,
          topicText,
          mode: requestedMode,
          status: "ok",
          feedback: parsedFeedback
        }, groqResult, dailyCap);

        const responseBody = {
          submissionId: checkId,
          feedback: parsedFeedback
        };
        if (guestCap.guestLimit) responseBody.guestLimit = guestCap.guestLimit;
        if (rateLimit.acquired) {
          responseBody.retryAfterSeconds = retryAfterFromTimestamp(consumedAtMs);
        }

        return NextResponse.json(responseBody, { status: HTTP_STATUS.OK });
      } catch (error) {
        await releaseAcquiredSlot(rateLimit);
        await persistCheck({
          studentText: text,
          topicText,
          mode: requestedMode,
          status: "error",
          feedback: { status: "error", mode: requestedMode, topicText: topicText || null }
        }, groqResult, dailyCap, true);
        throw error;
      }
    });

    attachGuestCookie(response, sessionInfo);
    return response;
  } catch (error) {
    console.error("Error:", error);
    const res = NextResponse.json(
      { error: ERRORS.SERVER_ERROR },
      { status: HTTP_STATUS.SERVER_ERROR }
    );
    attachGuestCookie(res, sessionInfo);
    return res;
  }
}
