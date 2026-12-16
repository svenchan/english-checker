import test from "node:test";
import assert from "node:assert/strict";
import { ERRORS } from "../../src/config/errors.js";
import { GROQ_SETTINGS } from "../../src/config/prompts.js";
import {
  FALLBACK_GROQ_MODEL,
  GROQ_SPEND_LIMIT_LOG,
  fetchGroqFeedback,
  groqBaseUrl,
  shouldForceFallback
} from "../../src/app/api/check/groqFeedback.js";

const originalConsoleError = console.error;
const originalConsoleInfo = console.info;

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function feedbackResponse(mistakes = []) {
  return jsonResponse(200, {
    choices: [{ message: { content: JSON.stringify({ mistakes }) } }]
  });
}

test.beforeEach(() => {
  console.error = () => {};
  console.info = () => {};
});

test.afterEach(() => {
  console.error = originalConsoleError;
  console.info = originalConsoleInfo;
});

test("primary failure falls back to gpt-oss-120b on the same API key", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({
      model: body.model,
      authorization: init.headers.Authorization,
      reasoning_effort: body.reasoning_effort,
      seed: body.seed,
      response_format: body.response_format
    });
    if (body.model === GROQ_SETTINGS.model) {
      return jsonResponse(503, { error: { message: "model unavailable SECRET_PRIMARY" } });
    }
    return feedbackResponse([{ original: "go", corrected: "went" }]);
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, true);
  assert.equal(result.model, FALLBACK_GROQ_MODEL);
  assert.equal(result.model, "openai/gpt-oss-120b");
  assert.equal(result.parsed.mistakes[0].corrected, "went");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, "openai/gpt-oss-20b");
  assert.equal(calls[0].reasoning_effort, "low");
  assert.equal(calls[0].seed, GROQ_SETTINGS.seed);
  assert.equal(calls[0].authorization, "Bearer same-key");
  assert.equal(calls[1].model, "openai/gpt-oss-120b");
  assert.equal(calls[1].authorization, "Bearer same-key");
  assert.equal(calls[1].reasoning_effort, GROQ_SETTINGS.reasoning_effort);
  assert.equal(calls[1].seed, GROQ_SETTINGS.seed);
  assert.deepEqual(calls[1].response_format, { type: "json_object" });
  assert.equal(JSON.stringify(result).includes("SECRET_PRIMARY"), false);
});

test("shouldForceFallback is true only for FORCE_GROQ_FALLBACK=1 outside production", () => {
  assert.equal(
    shouldForceFallback({ FORCE_GROQ_FALLBACK: "1", VERCEL_ENV: "preview" }),
    true
  );
  assert.equal(
    shouldForceFallback({ FORCE_GROQ_FALLBACK: "1", VERCEL_ENV: "production" }),
    false
  );
  assert.equal(shouldForceFallback({ VERCEL_ENV: "preview" }), false);
  assert.equal(shouldForceFallback({ FORCE_GROQ_FALLBACK: "true", VERCEL_ENV: "preview" }), false);
  assert.equal(shouldForceFallback({}), false);
  assert.equal(shouldForceFallback(undefined), false);
});

test("FORCE_GROQ_FALLBACK skips the primary model", async () => {
  const calls = [];
  const logged = [];
  console.info = (...args) => {
    logged.push(args.map((part) => String(part)).join(" "));
  };
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.model);
    return feedbackResponse([]);
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "UNIQUE_STUDENT_SENTENCE",
    fetchImpl,
    env: { FORCE_GROQ_FALLBACK: "1", VERCEL_ENV: "preview" }
  });

  assert.deepEqual(calls, ["openai/gpt-oss-120b"]);
  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, true);
  assert.equal(result.model, "openai/gpt-oss-120b");
  assert.equal(logged.includes("Primary Groq model skipped by FORCE_GROQ_FALLBACK"), true);
  assert.equal(logged.join("\n").includes("UNIQUE_STUDENT_SENTENCE"), false);
});

test("FORCE_GROQ_FALLBACK is ignored in production", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(JSON.parse(init.body).model);
    return feedbackResponse([]);
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl,
    env: { FORCE_GROQ_FALLBACK: "1", VERCEL_ENV: "production" }
  });

  assert.deepEqual(calls, [GROQ_SETTINGS.model]);
  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, false);
  assert.equal(result.model, GROQ_SETTINGS.model);
});

