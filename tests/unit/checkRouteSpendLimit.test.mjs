import { register } from "node:module";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS, HTTP_STATUS } from "../../src/config/errors.js";
import { GROQ_SETTINGS } from "../../src/config/prompts.js";
import {
  FALLBACK_GROQ_MODEL,
  GROQ_SPEND_LIMIT_LOG
} from "../../src/app/api/check/groqFeedback.js";
import { CHECK_RATE_LIMIT_SECONDS } from "../../src/lib/checkRateLimit.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);
register(new URL("../save-check-mock-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { resetSavedChecks, savedChecks } = await import("../mocks/saveCheck.mjs");
const { POST } = await import("../../src/app/api/check/route.js");

const STUDENT = "I wrote UNIQUE_STUDENT_SENTENCE yesterday.";
const SPEND_SECRET = "SECRET_SPEND_BODY";

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalDatabaseUrl = process.env.DATABASE_URL;

let logged;
let calls;

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function checkRequest(body = { text: STUDENT }) {
  return new Request("http://localhost/api/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function spendLimitBody(message = `Organization spend limit reached ${SPEND_SECRET}`) {
  return {
    error: {
      message,
      type: "invalid_request_error",
      code: "blocked_api_access"
    },
    usage: { prompt_tokens: 12, completion_tokens: 3 }
  };
}

function assertNoInternals(body) {
  const encoded = JSON.stringify(body);
  assert.equal(encoded.includes(SPEND_SECRET), false);
  assert.equal(encoded.includes(STUDENT), false);
  assert.equal(encoded.includes("UNIQUE_STUDENT_SENTENCE"), false);
  assert.equal(encoded.includes("blocked_api_access"), false);
  assert.equal(encoded.includes("prompt_tokens"), false);
  assert.equal(Object.hasOwn(body, "details"), false);
  assert.equal(Object.hasOwn(body, "code"), false);
  assert.equal(Object.hasOwn(body, "message"), false);
  assert.deepEqual(Object.keys(body), ["error"]);
  assert.equal([...Object.values(ERRORS)].includes(body.error), true);
}

describe("POST /api/check Groq spend limit", { concurrency: 1 }, () => {
  beforeEach(() => {
    resetSavedChecks();
    logged = [];
    calls = [];
    delete process.env.DATABASE_URL;
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
    console.info = () => {};
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    resetSavedChecks();
  });

  test("a Groq 400 blocked_api_access returns only the Japanese message", async () => {
    globalThis.fetch = async (_url, init) => {
      calls.push(JSON.parse(init.body).model);
      return jsonResponse(400, spendLimitBody());
    };

    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(response.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Retry-After"), null);
    assert.deepEqual(body, { error: ERRORS.SPEND_LIMIT_REACHED });
    assert.equal(body.error, "現在チェックをご利用いただけません。先生にお知らせください。");
    assert.notEqual(body.error, ERRORS.SERVER_ERROR);
    assert.notEqual(body.error, ERRORS.DAILY_CAP_REACHED);
    assertNoInternals(body);
    assert.deepEqual(calls, [GROQ_SETTINGS.model]);
    assert.equal(savedChecks.length, 1);
    assert.equal(saved.status, "error");
    assert.equal(saved.model, null);
    assert.equal(saved.usedFallback, false);
    assert.equal(saved.promptTokens, null);
    assert.equal(saved.completionTokens, null);
    assert.equal(saved.studentText, STUDENT);
    assert.deepEqual(logged, [GROQ_SPEND_LIMIT_LOG]);
    assert.equal(logged.join("\n").includes(STUDENT), false);
    assert.equal(logged.join("\n").includes(SPEND_SECRET), false);
  });

  test("a different Groq 400 still calls the fallback model", async () => {
    globalThis.fetch = async (_url, init) => {
      const requestBody = JSON.parse(init.body);
      calls.push(requestBody.model);
      if (requestBody.model === GROQ_SETTINGS.model) {
        return jsonResponse(400, {
          error: {
            message: `bad request ${SPEND_SECRET}`,
            type: "invalid_request_error",
            code: "invalid_request_error"
          }
        });
      }
      return jsonResponse(200, {
        choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }]
      });
    };

    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.deepEqual(calls, [GROQ_SETTINGS.model, FALLBACK_GROQ_MODEL]);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(JSON.stringify(body).includes(SPEND_SECRET), false);
    assert.equal(saved.status, "ok");
    assert.equal(saved.usedFallback, true);
    assert.equal(saved.model, FALLBACK_GROQ_MODEL);
    assert.equal(logged.some((line) => line === GROQ_SPEND_LIMIT_LOG), false);
  });

  test("a Groq 429 still returns the rate-limit message and does not fall back", async () => {
    globalThis.fetch = async () => {
      calls.push("called");
      return jsonResponse(
        429,
        { error: { message: `slow down ${SPEND_SECRET}`, code: "rate_limit_exceeded" } },
        { "retry-after": "8" }
      );
    };

    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(calls.length, 1);
    assert.equal(response.status, HTTP_STATUS.RATE_LIMIT);
    assert.equal(response.headers.get("Retry-After"), "8");
    assert.deepEqual(body, {
      error: ERRORS.RATE_LIMIT_EXCEEDED,
      retryAfterSeconds: 8
    });
    assert.equal(body.retryAfterSeconds, 8);
    assert.notEqual(body.retryAfterSeconds, CHECK_RATE_LIMIT_SECONDS);
    assert.equal(JSON.stringify(body).includes(SPEND_SECRET), false);
    assert.equal(saved.status, "error");
    assert.equal(saved.model, null);
    assert.equal(saved.usedFallback, false);
    assert.equal(logged.some((line) => line === GROQ_SPEND_LIMIT_LOG), false);
  });
});
