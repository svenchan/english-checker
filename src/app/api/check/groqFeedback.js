import { ERRORS } from "../../../config/errors.js";
import { GROQ_SETTINGS, SYSTEM_MESSAGE } from "../../../config/prompts.js";
import { CHECK_RATE_LIMIT_SECONDS } from "../../../lib/checkRateLimit.js";
import { metricModel, metricTokenCount } from "../../../lib/checkMetrics.js";
import { parseRetryAfterSeconds } from "../../../lib/retryAfter.js";

const DEFAULT_GROQ_BASE_URL = "https://api.groq.com/openai/v1";

/**
 * Base URL for the Groq OpenAI-compatible endpoint. Tests point this at a
 * local mock server via GROQ_BASE_URL; production leaves it unset.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function groqBaseUrl(env = process.env) {
  const raw = env?.GROQ_BASE_URL;
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim().replace(/\/+$/, "");
  }
  return DEFAULT_GROQ_BASE_URL;
}

export const GROQ_CHAT_COMPLETIONS_URL = `${groqBaseUrl()}/chat/completions`;

// Same Groq key and JSON object mode as the primary. Same gpt-oss family
// (a bigger model): this covers a 20b-specific outage or a 20b JSON failure,
// not a family-wide outage.
export const FALLBACK_GROQ_MODEL = "openai/gpt-oss-120b";

// Test switch. Ignored when VERCEL_ENV is production.
export function shouldForceFallback(env) {
  if (!env || typeof env !== "object") return false;
  if (env.VERCEL_ENV === "production") return false;
  return env.FORCE_GROQ_FALLBACK === "1";
}

// Groq spend limits: HTTP 400 and error.code "blocked_api_access".
// https://console.groq.com/docs/spend-limits
// The limit is organisation-wide, so the fallback model is blocked too.
export const GROQ_SPEND_LIMIT_CODE = "blocked_api_access";
export const GROQ_SPEND_LIMIT_LOG = "Groq spend limit reached; blocked_api_access";

const JSON_FORMAT_FAILURE = /failed\s*_?generation|failed to generate json/i;

function isGptOss(model) {
  return typeof model === "string" && model.startsWith("openai/gpt-oss");
}

function buildRequestBody(model, prompt, { useJsonResponseFormat, settings, systemMessage }) {
  const requestBody = {
    model,
    messages: [
      { role: "system", content: systemMessage },
      { role: "user", content: prompt }
    ],
    temperature: settings.temperature,
    max_tokens: settings.max_tokens
  };

  // reasoning_effort and seed are for gpt-oss. Sending them to Llama can 400.
  if (isGptOss(model)) {
    if (settings.reasoning_effort) {
      requestBody.reasoning_effort = settings.reasoning_effort;
    }
    if (settings.seed != null) {
      requestBody.seed = settings.seed;
    }
  }

  if (useJsonResponseFormat) {
    requestBody.response_format = settings.response_format;
  }

  return requestBody;
}

function retryAfterSecondsFromHeader(response) {
  return parseRetryAfterSeconds(
    response?.headers?.get?.("retry-after"),
    Date.now(),
    CHECK_RATE_LIMIT_SECONDS
  );
}

async function readGroqError(response) {
  const data = await response.json().catch(() => ({}));
  const error = data?.error;
  if (!error || typeof error !== "object") return { message: "", code: "" };
  return {
    message: typeof error.message === "string" ? error.message : "",
    code: typeof error.code === "string" ? error.code : ""
  };
}

function isSpendLimitBlocked(status, groqError) {
  return status === 400 && groqError.code === GROQ_SPEND_LIMIT_CODE;
}

function usageFrom(data) {
  const usage = data?.usage;
  if (!usage || typeof usage !== "object") {
    return { promptTokens: null, completionTokens: null };
  }
  return {
    promptTokens: metricTokenCount(usage.prompt_tokens),
    completionTokens: metricTokenCount(usage.completion_tokens)
  };
}

function answeredModel(requested, data) {
  const asked = metricModel(requested);
  const reported = metricModel(data?.model);
  if (!asked) return null;
  if (reported === asked || (reported && reported.startsWith(`${asked}-`))) return reported;
  return asked;
}

function parseModelContent(data) {
  let responseText = data?.choices?.[0]?.message?.content || "";
  if (typeof responseText !== "string") return null;
  responseText = responseText.replace(/```json\n?/gi, "").replace(/```\n?/g, "").trim();
  try {
    return JSON.parse(responseText);
  } catch {
    const first = responseText.indexOf("{");
    const last = responseText.lastIndexOf("}");
    if (first === -1 || last === -1 || last <= first) return null;
    try {
      return JSON.parse(responseText.slice(first, last + 1));
    } catch {
      return null;
    }
  }
}

async function postModel({
  fetchImpl,
  apiKey,
  model,
  prompt,
  useJsonResponseFormat,
  settings,
  systemMessage
}) {
  try {
    return await fetchImpl(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(
        buildRequestBody(model, prompt, { useJsonResponseFormat, settings, systemMessage })
      )
    });
  } catch (error) {
    console.error("Groq request failed:", model, error);
    return null;
  }
}

async function attemptModel(args) {
  let response = await postModel({ ...args, useJsonResponseFormat: true });
  if (!response) return { failed: true, transport: true };

  if (!response.ok) {
    const groqError = await readGroqError(response);
    if (isSpendLimitBlocked(response.status, groqError)) {
      console.error(GROQ_SPEND_LIMIT_LOG);
      return { failed: true, spendLimited: true };
    }
    console.error("Groq model failed:", args.model, response.status, groqError.message);
    if (response.status === 429) {
      return { rateLimited: true, retryAfterSeconds: retryAfterSecondsFromHeader(response) };
    }
    if (JSON_FORMAT_FAILURE.test(groqError.message)) {
      response = await postModel({ ...args, useJsonResponseFormat: false });
      if (!response) return { failed: true, failedAfterJsonRetry: true };
      if (!response.ok) {
        const retryError = await readGroqError(response);
        if (isSpendLimitBlocked(response.status, retryError)) {
          console.error(GROQ_SPEND_LIMIT_LOG);
          return { failed: true, spendLimited: true };
        }
        console.error("Groq JSON retry failed:", args.model, response.status, retryError.message);
        if (response.status === 429) {
          return { rateLimited: true, retryAfterSeconds: retryAfterSecondsFromHeader(response) };
        }
        return { failed: true, failedAfterJsonRetry: true, status: response.status };
      }
    } else {
      return { failed: true, status: response.status };
    }
  }

  const data = await response.json().catch(() => null);
  const parsed = parseModelContent(data);
  if (!parsed || typeof parsed !== "object") {
    console.error("Groq model returned unreadable JSON:", args.model);
    return { failed: true, invalidJson: true };
  }
  return {
    ok: true,
    parsed,
    model: answeredModel(args.model, data),
    ...usageFrom(data)
  };
}

function spendLimitResult(usedFallback) {
  return {
    ok: false,
    spendLimited: true,
    publicError: ERRORS.SPEND_LIMIT_REACHED,
    usedFallback
  };
}

/**
 * Ask the primary Groq model for JSON feedback. On a 5xx, model outage,
 * transport error, or a failed JSON-format retry, try the fallback model
 * on the same API key. A 429 is returned as-is so we do not add load.
 * HTTP 400 blocked_api_access is the organisation spend limit. Every key is
 * blocked, so the fallback model is not called.
 * FORCE_GROQ_FALLBACK=1 skips the primary call unless VERCEL_ENV is production.
 */
