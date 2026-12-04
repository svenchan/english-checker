import { register } from "node:module";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS, HTTP_STATUS } from "../../src/config/errors.js";
import { MAX_CHAR_COUNT } from "../../src/features/writing-checker/constants.js";
import {
  interpretCheckFailure,
  studentFacingMessage
} from "../../src/features/writing-checker/lib/checkCooldown.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { POST } = await import("../../src/app/api/check/route.js");
const {
  resetDailyCheckCap,
  setDailyCheckClock,
  setDailyCheckSql
} = await import("../../src/lib/dailyCheckCap.js");

const MISSING_TABLE_LOG = "daily_check_counts is missing; allowing the check";
const RESERVATION_FAILED_LOG = "daily check cap reservation failed; refusing the check";
const STUDENT = "I wrote UNIQUE_STUDENT_SENTENCE yesterday.";
const JST_AFTERNOON = "2026-11-30T03:00:00.000Z";
const BEFORE_JST_MIDNIGHT = "2026-11-30T14:59:00.000Z";
const AFTER_JST_MIDNIGHT = "2026-11-30T15:00:00.000Z";

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalCap = process.env.DAILY_CHECK_CAP;

let db;
let logged;
let fetchCalls;
let now;

function createDailyCounts() {
  const rows = new Map();
  const calls = [];
  let failure = null;

  const sql = async (strings, ...values) => {
    calls.push({ text: strings.join(" "), values: [...values] });
    if (failure) throw failure;
    const day = String(values[0]);
    const cap = values[1];
    if (!rows.has(day)) {
      rows.set(day, 1);
      return [{ count: 1 }];
    }
    const current = rows.get(day);
    if (current < cap) {
      const next = current + 1;
      rows.set(day, next);
      return [{ count: next }];
    }
    return [];
  };

  return {
    sql,
    calls,
    rows,
    fail(error) {
      failure = error;
    }
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function checkRequest(body = { text: STUDENT }) {
  return new Request("http://localhost/api/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function assertLogsHideStudentText() {
  const joined = logged.join("\n");
  assert.equal(joined.includes("UNIQUE_STUDENT_SENTENCE"), false);
  assert.equal(joined.includes("postgres://"), false);
}

function normalizedSql(call) {
  return call.text.replace(/\s+/g, " ").trim().toLowerCase();
}

describe("POST /api/check daily cap", { concurrency: 1 }, () => {
  beforeEach(() => {
    db = createDailyCounts();
    logged = [];
    fetchCalls = 0;
    now = new Date(JST_AFTERNOON);
    setDailyCheckSql(db.sql);
    setDailyCheckClock(() => now);
    process.env.DAILY_CHECK_CAP = "2";
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
    console.info = () => {};
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(200, {
        choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }]
      });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    resetDailyCheckCap();
    if (originalCap === undefined) delete process.env.DAILY_CHECK_CAP;
    else process.env.DAILY_CHECK_CAP = originalCap;
  });

  test("checks up to the cap succeed, and the next is only the Japanese message", async () => {
    const first = await POST(checkRequest());
    const second = await POST(checkRequest());
    const third = await POST(checkRequest());
    const firstBody = await first.json();
    const secondBody = await second.json();
    const thirdBody = await third.json();

    assert.equal(first.status, HTTP_STATUS.OK);
    assert.equal(second.status, HTTP_STATUS.OK);
    assert.ok(Array.isArray(firstBody.feedback.mistakes));
    assert.ok(Array.isArray(secondBody.feedback.mistakes));
    assert.equal(fetchCalls, 2);
    assert.equal(db.calls.length, 3);
    assert.equal(db.rows.get("2026-11-30"), 2);
    assert.deepEqual(db.calls[0].values, ["2026-11-30", 2]);

    const text = normalizedSql(db.calls[0]);
    assert.match(text, /insert into daily_check_counts \(day, count\)/);
    assert.match(text, /on conflict \(day\) do update/);
    assert.match(text, /where daily_check_counts\.count </);
    assert.match(text, /returning count/);
    assert.equal(text.includes("select"), false);

    assert.equal(third.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.equal(third.headers.get("Retry-After"), null);
    assert.deepEqual(thirdBody, { error: ERRORS.DAILY_CAP_REACHED });
    assert.equal(Object.keys(thirdBody).length, 1);
    assert.equal(Object.hasOwn(thirdBody, "details"), false);
    assert.equal(JSON.stringify(thirdBody).includes("UNIQUE_STUDENT_SENTENCE"), false);
    assert.equal(fetchCalls, 2);

    const shown = interpretCheckFailure({ status: third.status, payload: thirdBody });
    assert.equal(shown.message, ERRORS.DAILY_CAP_REACHED);
    assert.equal(shown.rateLimited, false);
    assert.equal(shown.cooldownUntil, null);
    assert.equal(
      studentFacingMessage(503, { error: "postgres://secret", details: "UNIQUE_STUDENT_SENTENCE" }),
      ERRORS.SERVER_ERROR
    );
    assert.equal(Object.values(ERRORS).includes(ERRORS.DAILY_CAP_REACHED), true);
    assertLogsHideStudentText();
  });

  test("a short test answer takes a slot, and validation failures do not", async () => {
    process.env.DAILY_CHECK_CAP = "1";
    const longEnough = "i like cats and dogs and birds and fish and rabbits and hamsters very much today.";

    const emptyTest = await POST(checkRequest({
      text: "...",
      mode: "test",
      topicText: "animals"
    }));
    const noText = await POST(checkRequest({ text: "  " }));
    const tooLong = await POST(checkRequest({ text: "a".repeat(MAX_CHAR_COUNT + 1) }));
    const noTopic = await POST(checkRequest({ text: longEnough, mode: "test" }));

    assert.equal(emptyTest.status, HTTP_STATUS.BAD_REQUEST);
    assert.equal((await emptyTest.json()).error, ERRORS.NO_TEXT);
    assert.equal((await noText.json()).error, ERRORS.NO_TEXT);
    assert.equal(noText.status, HTTP_STATUS.BAD_REQUEST);
    assert.equal((await tooLong.json()).error, ERRORS.TEXT_TOO_LONG);
    assert.equal((await noTopic.json()).error, ERRORS.NO_TOPIC);
    assert.equal(fetchCalls, 0);
    assert.equal(db.calls.length, 0);

    const short = await POST(checkRequest({
      text: "I like cats.",
      mode: "test",
      topicText: "animals"
    }));
    const shortBody = await short.json();
    const blocked = await POST(checkRequest());

    assert.equal(short.status, HTTP_STATUS.OK);
    assert.equal(shortBody.feedback.status, "ok");
    assert.equal(shortBody.feedback.unscored, true);
    assert.equal(shortBody.feedback.overallScore, null);
    assert.ok(Array.isArray(shortBody.feedback.mistakes));
    assert.equal(blocked.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(await blocked.json(), { error: ERRORS.DAILY_CAP_REACHED });
    assert.equal(fetchCalls, 1);
    assert.equal(db.calls.length, 2);
    assert.equal(db.rows.get("2026-11-30"), 1);
  });

  test("checks are allowed again after the clock passes JST midnight", async () => {
    process.env.DAILY_CHECK_CAP = "1";
    now = new Date(BEFORE_JST_MIDNIGHT);

    const before = await POST(checkRequest());
    const blocked = await POST(checkRequest());
    assert.equal(before.status, HTTP_STATUS.OK);
    assert.equal(blocked.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(db.calls[0].values, ["2026-11-30", 1]);

    now = new Date(AFTER_JST_MIDNIGHT);
    const after = await POST(checkRequest());
    const afterBody = await after.json();

    assert.equal(after.status, HTTP_STATUS.OK);
    assert.ok(Array.isArray(afterBody.feedback.mistakes));
    assert.deepEqual(db.calls.at(-1).values, ["2026-12-01", 1]);
    assert.equal(db.rows.get("2026-11-30"), 1);
    assert.equal(db.rows.get("2026-12-01"), 1);
    assert.equal(fetchCalls, 2);
  });

  test("a missing daily_check_counts table still runs the check", async () => {
    const error = new Error(
      'relation "daily_check_counts" does not exist postgres://user:pass@db/prod UNIQUE_STUDENT_SENTENCE'
    );
    error.code = "42P01";
    db.fail(error);

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(fetchCalls, 1);
    assert.equal(db.calls.length, 1);
    assert.deepEqual(logged, [MISSING_TABLE_LOG]);
    assertLogsHideStudentText();
  });

  test("any other reservation error refuses the check with the cap message", async () => {
    const error = new Error("connection refused postgres://user:pass@db/prod UNIQUE_STUDENT_SENTENCE");
    error.code = "08006";
    db.fail(error);

    const response = await POST(checkRequest());
    const body = await response.json();

    assert.equal(response.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(body, { error: ERRORS.DAILY_CAP_REACHED });
    assert.equal(Object.hasOwn(body, "details"), false);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(logged, [RESERVATION_FAILED_LOG]);
    assertLogsHideStudentText();
    assert.equal(studentFacingMessage(response.status, body), ERRORS.DAILY_CAP_REACHED);
  });

  test("a failed Groq call still consumes the slot", async () => {
    process.env.DAILY_CHECK_CAP = "1";
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(500, { error: { message: "upstream SECRET_GROQ" } });
    };

    const failed = await POST(checkRequest());
    const failedBody = await failed.json();
    assert.equal(failed.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(failedBody, { error: ERRORS.SERVER_ERROR });
    assert.equal(JSON.stringify(failedBody).includes("SECRET_GROQ"), false);
    assert.equal(db.rows.get("2026-11-30"), 1);
    assert.equal(fetchCalls, 2);

    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(200, {
        choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }]
      });
    };
    const blocked = await POST(checkRequest());
    assert.equal(blocked.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(await blocked.json(), { error: ERRORS.DAILY_CAP_REACHED });
    assert.equal(fetchCalls, 2);
    assert.equal(db.rows.get("2026-11-30"), 1);
    assertLogsHideStudentText();
  });

  test("an invalid cap falls back to 2000 in the reservation", async () => {
    process.env.DAILY_CHECK_CAP = "nope";
    const response = await POST(checkRequest());
    assert.equal(response.status, HTTP_STATUS.OK);
    assert.equal(db.calls[0].values[1], 2000);

    delete process.env.DAILY_CHECK_CAP;
    const again = await POST(checkRequest());
    assert.equal(again.status, HTTP_STATUS.OK);
    assert.equal(db.calls[1].values[1], 2000);
  });
});
