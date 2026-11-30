import test from "node:test";
import assert from "node:assert/strict";
import { ERRORS } from "../../src/config/errors.js";
import { COOLDOWN_SECONDS } from "../../src/features/writing-checker/constants.js";
import {
  clearCheckCooldown,
  interpretCheckFailure,
  interpretCheckSuccess,
  parseCooldownSnapshot,
  persistCheckCooldown,
  readCheckCooldown,
  studentFacingMessage
} from "../../src/features/writing-checker/lib/checkCooldown.js";
import { parseRetryAfterSeconds } from "../../src/lib/retryAfter.js";

function memoryStorage() {
  const items = new Map();
  return {
    getItem(key) {
      return items.has(key) ? items.get(key) : null;
    },
    setItem(key, value) {
      items.set(key, String(value));
    },
    removeItem(key) {
      items.delete(key);
    }
  };
}

test("parseRetryAfterSeconds prefers a positive number and otherwise falls back", () => {
  const now = Date.parse("2026-11-30T00:00:00.000Z");
  assert.equal(parseRetryAfterSeconds(17.2, now, 60), 18);
  assert.equal(parseRetryAfterSeconds("9", now, 60), 9);
  assert.equal(parseRetryAfterSeconds("0", now, 60), 60);
  assert.equal(parseRetryAfterSeconds("", now, null), null);
  assert.equal(
    parseRetryAfterSeconds("Tue, 30 Nov 2026 00:00:30 GMT", now, 60),
    30
  );
});

test("429 cooldown uses the server's retryAfterSeconds", () => {
  const now = 1_000_000;
  const failure = interpretCheckFailure(
    {
      status: 429,
      message: "unused raw message",
      payload: {
        error: ERRORS.RATE_LIMIT_EXCEEDED,
        retryAfterSeconds: 17,
        details: "SECRET_INTERNAL_DETAIL"
      }
    },
    now
  );

  assert.equal(failure.rateLimited, true);
  assert.equal(failure.retryAfterSeconds, 17);
  assert.equal(failure.cooldownUntil, now + 17_000);
  assert.equal(failure.remainingSeconds, 17);
  assert.equal(failure.message, ERRORS.RATE_LIMIT_EXCEEDED);
  assert.equal(JSON.stringify(failure).includes("SECRET_INTERNAL_DETAIL"), false);
  assert.notEqual(failure.retryAfterSeconds, COOLDOWN_SECONDS);
});

test("429 without a server hint still shows a countdown", () => {
  const failure = interpretCheckFailure({ status: 429, payload: {} }, 0);
  assert.equal(failure.retryAfterSeconds, COOLDOWN_SECONDS);
  assert.equal(failure.message, ERRORS.RATE_LIMIT_EXCEEDED);
});

test("a refresh or mode-switch remount keeps the server cooldown", () => {
  const storage = memoryStorage();
  const started = 5_000_000;
  const failure = interpretCheckFailure(
    {
      status: 429,
      payload: { error: ERRORS.RATE_LIMIT_EXCEEDED, retryAfterSeconds: 40 }
    },
    started
  );
  persistCheckCooldown(storage, {
    until: failure.cooldownUntil,
    message: failure.message
  });

  const restored = readCheckCooldown(storage, started + 12_500);
  assert.equal(restored.remainingSeconds, 28);
  assert.equal(restored.message, ERRORS.RATE_LIMIT_EXCEEDED);
  assert.equal(restored.until, failure.cooldownUntil);
});

test("an expired cooldown is cleared for the next reader", () => {
  const storage = memoryStorage();
  persistCheckCooldown(storage, { until: 1_000, message: ERRORS.RATE_LIMIT_EXCEEDED });
  assert.equal(readCheckCooldown(storage, 5_000), null);
  assert.equal(readCheckCooldown(storage, 5_000), null);
});

test("a non-429 failure stays on the page and does not start a cooldown", () => {
  const failure = interpretCheckFailure(
    {
      status: 500,
      message: "postgres://secret",
      payload: { error: ERRORS.SERVER_ERROR, details: "postgres://secret" }
    },
    50_000
  );

  assert.equal(failure.rateLimited, false);
  assert.equal(failure.cooldownUntil, null);
  assert.equal(failure.remainingSeconds, 0);
  assert.equal(failure.message, ERRORS.SERVER_ERROR);
  assert.equal(failure.message.includes("postgres"), false);
});

test("unknown error text is replaced with the retry message", () => {
  assert.equal(
    studentFacingMessage(500, { error: "TypeError: Cannot read properties of undefined" }),
    ERRORS.SERVER_ERROR
  );
  assert.equal(studentFacingMessage(400, { error: ERRORS.NO_TEXT }), ERRORS.NO_TEXT);
});

test("a spend-limit response shows the Japanese message and does not start a cooldown", () => {
  const failure = interpretCheckFailure(
    {
      status: 503,
      message: "blocked_api_access SECRET_SPEND",
      payload: {
        error: ERRORS.SPEND_LIMIT_REACHED,
        details: "SECRET_SPEND",
        code: "blocked_api_access"
      }
    },
    50_000
  );

  assert.equal(failure.rateLimited, false);
  assert.equal(failure.cooldownUntil, null);
  assert.equal(failure.remainingSeconds, 0);
  assert.equal(failure.message, ERRORS.SPEND_LIMIT_REACHED);
  assert.equal(JSON.stringify(failure).includes("SECRET_SPEND"), false);
  assert.equal(JSON.stringify(failure).includes("blocked_api_access"), false);
  assert.equal(
    studentFacingMessage(503, { error: "blocked_api_access SECRET_SPEND" }),
    ERRORS.SERVER_ERROR
  );
});

test("parseCooldownSnapshot keeps a stored deadline and drops an expired one", () => {
  const now = 20_000;
  const active = parseCooldownSnapshot(
    `3\n${JSON.stringify({ until: now + 15_000, message: ERRORS.RATE_LIMIT_EXCEEDED })}`,
    now
  );
  assert.equal(active.remainingSeconds, 15);
  assert.equal(active.message, ERRORS.RATE_LIMIT_EXCEEDED);
  assert.equal(parseCooldownSnapshot("", now), null);
  assert.equal(
    parseCooldownSnapshot(`1\n${JSON.stringify({ until: now - 1, message: "x" })}`, now),
    null
  );
});

test("a successful check starts the cooldown only from retryAfterSeconds", () => {
  const now = 10_000;
  const limited = interpretCheckSuccess({ submissionId: 1, retryAfterSeconds: 48 }, now);
  assert.equal(limited.cooldownUntil, now + 48_000);
  assert.equal(limited.remainingSeconds, 48);

  const open = interpretCheckSuccess({ submissionId: 1, feedback: {} }, now);
  assert.equal(open.cooldownUntil, null);

  const storage = memoryStorage();
  persistCheckCooldown(storage, { until: limited.cooldownUntil, message: "" });
  clearCheckCooldown(storage);
  assert.equal(readCheckCooldown(storage, now), null);
});
