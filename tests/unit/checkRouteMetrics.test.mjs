import { register } from "node:module";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS } from "../../src/config/errors.js";
import { GROQ_SETTINGS } from "../../src/config/prompts.js";
import { FALLBACK_GROQ_MODEL } from "../../src/app/api/check/groqFeedback.js";
import { CHECK_QUEUE_CONCURRENCY, enqueue } from "../../src/app/api/check/queue.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);
register(new URL("../save-check-mock-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { resetSavedChecks, savedChecks } = await import("../mocks/saveCheck.mjs");
const { POST } = await import("../../src/app/api/check/route.js");

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;

const METRIC_KEYS = [
  "durationMs",
  "model",
  "usedFallback",
  "promptTokens",
  "completionTokens",
  "duration_ms",
  "used_fallback",
  "prompt_tokens",
  "completion_tokens"
];

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function feedbackBody({ model, promptTokens, completionTokens }) {
  return {
    model,
    choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens
    }
  };
}

function checkRequest(body = { text: "I go to school yesterday." }) {
  return new Request("http://localhost/api/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function assertMetricsStayOutOfFeedback(saved, body) {
  for (const key of METRIC_KEYS) {
    assert.equal(Object.hasOwn(saved.feedback, key), false, key);
    assert.equal(Object.hasOwn(body, key), false, key);
    if (body.feedback && typeof body.feedback === "object") {
      assert.equal(Object.hasOwn(body.feedback, key), false, key);
    }
  }
  assert.equal(JSON.stringify(body).includes("prompt_tokens"), false);
  assert.equal(JSON.stringify(body).includes("completion_tokens"), false);
}

function assertDuration(saved) {
  assert.equal(Number.isInteger(saved.durationMs), true);
  assert.ok(saved.durationMs >= 0);
  assert.ok(saved.durationMs < 60_000);
}

describe("POST /api/check metrics passed to saveCheck", { concurrency: 1 }, () => {
  beforeEach(() => {
    resetSavedChecks();
    console.error = () => {};
    console.info = () => {};
    globalThis.fetch = async () =>
      jsonResponse(200, feedbackBody({
        model: "openai/gpt-oss-20b-20251112",
        promptTokens: 210,
        completionTokens: 36
      }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    resetSavedChecks();
  });

  test("a primary success records the answering model, usage, and duration", async () => {
    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(response.status, 200);
    assert.equal(body.submissionId, "saved-check-id");
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(savedChecks.length, 1);
    assert.equal(saved.status, "ok");
    assert.equal(saved.mode, "practice");
    assert.equal(typeof saved.feedback.overallScore, "number");
    assert.equal(saved.feedback.unscored, undefined);
    assert.equal(saved.model, "openai/gpt-oss-20b-20251112");
    assert.equal(saved.usedFallback, false);
    assert.equal(saved.promptTokens, 210);
    assert.equal(saved.completionTokens, 36);
    assert.equal(Object.hasOwn(saved, "totalTokens"), false);
    assertDuration(saved);
    assertMetricsStayOutOfFeedback(saved, body);
  });

  test("a fallback success records the fallback model and its usage", async () => {
    globalThis.fetch = async (_url, init) => {
      const requestBody = JSON.parse(init.body);
      if (requestBody.model === GROQ_SETTINGS.model) {
        return jsonResponse(503, {
          error: { message: "overloaded" },
          usage: { prompt_tokens: 1, completion_tokens: 1 }
        });
      }
      return jsonResponse(200, feedbackBody({
        model: FALLBACK_GROQ_MODEL,
        promptTokens: 188,
        completionTokens: 51
      }));
    };

    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(response.status, 200);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(savedChecks.length, 1);
    assert.equal(saved.status, "ok");
    assert.equal(saved.model, FALLBACK_GROQ_MODEL);
    assert.equal(saved.model, "openai/gpt-oss-120b");
    assert.notEqual(saved.model, GROQ_SETTINGS.model);
    assert.equal(saved.usedFallback, true);
    assert.equal(saved.promptTokens, 188);
    assert.equal(saved.completionTokens, 51);
    assertDuration(saved);
    assertMetricsStayOutOfFeedback(saved, body);
  });

  test("an error records duration and that the fallback was called", async () => {
    globalThis.fetch = async () =>
      jsonResponse(500, {
        error: { message: "upstream exploded SECRET_BOTH" },
        usage: { prompt_tokens: 9, completion_tokens: 4 }
      });

    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(response.status, 500);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
    assert.equal(savedChecks.length, 1);
    assert.equal(saved.status, "error");
    assert.equal(saved.model, null);
    assert.equal(saved.usedFallback, true);
    assert.equal(saved.promptTokens, null);
    assert.equal(saved.completionTokens, null);
    assert.equal(saved.feedback.status, "error");
    assertDuration(saved);
    assertMetricsStayOutOfFeedback(saved, body);
    assert.equal(JSON.stringify(body).includes("SECRET_BOTH"), false);
  });

  test("a Groq 429 records the check without calling the fallback", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return jsonResponse(
        429,
        { error: { message: "slow down" }, usage: { prompt_tokens: 3, completion_tokens: 1 } },
        { "retry-after": "6" }
      );
    };

    const response = await POST(checkRequest());
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(calls, 1);
    assert.equal(response.status, 429);
    assert.equal(body.retryAfterSeconds, 6);
    assert.equal(savedChecks.length, 1);
    assert.equal(saved.status, "error");
    assert.equal(saved.model, null);
    assert.equal(saved.usedFallback, false);
    assert.equal(saved.promptTokens, null);
    assert.equal(saved.completionTokens, null);
    assertDuration(saved);
    assertMetricsStayOutOfFeedback(saved, body);
  });

  test("a 1-14 word test answer is checked, saved as ok, and left unscored", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return jsonResponse(200, feedbackBody({
        model: "openai/gpt-oss-20b-20251112",
        promptTokens: 40,
        completionTokens: 8
      }));
    };

    const response = await POST(checkRequest({
      text: "Short.",
      mode: "test",
      topicText: "School trip"
    }));
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(calls, 1);
    assert.equal(response.status, 200);
    assert.equal(body.feedback.status, "ok");
    assert.equal(body.feedback.unscored, true);
    assert.equal(body.feedback.overallScore, null);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(saved.status, "ok");
    assert.equal(saved.mode, "test");
    assert.equal(saved.feedback.unscored, true);
    assert.equal(saved.feedback.overallScore, null);
    assert.equal(saved.model, "openai/gpt-oss-20b-20251112");
    assert.equal(saved.usedFallback, false);
    assert.equal(saved.promptTokens, 40);
    assert.equal(saved.completionTokens, 8);
    assertDuration(saved);
    assertMetricsStayOutOfFeedback(saved, body);
  });

  test("a test answer of 15 or more words keeps a numeric score", async () => {
    const words = ["I", ...Array.from({ length: 14 }, () => "word")].join(" ");
    const response = await POST(checkRequest({
      text: `${words}.`,
      mode: "test",
      topicText: "School trip"
    }));
    const body = await response.json();
    const saved = savedChecks.at(-1);

    assert.equal(response.status, 200);
    assert.equal(saved.status, "ok");
    assert.equal(saved.feedback.unscored, undefined);
    assert.equal(typeof body.feedback.overallScore, "number");
    assert.equal(body.feedback.overallScore, saved.feedback.overallScore);
  });

  test("a test answer with no effective words is not saved and does not call Groq", async () => {
    globalThis.fetch = async () => {
      throw new Error("Groq should not be called");
    };

    const response = await POST(checkRequest({
      text: "...",
      mode: "test",
      topicText: "School trip"
    }));
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.deepEqual(body, { error: ERRORS.NO_TEXT });
    assert.equal(savedChecks.length, 0);
  });

  test("duration_ms includes time spent waiting in the check queue", async () => {
    const blockers = [];
    try {
      for (let index = 0; index < CHECK_QUEUE_CONCURRENCY; index += 1) {
        let release;
        const gate = new Promise((resolve) => {
          release = resolve;
        });
        const pending = enqueue(new Request("http://localhost/queue-block"), () => gate);
        blockers.push({ release, pending });
      }

      const pendingResponse = POST(checkRequest());
      await new Promise((resolve) => setTimeout(resolve, 120));
      for (const blocker of blockers) blocker.release();

      const response = await pendingResponse;
      const saved = savedChecks.at(-1);

      assert.equal(response.status, 200);
      assert.equal(saved.model, "openai/gpt-oss-20b-20251112");
      assert.equal(Number.isInteger(saved.durationMs), true);
      assert.ok(saved.durationMs >= 100, `duration was ${saved.durationMs}`);
      await Promise.all(blockers.map((blocker) => blocker.pending));
    } finally {
      for (const blocker of blockers) blocker.release?.();
    }
  });
});
