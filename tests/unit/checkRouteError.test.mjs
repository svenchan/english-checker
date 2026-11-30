import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS } from "../../src/config/errors.js";
import { CHECK_RATE_LIMIT_SECONDS } from "../../src/lib/checkRateLimit.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { POST } = await import("../../src/app/api/check/route.js");

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const logged = [];

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function checkRequest() {
  return new Request("http://localhost/api/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "I go to school yesterday." })
  });
}

describe("POST /api/check error shape", { concurrency: 1 }, () => {
  afterEach(async () => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    logged.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 350));
  });

  function silenceConsole() {
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
  }

  test("a failed check does not return internal error text", async () => {
    silenceConsole();
    globalThis.fetch = async () => {
      throw new Error("SECRET_INTERNAL_DETAIL postgres://user:pass@db/prod");
    };

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
    assert.equal(Object.hasOwn(body, "details"), false);
    assert.equal(JSON.stringify(body).includes("SECRET_INTERNAL_DETAIL"), false);
    assert.equal(logged.some((line) => line.includes("SECRET_INTERNAL_DETAIL")), true);
  });

  test("a Groq 500 body is logged and not sent to the browser", async () => {
    silenceConsole();
    globalThis.fetch = async () =>
      jsonResponse(500, { error: { message: "upstream exploded SECRET_GROQ_BODY" } });

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
    assert.equal(JSON.stringify(body).includes("SECRET_GROQ_BODY"), false);
    assert.equal(logged.some((line) => line.includes("SECRET_GROQ_BODY")), true);
  });

  test("HTTP 429 returns retryAfterSeconds and no upstream text", async () => {
    silenceConsole();
    globalThis.fetch = async () =>
      jsonResponse(
        429,
        { error: { message: "rate limit SECRET_LIMIT_BODY" } },
        { "retry-after": "9" }
      );

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, 429);
    assert.deepEqual(body, {
      error: ERRORS.RATE_LIMIT_EXCEEDED,
      retryAfterSeconds: 9
    });
    assert.equal(response.headers.get("Retry-After"), "9");
    assert.equal(JSON.stringify(body).includes("SECRET_LIMIT_BODY"), false);
  });

  test("HTTP 429 without Retry-After still tells the page how long to wait", async () => {
    silenceConsole();
    globalThis.fetch = async () =>
      jsonResponse(429, { error: { message: "slow down" } });

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, 429);
    assert.equal(body.retryAfterSeconds, CHECK_RATE_LIMIT_SECONDS);
    assert.equal(body.error, ERRORS.RATE_LIMIT_EXCEEDED);
    assert.equal(Object.hasOwn(body, "details"), false);
  });
});
