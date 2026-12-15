import { register } from "node:module";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS, HTTP_STATUS } from "../../src/config/errors.js";
import { MAX_CHAR_COUNT } from "../../src/features/writing-checker/constants.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { POST } = await import("../../src/app/api/check/route.js");
const { GET } = await import("../../src/app/api/guest-limit/route.js");
const { POST: postContentEval } = await import("../../src/app/api/content-eval/route.js");
const {
  resetDailyCheckCap,
  setDailyCheckClock,
  setDailyCheckSql
} = await import("../../src/lib/dailyCheckCap.js");
const {
  resetGuestDailyCheckCap,
  setGuestDailyCheckClock,
  setGuestDailyCheckSql
} = await import("../../src/lib/guestDailyCheckCap.js");
const { resetCheckRateLimitForTests, setCheckRateLimitConsumeForTests } = await import("../../src/lib/checkRateLimit.js");
const { resetContentEvalSessionLimit } = await import("../../src/lib/contentEvalSessionLimit.js");
const { createGuestDailyDb } = await import("./guestDailyDb.mjs");

const STUDENT = "SAMPLE_SENTENCE_FOR_LIMIT stays in the request only.";
const NOW = "2026-12-04T06:00:00.000Z";
const MISSING_TABLE_LOG = "guest_daily_check_counts is missing; allowing the check";

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalGuestCap = process.env.GUEST_DAILY_CHECK_CAP;
const originalDailyCap = process.env.DAILY_CHECK_CAP;
const originalDatabaseUrl = process.env.DATABASE_URL;

let guestDb;
let dailyDb;
let logged;
let fetchCalls;

function createDailyCounts() {
  const rows = new Map();
  const calls = [];
  const sql = async (strings, ...values) => {
    calls.push({ text: strings.join(" "), values: [...values] });
    const day = String(values[0]);
    const cap = values[1];
    const current = rows.get(day) || 0;
    if (current < cap) {
      const next = current + 1;
      rows.set(day, next);
      return [{ count: next }];
    }
    return [];
  };
  return { sql, calls, rows };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function checkRequest(body = {}, sessionId = "guest-a", timeZone = "Asia/Tokyo") {
  const request = new Request("http://localhost/api/check", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-guest-timezone": timeZone
    },
    body: JSON.stringify({ text: STUDENT, timeZone, ...body })
  });
  request.cookies = {
    get(name) {
      if (name === "wc_session_id" && sessionId) return { value: sessionId };
      return undefined;
    }
  };
  return request;
}

function guestLimitRequest(sessionId, timeZone = "Asia/Tokyo") {
  const request = new Request(
    `http://localhost/api/guest-limit?timeZone=${encodeURIComponent(timeZone)}`,
    { headers: { "x-guest-timezone": timeZone } }
  );
  request.cookies = {
    get(name) {
      if (name === "wc_session_id" && sessionId) return { value: sessionId };
      return undefined;
    }
  };
  return request;
}

function writing({ words, sentences }) {
  const counts = Array.from({ length: sentences }, () => 0);
  for (let index = 0; index < words; index += 1) counts[index % sentences] += 1;
  return counts
    .map((count) => {
      const tokens = [];
      for (let word = 0; word < count; word += 1) tokens.push(word === 0 ? "I" : "sampleword");
      return `${tokens.join(" ")}.`;
    })
    .join(" ");
}

