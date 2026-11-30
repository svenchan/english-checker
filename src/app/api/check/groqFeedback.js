import { ERRORS } from "../../../config/errors.js";
import { GROQ_SETTINGS, SYSTEM_MESSAGE } from "../../../config/prompts.js";
import { CHECK_RATE_LIMIT_SECONDS } from "../../../lib/checkRateLimit.js";
import { metricModel, metricTokenCount } from "../../../lib/checkMetrics.js";
import { parseRetryAfterSeconds } from "../../../lib/retryAfter.js";

export const GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions";

// Same Groq key and JSON object mode as the primary. A different family, so a
// gpt-oss-20b outage can still return feedback the existing validator accepts.
export const FALLBACK_GROQ_MODEL = "llama-3.3-70b-versatile";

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

async function readErrorMessage(response) {
  const data = await response.json().catch(() => ({}));
  return typeof data?.error?.message === "string" ? data.error.message : "";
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
    const message = await readErrorMessage(response);
    console.error("Groq model failed:", args.model, response.status, message);
    if (response.status === 429) {
      return { rateLimited: true, retryAfterSeconds: retryAfterSecondsFromHeader(response) };
    }
    if (JSON_FORMAT_FAILURE.test(message)) {
      response = await postModel({ ...args, useJsonResponseFormat: false });
      if (!response) return { failed: true, failedAfterJsonRetry: true };
      if (!response.ok) {
        const retryMessage = await readErrorMessage(response);
        console.error("Groq JSON retry failed:", args.model, response.status, retryMessage);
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

/**
 * Ask the primary Groq model for JSON feedback. On a 5xx, model outage,
 * transport error, or a failed JSON-format retry, try the fallback model
 * on the same API key. A 429 is returned as-is so we do not add load.
 */
export async function fetchGroqFeedback({
  apiKey,
  prompt,
  fetchImpl = fetch,
  primaryModel = GROQ_SETTINGS.model,
  fallbackModel = FALLBACK_GROQ_MODEL,
  settings = GROQ_SETTINGS,
  systemMessage = SYSTEM_MESSAGE
} = {}) {
  const shared = { fetchImpl, apiKey, prompt, settings, systemMessage };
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

  return { ok: false, publicError: ERRORS.SERVER_ERROR, usedFallback: true };
}