test("a failed JSON-format retry uses the fallback model", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.model === GROQ_SETTINGS.model) {
      return jsonResponse(400, { error: { message: "Failed to generate JSON" } });
    }
    return feedbackResponse([]);
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].model, GROQ_SETTINGS.model);
  assert.deepEqual(calls[0].response_format, { type: "json_object" });
  assert.equal(calls[1].model, GROQ_SETTINGS.model);
  assert.equal(calls[1].response_format, undefined);
  assert.equal(calls[2].model, FALLBACK_GROQ_MODEL);
});

test("a successful JSON-format retry does not call the fallback", async () => {
  const models = [];
  let attempts = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    models.push(body.model);
    attempts += 1;
    if (attempts === 1) {
      return jsonResponse(400, { error: { message: "failed_generation" } });
    }
    return feedbackResponse([]);
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, false);
  assert.equal(result.model, GROQ_SETTINGS.model);
  assert.deepEqual(models, [GROQ_SETTINGS.model, GROQ_SETTINGS.model]);
});

test("unreadable primary JSON falls back and still parses fenced JSON", async () => {
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.model === GROQ_SETTINGS.model) {
      return jsonResponse(200, { choices: [{ message: { content: "not json" } }] });
    }
    return jsonResponse(200, {
      choices: [{ message: { content: "```json\n{\"mistakes\":[]}\n```" } }]
    });
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(result.ok, true);
  assert.equal(result.model, FALLBACK_GROQ_MODEL);
  assert.deepEqual(result.parsed.mistakes, []);
});

test("a Groq 429 does not call the fallback model", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(429, { error: { message: "slow down SECRET_LIMIT" } }, { "retry-after": "4" });
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.rateLimited, true);
  assert.equal(result.usedFallback, false);
  assert.equal(result.retryAfterSeconds, 4);
  assert.equal(JSON.stringify(result).includes("SECRET_LIMIT"), false);
});

test("a Groq 429 HTTP date is parsed and does not call the fallback", async () => {
  const now = Date.parse("2026-11-30T00:00:00.000Z");
  const originalNow = Date.now;
  Date.now = () => now;
  let calls = 0;
  try {
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse(
        429,
        { error: { message: "slow down" } },
        { "retry-after": "Tue, 30 Nov 2026 00:00:30 GMT" }
      );
    };
    const result = await fetchGroqFeedback({
      apiKey: "same-key",
      prompt: "student text",
      fetchImpl
    });
    assert.equal(calls, 1);
    assert.equal(result.rateLimited, true);
    assert.equal(result.retryAfterSeconds, 30);
  } finally {
    Date.now = originalNow;
  }
});

function spendLimitBody(message = "Organization spend limit reached SECRET_SPEND_BODY") {
  return {
    error: {
      message,
      type: "invalid_request_error",
      code: "blocked_api_access"
    }
  };
}

test("a Groq 400 blocked_api_access does not call the fallback", async () => {
  const logged = [];
  console.error = (...args) => {
    logged.push(args.map((part) => String(part)).join(" "));
  };
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(400, spendLimitBody());
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "UNIQUE_STUDENT_SENTENCE",
    fetchImpl
  });

  assert.equal(calls, 1);
  assert.deepEqual(result, {
    ok: false,
    spendLimited: true,
    publicError: ERRORS.SPEND_LIMIT_REACHED,
    usedFallback: false
  });
  assert.equal(JSON.stringify(result).includes("SECRET_SPEND_BODY"), false);
  assert.equal(JSON.stringify(result).includes("UNIQUE_STUDENT_SENTENCE"), false);
  assert.equal(JSON.stringify(result).includes("blocked_api_access"), false);
  assert.deepEqual(logged, [GROQ_SPEND_LIMIT_LOG]);
});

test("blocked_api_access is not retried as a JSON-format failure", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(400, spendLimitBody("Failed to generate JSON"));
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(calls, 1);
  assert.equal(result.spendLimited, true);
  assert.equal(result.usedFallback, false);
  assert.equal(result.publicError, ERRORS.SPEND_LIMIT_REACHED);
});