describe("POST /api/check guest daily limit", { concurrency: 1 }, () => {
  beforeEach(() => {
    guestDb = createGuestDailyDb();
    dailyDb = createDailyCounts();
    logged = [];
    fetchCalls = 0;
    delete process.env.DATABASE_URL;
    process.env.GUEST_DAILY_CHECK_CAP = "20";
    process.env.DAILY_CHECK_CAP = "100";
    setGuestDailyCheckSql(guestDb.sql);
    setGuestDailyCheckClock(() => new Date(NOW));
    setDailyCheckSql(dailyDb.sql);
    setDailyCheckClock(() => new Date(NOW));
    resetCheckRateLimitForTests();
    resetContentEvalSessionLimit();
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
    resetGuestDailyCheckCap();
    resetDailyCheckCap();
    resetCheckRateLimitForTests();
    resetContentEvalSessionLimit();
    if (originalGuestCap === undefined) delete process.env.GUEST_DAILY_CHECK_CAP;
    else process.env.GUEST_DAILY_CHECK_CAP = originalGuestCap;
    if (originalDailyCap === undefined) delete process.env.DAILY_CHECK_CAP;
    else process.env.DAILY_CHECK_CAP = originalDailyCap;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  test("the 17th check reports 3 remaining, and the 21st is 503 without a global slot", async () => {
    let seventeenth = null;
    let twentieth = null;
    for (let index = 1; index <= 20; index += 1) {
      const response = await POST(checkRequest());
      const body = await response.json();
      assert.equal(response.status, HTTP_STATUS.OK, `check ${index}`);
      assert.equal(body.guestLimit.limit, 20);
      assert.equal(body.guestLimit.used, index);
      assert.equal(body.guestLimit.remaining, 20 - index);
      assert.equal(body.guestLimit.resetAt, "2026-12-04T15:00:00.000Z");
      if (index === 17) seventeenth = body;
      if (index === 20) twentieth = body;
    }

    assert.equal(seventeenth.guestLimit.remaining, 3);
    assert.equal(twentieth.guestLimit.remaining, 0);
    assert.equal(fetchCalls, 20);
    assert.equal(dailyDb.calls.length, 20);

    const blocked = await POST(checkRequest());
    const blockedBody = await blocked.json();
    assert.equal(blocked.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.notEqual(blocked.status, HTTP_STATUS.RATE_LIMIT);
    assert.equal(blocked.headers.get("Retry-After"), null);
    assert.equal(blockedBody.error, ERRORS.GUEST_DAILY_LIMIT_REACHED);
    assert.equal(blockedBody.guestLimit.remaining, 0);
    assert.equal(blockedBody.guestLimit.used, 20);
    assert.equal(fetchCalls, 20);
    assert.equal(dailyDb.calls.length, 20);
    assert.equal(JSON.stringify(blockedBody).includes("SAMPLE_SENTENCE_FOR_LIMIT"), false);
  });

  test("validation and the 60s throttle do not take a guest slot", async () => {
    const noText = await POST(checkRequest({ text: "  " }));
    assert.equal(noText.status, HTTP_STATUS.BAD_REQUEST);
    assert.equal((await noText.json()).error, ERRORS.NO_TEXT);

    const tooLong = await POST(checkRequest({ text: "a".repeat(MAX_CHAR_COUNT + 1) }));
    assert.equal(tooLong.status, HTTP_STATUS.BAD_REQUEST);

    const noTopic = await POST(checkRequest({ text: STUDENT, mode: "test" }));
    assert.equal((await noTopic.json()).error, ERRORS.NO_TOPIC);

    const emptyTest = await POST(checkRequest({
      text: "...",
      mode: "test",
      topicText: "animals"
    }));
    assert.equal(emptyTest.status, HTTP_STATUS.BAD_REQUEST);
    assert.equal((await emptyTest.json()).error, ERRORS.NO_TEXT);
    assert.equal(guestDb.calls.filter((call) => call.text.includes("insert into")).length, 0);

    setCheckRateLimitConsumeForTests(async () => ({
      limited: true,
      acquired: false,
      sessionId: "guest-a",
      previousCheckedAt: new Date(NOW),
      retryAfterSeconds: 9
    }));
    const throttled = await POST(checkRequest());
    const throttledBody = await throttled.json();
    assert.equal(throttled.status, HTTP_STATUS.RATE_LIMIT);
    assert.equal(throttled.headers.get("Retry-After"), "9");
    assert.deepEqual(throttledBody, {
      error: ERRORS.RATE_LIMIT_EXCEEDED,
      retryAfterSeconds: 9
    });
    assert.equal(guestDb.calls.filter((call) => call.text.includes("insert into")).length, 0);
    assert.equal(dailyDb.calls.length, 0);
    assert.equal(fetchCalls, 0);
  });

  test("a 1-14 word test answer takes a guest slot and stays unscored", async () => {
    const response = await POST(checkRequest({
      text: "I like cats.",
      mode: "test",
      topicText: "animals"
    }));
    const body = await response.json();

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.equal(body.feedback.status, "ok");
    assert.equal(body.feedback.unscored, true);
    assert.equal(body.feedback.overallScore, null);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(body.guestLimit.used, 1);
    assert.equal(body.guestLimit.remaining, 19);
    assert.equal(fetchCalls, 1);
    assert.equal(guestDb.calls.filter((call) => call.text.includes("insert into")).length, 1);
    assert.equal(dailyDb.calls.length, 1);
  });

  test("a global cap refusal releases the guest slot and keeps the global response", async () => {
    process.env.DAILY_CHECK_CAP = "1";
    const first = await POST(checkRequest());
    assert.equal(first.status, HTTP_STATUS.OK);
    assert.equal(guestDb.rows.values().next().value.count, 1);

    const blocked = await POST(checkRequest());
    const body = await blocked.json();
    assert.equal(blocked.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(body, { error: ERRORS.DAILY_CAP_REACHED });
    assert.equal(Object.keys(body).length, 1);
    assert.equal(fetchCalls, 1);
    assert.equal(dailyDb.calls.length, 2);
    assert.match(dailyDb.calls[0].text, /insert into daily_check_counts \(day, count\)/);
    assert.equal(guestDb.rows.values().next().value.count, 1);
    assert.equal(guestDb.calls.some((call) => call.text.includes("update public.guest_daily_check_counts")), true);
  });

  test("a Groq failure keeps the guest slot", async () => {
    process.env.GUEST_DAILY_CHECK_CAP = "1";
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(500, { error: { message: "upstream SECRET_GROQ" } });
    };

    const failed = await POST(checkRequest());
    const failedBody = await failed.json();
    assert.equal(failed.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(failedBody, { error: ERRORS.SERVER_ERROR });
    assert.equal(guestDb.rows.values().next().value.count, 1);
    assert.equal(JSON.stringify(failedBody).includes("SECRET_GROQ"), false);

    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(200, {
        choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }]
      });
    };
    const blocked = await POST(checkRequest());
    const blockedBody = await blocked.json();
    assert.equal(blocked.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.equal(blockedBody.error, ERRORS.GUEST_DAILY_LIMIT_REACHED);
    assert.equal(fetchCalls, 2);
    assert.equal(guestDb.rows.values().next().value.count, 1);
  });

  test("a missing guest table still runs the check", async () => {
    const error = new Error(
      'relation "guest_daily_check_counts" does not exist postgres://user:pass@db/prod SAMPLE_SENTENCE_FOR_LIMIT'
    );
    error.code = "42P01";
    guestDb.fail(error);

    const response = await POST(checkRequest());
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.OK);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.equal(body.guestLimit.remaining, 20);
    assert.equal(fetchCalls, 1);
    assert.equal(dailyDb.calls.length, 1);
    assert.equal(logged.includes(MISSING_TABLE_LOG), true);
    assert.equal(logged.join("\n").includes("SAMPLE_SENTENCE_FOR_LIMIT"), false);
    assert.equal(logged.join("\n").includes("postgres://"), false);
  });

  test("content evaluation does not reserve a guest slot", async () => {
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return jsonResponse(200, {
        choices: [{
          message: {
            content: JSON.stringify({
              area_bands: {
                topic: "7-8",
                new_information: "7-8",
                structure: "7-8",
                connections: "5-6"
              },
              weak_area: null,
              mark: 7,
              good: {
                quote: "I play badminton every day.",
                comment: "毎日していることが伝わるね。"
              },
              improvements: [{
                check: "connections",
                quote: "I like badminton. I am not good at it.",
                comment: "but でつなぐと分かりやすいよ。",
                question: null,
                before: "I like badminton. I am not good at it.",
                after: "I like badminton, but I am not good at it."
              }]
            })
          }
        }]
      });
    };
    const text = writing({ words: 25, sentences: 3 });
    const request = new Request("http://localhost/api/content-eval", {
      method: "POST",
      headers: { "content-type": "application/json", "x-guest-timezone": "Asia/Tokyo" },
      body: JSON.stringify({ text, topicText: "sample topic", mode: "practice", timeZone: "Asia/Tokyo" })
    });
    request.cookies = {
      get(name) {
        if (name === "wc_session_id") return { value: "guest-a" };
        return undefined;
      }
    };

    const response = await postContentEval(request);
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.OK);
    assert.equal(Object.hasOwn(body, "guestLimit"), false);
    assert.equal(guestDb.calls.length, 0);
    assert.equal(fetchCalls, 1);
  });

  test("GET /api/guest-limit reads the open period and does not reserve", async () => {
    const reserved = await POST(checkRequest());
    const reservedBody = await reserved.json();
    const beforeReads = guestDb.calls.length;

    const loaded = await GET(guestLimitRequest("guest-a"));
    const loadedBody = await loaded.json();
    assert.equal(loaded.status, HTTP_STATUS.OK);
    assert.equal(loaded.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(loadedBody.guestLimit, reservedBody.guestLimit);
    assert.equal(guestDb.calls.length, beforeReads + 1);
    assert.match(guestDb.calls.at(-1).text, /select count, reset_at/);
    assert.equal(guestDb.rows.values().next().value.count, 1);

    const fresh = await GET(guestLimitRequest(""));
    const freshBody = await fresh.json();
    assert.equal(fresh.status, HTTP_STATUS.OK);
    assert.equal(freshBody.guestLimit.used, 0);
    assert.equal(freshBody.guestLimit.remaining, 20);
    assert.equal(guestDb.calls.length, beforeReads + 1);
  });
});
