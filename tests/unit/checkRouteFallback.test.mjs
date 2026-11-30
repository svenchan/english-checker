import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS } from "../../src/config/errors.js";
import { GROQ_SETTINGS } from "../../src/config/prompts.js";
import { FALLBACK_GROQ_MODEL } from "../../src/app/api/check/groqFeedback.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { POST, maxDuration } = await import("../../src/app/api/check/route.js");

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function checkRequest() {
  return new Request("http://localhost/api/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "I go to school yesterday." })
  });
}

describe("POST /api/check Groq fallback", { concurrency: 1 }, () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
  });

  test("the route stays up long enough for a queued check and a fallback", () => {
    assert.equal(maxDuration, 300);
  });

  test("primary failure then fallback success returns feedback", async () => {
    console.error = () => {};
    console.info = () => {};
    const models = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      models.push(body.model);
      if (body.model === GROQ_SETTINGS.model) {
        return jsonResponse(503, { error: { message: "overloaded SECRET_PRIMARY" } });
      }
      return jsonResponse(200, {
        choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }]
      });
    };

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(models, [GROQ_SETTINGS.model, FALLBACK_GROQ_MODEL]);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(JSON.stringify(body).includes("SECRET_PRIMARY"), false);
    assert.equal(Object.hasOwn(body, "details"), false);
  });

  test("both models failing shows the safe Japanese error", async () => {
    console.error = () => {};
    console.info = () => {};
    globalThis.fetch = async () =>
      jsonResponse(500, { error: { message: "provider blew up SECRET_BOTH" } });

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
    assert.equal(Object.hasOwn(body, "details"), false);
    assert.equal(JSON.stringify(body).includes("SECRET_BOTH"), false);
  });
});