test("a Groq 400 with a different code still uses the fallback", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.model);
    if (body.model === GROQ_SETTINGS.model) {
      return jsonResponse(400, {
        error: {
          message: "unsupported parameter SECRET_OTHER_400",
          type: "invalid_request_error",
          code: "invalid_request_error"
        }
      });
    }
    return feedbackResponse([]);
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.deepEqual(calls, [GROQ_SETTINGS.model, FALLBACK_GROQ_MODEL]);
  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, true);
  assert.equal(JSON.stringify(result).includes("SECRET_OTHER_400"), false);
});

test("a Groq 400 that only mentions blocked_api_access in the message still falls back", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(400, {
      error: {
        message: "see blocked_api_access SECRET_MENTION",
        type: "invalid_request_error"
      }
    });
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(calls, 2);
  assert.deepEqual(result, {
    ok: false,
    publicError: ERRORS.SERVER_ERROR,
    usedFallback: true
  });
  assert.equal(JSON.stringify(result).includes("SECRET_MENTION"), false);
  assert.equal(JSON.stringify(result).includes("blocked_api_access"), false);
});

test("a Groq 429 still does not call the fallback when the body names blocked_api_access", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(
      429,
      {
        error: {
          message: "slow down SECRET_LIMIT",
          type: "rate_limit_error",
          code: "blocked_api_access"
        }
      },
      { "retry-after": "4" }
    );
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.rateLimited, true);
  assert.equal(result.usedFallback, false);
  assert.equal(result.retryAfterSeconds, 4);
  assert.equal(result.spendLimited, undefined);
  assert.equal(JSON.stringify(result).includes("SECRET_LIMIT"), false);
});

test("both models failing returns only the safe Japanese error", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(502, { error: { message: "upstream exploded SECRET_BOTH" } });
  };

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "student text",
    fetchImpl
  });

  assert.equal(calls, 2);
  assert.deepEqual(result, {
    ok: false,
    publicError: ERRORS.SERVER_ERROR,
    usedFallback: true
  });
  assert.equal(JSON.stringify(result).includes("SECRET_BOTH"), false);
});

test("a success returns usage token counts and the model Groq reported", async () => {
  const fetchImpl = async () =>
    jsonResponse(200, {
      model: "openai/gpt-oss-20b-20251112",
      choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }],
      usage: { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220 }
    });

  const result = await fetchGroqFeedback({
    apiKey: "same-key",
    prompt: "TEXT_NOT_A_METRIC",
    fetchImpl
  });

  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, false);
  assert.equal(result.model, "openai/gpt-oss-20b-20251112");
  assert.equal(result.promptTokens, 180);
  assert.equal(result.completionTokens, 40);
  assert.equal(Object.hasOwn(result, "totalTokens"), false);
  assert.equal(JSON.stringify({
    model: result.model,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens
  }).includes("TEXT_NOT_A_METRIC"), false);
});

test("missing usage is null and a response model that is not the one we called is not kept", async () => {
  const cases = ["not a model id", "NotAModel"];
  for (const model of cases) {
    const fetchImpl = async () =>
      jsonResponse(200, {
        model,
        choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }]
      });

    const result = await fetchGroqFeedback({
      apiKey: "same-key",
      prompt: "student text",
      fetchImpl
    });

    assert.equal(result.ok, true);
    assert.equal(result.model, GROQ_SETTINGS.model);
    assert.equal(result.promptTokens, null);
    assert.equal(result.completionTokens, null);
  }
});

test("groqBaseUrl defaults to Groq and honors GROQ_BASE_URL", () => {
  assert.equal(
    groqBaseUrl({}),
    "https://api.groq.com/openai/v1"
  );
  assert.equal(
    groqBaseUrl({ GROQ_BASE_URL: "http://127.0.0.1:9333" }),
    "http://127.0.0.1:9333"
  );
  assert.equal(
    groqBaseUrl({ GROQ_BASE_URL: "http://127.0.0.1:9333/" }),
    "http://127.0.0.1:9333"
  );
  assert.equal(
    groqBaseUrl({ GROQ_BASE_URL: "   " }),
    "https://api.groq.com/openai/v1"
  );
});