export async function fetchGroqFeedback({
  apiKey,
  prompt,
  fetchImpl = fetch,
  primaryModel = GROQ_SETTINGS.model,
  fallbackModel = FALLBACK_GROQ_MODEL,
  settings = GROQ_SETTINGS,
  systemMessage = SYSTEM_MESSAGE,
  env = process.env
} = {}) {
  const shared = { fetchImpl, apiKey, prompt, settings, systemMessage };

  if (shouldForceFallback(env)) {
    console.info("Primary Groq model skipped by FORCE_GROQ_FALLBACK");
  } else {
    const primary = await attemptModel({ ...shared, model: primaryModel });
    if (primary.ok) {
      return {
        ok: true,
        parsed: primary.parsed,
        model: primary.model,
        usedFallback: false,
        promptTokens: primary.promptTokens,
        completionTokens: primary.completionTokens
      };
    }
    if (primary.rateLimited) {
      return {
        ok: false,
        rateLimited: true,
        retryAfterSeconds: primary.retryAfterSeconds,
        usedFallback: false
      };
    }
    if (primary.spendLimited) return spendLimitResult(false);
  }

  const fallback = await attemptModel({ ...shared, model: fallbackModel });
  if (fallback.ok) {
    console.info("Groq fallback model used:", fallbackModel);
    return {
      ok: true,
      parsed: fallback.parsed,
      model: fallback.model,
      usedFallback: true,
      promptTokens: fallback.promptTokens,
      completionTokens: fallback.completionTokens
    };
  }
  if (fallback.rateLimited) {
    return {
      ok: false,
      rateLimited: true,
      retryAfterSeconds: fallback.retryAfterSeconds,
      usedFallback: true
    };
  }
  if (fallback.spendLimited) return spendLimitResult(true);

  return { ok: false, publicError: ERRORS.SERVER_ERROR, usedFallback: true };
}
