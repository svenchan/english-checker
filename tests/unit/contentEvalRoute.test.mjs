import { register } from "node:module";
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS, HTTP_STATUS } from "../../src/config/errors.js";
import { CONTENT_EVAL_MESSAGES } from "../../src/lib/contentEvalGate.js";
import {
  releaseContentEvalSession,
  resetContentEvalSessionLimit,
  tryConsumeContentEvalSession
} from "../../src/lib/contentEvalSessionLimit.js";
import { GROQ_SETTINGS } from "../../src/config/prompts.js";
import { CONTENT_EVAL_DESCRIPTIONS } from "../../src/lib/contentEvaluation.js";
import { FALLBACK_GROQ_MODEL, GROQ_SPEND_LIMIT_LOG } from "../../src/app/api/check/groqFeedback.js";
import { countEffectiveWords } from "../../src/lib/wordCount.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { POST, maxDuration } = await import("../../src/app/api/content-eval/route.js");
const { resetDailyCheckCap, setDailyCheckSql } = await import("../../src/lib/dailyCheckCap.js");
const { resetContentEvalSql, setContentEvalSql } = await import("../../src/lib/contentEvaluationStore.js");

const TOPIC = "UNIQUE_TOPIC_TOKEN";
const CHECK_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalCap = process.env.DAILY_CHECK_CAP;

let logged;
let fetchCalls;

function writing({ words, sentences }) {
  const counts = Array.from({ length: sentences }, () => 0);
  for (let index = 0; index < words; index += 1) counts[index % sentences] += 1;
  return counts
    .map((count) => {
      const tokens = [];
      for (let word = 0; word < count; word += 1) {
        tokens.push(word === 0 ? "I" : "uniquecats");
      }
      return `${tokens.join(" ")}.`;
    })
    .join(" ");
}

const LONG_TEXT = writing({ words: 25, sentences: 3 });

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function contentRequest(body, sessionId = "guest-a") {
  const request = new Request("http://localhost/api/content-eval", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  request.cookies = {
    get(name) {
      if (name === "wc_session_id" && sessionId) return { value: sessionId };
      return undefined;
    }
  };
  return request;
}

function modelPayload(extra = {}) {
  return {
    scores: {
      topic: 7,
      understandability: 6,
      structure: 5,
      connections: 4
    },
    secret: "SECRET_MODEL",
    ...extra
  };
}

function groqOk(content = modelPayload(), model = GROQ_SETTINGS.model) {
  return jsonResponse(200, {
    model,
    choices: [{ message: { content: JSON.stringify(content) } }],
    usage: { prompt_tokens: 20, completion_tokens: 30 }
  });
}

function installFetch(handler) {
  fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    fetchCalls.push({ url, body });
    return handler(body);
  };
}

function createDailyCounts(cap = 2000) {
  const rows = new Map();
  const texts = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    texts.push(text);
    const day = String(values[0]);
    const limit = values[1] ?? cap;
    const current = rows.get(day) || 0;
    if (current < limit) {
      const next = current + 1;
      rows.set(day, next);
      return [{ count: next, content_eval_count: text.includes("content_eval_count") ? next : 0 }];
    }
    return [];
  };
  return {
    sql,
    texts,
    get calls() {
      return texts.length;
    }
  };
}

function createCheckDb(initialRows = []) {
  const rows = new Map(initialRows.map((row) => [row.id, { ...row }]));
  const calls = [];
  let updateError = null;
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    calls.push({ text, values: [...values] });
    if (text.includes("select")) {
      const row = rows.get(values[0]);
      return row ? [row] : [];
    }
    if (text.includes("update")) {
      if (updateError) throw updateError;
      return [{ id: "updated-row" }];
    }
    return [];
  };
  sql.json = (value) => ({ type: 3802, value });
  return {
    sql,
    calls,
    failUpdate(error) {
      updateError = error;
    }
  };
}

function readyRow(overrides = {}) {
  return {
    id: CHECK_ID,
    student_text: LONG_TEXT,
    topic_text: TOPIC,
    mode: "practice",
    status: "ok",
    feedback: {},
    ...overrides
  };
}

describe("content eval session limit", () => {
  afterEach(() => {
    resetContentEvalSessionLimit();
  });

  test("a second call inside 15 seconds is limited, and a released slot can be used again", () => {
    const now = 1_000_000;
    const first = tryConsumeContentEvalSession("session-1", now);
    assert.equal(first.limited, false);
    const second = tryConsumeContentEvalSession("session-1", now + 1000);
    assert.equal(second.limited, true);
    assert.equal(second.retryAfterSeconds, 14);
    assert.equal(tryConsumeContentEvalSession("session-2", now).limited, false);
    releaseContentEvalSession("session-1", first.consumedAt);
    const again = tryConsumeContentEvalSession("session-1", now + 1000);
    assert.equal(again.limited, false);
    assert.equal(tryConsumeContentEvalSession("session-1", now + 2000).limited, true);
    assert.equal(tryConsumeContentEvalSession("session-1", now + 1000 + 15_000).limited, false);
  });
});

describe("POST /api/content-eval", { concurrency: 1 }, () => {
  beforeEach(() => {
    logged = [];
    fetchCalls = [];
    delete process.env.DATABASE_URL;
    delete process.env.DAILY_CHECK_CAP;
    resetDailyCheckCap();
    resetContentEvalSql();
    resetContentEvalSessionLimit();
    console.error = (...args) => {
      logged.push(args.map((part) => String(part)).join(" "));
    };
    console.info = () => {};
    installFetch(() => groqOk());
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    resetDailyCheckCap();
    resetContentEvalSql();
    resetContentEvalSessionLimit();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalCap === undefined) delete process.env.DAILY_CHECK_CAP;
    else process.env.DAILY_CHECK_CAP = originalCap;
  });

  test("maxDuration stays at the grammar-check ceiling", () => {
    assert.equal(maxDuration, 300);
  });

  test("missing text, text over 400 characters, no topic, and a short writing do not call Groq", async () => {
    const missing = await POST(contentRequest({ text: "   ", topicText: TOPIC }));
    assert.equal(missing.status, HTTP_STATUS.BAD_REQUEST);
    assert.deepEqual(await missing.json(), { error: ERRORS.NO_TEXT });

    const tooLong = await POST(contentRequest({ text: "a".repeat(401), topicText: TOPIC }));
    assert.equal(tooLong.status, HTTP_STATUS.BAD_REQUEST);
    assert.deepEqual(await tooLong.json(), { error: ERRORS.TEXT_TOO_LONG });

    const noTopic = await POST(contentRequest({ text: LONG_TEXT, topicText: "  " }));
    assert.equal(noTopic.status, HTTP_STATUS.BAD_REQUEST);
    assert.deepEqual(await noTopic.json(), { error: CONTENT_EVAL_MESSAGES.needTopicAndLength });

    const shortWords = writing({ words: 24, sentences: 3 });
    assert.equal(countEffectiveWords(shortWords), 24);
    const underWords = await POST(contentRequest({ text: shortWords, topicText: TOPIC }));
    assert.equal(underWords.status, HTTP_STATUS.BAD_REQUEST);
    assert.deepEqual(await underWords.json(), { error: CONTENT_EVAL_MESSAGES.needTopicAndLength });

    const shortTest = await POST(contentRequest({
      text: writing({ words: 10, sentences: 3 }),
      topicText: TOPIC,
      mode: "test"
    }));
    assert.deepEqual(await shortTest.json(), { error: CONTENT_EVAL_MESSAGES.needTopicAndLength });
    assert.equal(fetchCalls.length, 0);
  });

  test("a new evaluation calls Groq once with the content prompt and returns only safe fields", async () => {
    const response = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC, mode: "practice" }));
    const body = await response.json();
    const request = fetchCalls[0].body;

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.deepEqual(Object.keys(body), ["contentEvaluation"]);
    assert.deepEqual(body.contentEvaluation, {
      scores: {
        topic: 7,
        understandability: 6,
        structure: 5,
        connections: 4
      },
      feedback: {
        topic: CONTENT_EVAL_DESCRIPTIONS.topic["7-8"],
        understandability: CONTENT_EVAL_DESCRIPTIONS.understandability["5-6"],
        structure: CONTENT_EVAL_DESCRIPTIONS.structure["5-6"],
        connections: CONTENT_EVAL_DESCRIPTIONS.connections["3-4"]
      }
    });
    assert.equal(Object.hasOwn(body.contentEvaluation, "secret"), false);
    assert.equal(JSON.stringify(body).includes(TOPIC), false);
    assert.equal(JSON.stringify(body).includes("uniquecats"), false);
    assert.equal(JSON.stringify(body).includes("SECRET_MODEL"), false);
    assert.equal(fetchCalls.length, 1);
    assert.equal(request.model, GROQ_SETTINGS.model);
    assert.equal(request.max_tokens, 1500);
    assert.equal(request.reasoning_effort, "low");
    assert.deepEqual(request.response_format, { type: "json_object" });
    assert.equal(request.messages[0].content.includes("prepChecklist"), false);
    assert.equal(request.messages[0].content.includes("topicFeedback"), false);
    assert.equal(request.messages[0].content.includes("\"scores\""), true);
    assert.ok(request.messages[1].content.includes(`<topic>\n${TOPIC}\n</topic>`));
    assert.ok(request.messages[1].content.includes("<student_text>"));
    assert.ok(request.messages[1].content.includes("uniquecats"));
    assert.equal(request.messages[1].content.includes("prepChecklist"), false);
  });

  test("an old-shape model response is rejected instead of stored", async () => {
    installFetch(() => groqOk({
      onTopic: "yes",
      onTopicSummary: "古い形の応答です。",
      vaguePoints: [],
      missingPoints: [],
      suggestions: ""
    }));

    const response = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }));
    const body = await response.json();

    assert.equal(response.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
    assert.equal(fetchCalls.length, 1);
  });

  test("the previous rubric shape is rejected instead of stored", async () => {
    installFetch(() => groqOk({
      area_bands: { topic: "7-8", new_information: "7-8", structure: "7-8", connections: "3-4" },
      weak_area: "connections",
      mark: 5,
      good: { quote: "q", comment: "c" },
      improvements: [{ check: "connections", quote: "q", comment: "c" }]
    }));

    const response = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }));
    const body = await response.json();

    assert.equal(response.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
  });

  test("a missing or out-of-range area score is rejected instead of stored", async () => {
    installFetch(() => groqOk({
      scores: { topic: 6, understandability: 4, structure: 5 }
    }));

    const response = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }));
    assert.equal(response.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(await response.json(), { error: ERRORS.SERVER_ERROR });

    installFetch(() => groqOk({
      scores: { topic: 6, understandability: 0, structure: 5, connections: 3 }
    }));
    const outOfRange = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "guest-b"));
    assert.equal(outOfRange.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(await outOfRange.json(), { error: ERRORS.SERVER_ERROR });
  });

  test("a second call without a check id is rate limited and does not call Groq again", async () => {
    const first = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "same-guest"));
    assert.equal(first.status, HTTP_STATUS.OK);
    const second = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "same-guest"));
    const body = await second.json();
    assert.equal(second.status, HTTP_STATUS.RATE_LIMIT);
    assert.equal(body.error, ERRORS.RATE_LIMIT_EXCEEDED);
    assert.equal(typeof body.retryAfterSeconds, "number");
    assert.equal(second.headers.get("Retry-After"), String(body.retryAfterSeconds));
    assert.equal(fetchCalls.length, 1);
  });

  test("two saved checks are not blocked by the no-id session limit", async () => {
    const db = createCheckDb([
      readyRow(),
      readyRow({ id: OTHER_ID })
    ]);
    setContentEvalSql(db.sql);
    const first = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }, "same-guest"));
    const second = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: OTHER_ID
    }, "same-guest"));
    assert.equal(first.status, HTTP_STATUS.OK);
    assert.equal(second.status, HTTP_STATUS.OK);
    assert.equal(fetchCalls.length, 2);
  });

  test("a stored contentEvaluation is returned without Groq or a daily-cap reservation", async () => {
    const stored = {
      scores: {
        topic: 5,
        understandability: 7,
        structure: 6,
        connections: 3
      }
    };
    const db = createCheckDb([
      readyRow({ feedback: { contentEvaluation: stored, topicFeedback: { onTopicSummary: "old" } } })
    ]);
    const daily = createDailyCounts();
    setContentEvalSql(db.sql);
    setDailyCheckSql(daily.sql);
    installFetch(() => {
      throw new Error("Groq should not be called");
    });

    const response = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }));
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.OK);
    assert.deepEqual(body.contentEvaluation.scores, stored.scores);
    assert.deepEqual(body.contentEvaluation.feedback, {
      topic: CONTENT_EVAL_DESCRIPTIONS.topic["5-6"],
      understandability: CONTENT_EVAL_DESCRIPTIONS.understandability["7-8"],
      structure: CONTENT_EVAL_DESCRIPTIONS.structure["5-6"],
      connections: CONTENT_EVAL_DESCRIPTIONS.connections["3-4"]
    });
    assert.equal(fetchCalls.length, 0);
    assert.equal(daily.calls, 0);
    assert.equal(db.calls.some((call) => call.text.includes("update")), false);
  });

  test("array feedback is not a cache hit and does not throw", async () => {
    const db = createCheckDb([
      readyRow({
        feedback: [{ mistakes: [], overallScore: 80 }, "{\"contentEvaluation\":{\"scores\":{\"topic\":5,\"understandability\":6,\"structure\":7,\"connections\":4}}}"]
      })
    ]);
    setContentEvalSql(db.sql);
    const response = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }));
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.OK);
    assert.deepEqual(body.contentEvaluation.scores, modelPayload().scores);
    assert.equal(fetchCalls.length, 1);
  });

  test("a check id that does not match the text does not call Groq", async () => {
    const db = createCheckDb([readyRow({ student_text: "I like dogs." })]);
    setContentEvalSql(db.sql);
    installFetch(() => {
      throw new Error("Groq should not be called");
    });
    const response = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }));
    assert.equal(response.status, HTTP_STATUS.BAD_REQUEST);
    assert.deepEqual(await response.json(), { error: CONTENT_EVAL_MESSAGES.mismatch });
    assert.equal(fetchCalls.length, 0);
  });

  test("the daily cap refuses the next call with only the Japanese message", async () => {
    process.env.DAILY_CHECK_CAP = "1";
    const db = createDailyCounts(1);
    setDailyCheckSql(db.sql);
    const first = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "guest-a"));
    assert.equal(first.status, HTTP_STATUS.OK);
    const second = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "guest-b"));
    const body = await second.json();
    assert.equal(second.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(body, { error: ERRORS.DAILY_CAP_REACHED });
    assert.equal(fetchCalls.length, 1);
    assert.match(db.texts[0], /content_eval_count = daily_check_counts\.content_eval_count \+ 1/);
    assert.equal(JSON.stringify(body).includes("uniquecats"), false);
  });

  test("a failed Groq call keeps the reserved content-evaluation slot", async () => {
    process.env.DAILY_CHECK_CAP = "1";
    const db = createDailyCounts(1);
    setDailyCheckSql(db.sql);
    installFetch(() => jsonResponse(500, { error: { message: "upstream down" } }));
    const first = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "guest-a"));
    const fetchesAfterFailure = fetchCalls.length;
    const second = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }, "guest-b"));
    assert.equal(first.status, HTTP_STATUS.SERVER_ERROR);
    assert.equal(second.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.equal(fetchesAfterFailure > 0, true);
    assert.equal(fetchCalls.length, fetchesAfterFailure);
    assert.equal(db.calls, 2);
  });

  test("a Groq spend limit returns only the Japanese message and does not call the fallback", async () => {
    installFetch((body) => {
      assert.equal(body.model, GROQ_SETTINGS.model);
      return jsonResponse(400, {
        error: { message: "Organization spend limit SECRET_SPEND", code: "blocked_api_access" }
      });
    });
    const response = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }));
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(body, { error: ERRORS.SPEND_LIMIT_REACHED });
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls.some((call) => call.body.model === FALLBACK_GROQ_MODEL), false);
    assert.equal(logged.join("\n").includes(GROQ_SPEND_LIMIT_LOG), true);
    assert.equal(JSON.stringify(body).includes("SECRET_SPEND"), false);
    assert.equal(logged.join("\n").includes("uniquecats"), false);
  });

  test("HTTP 429 from Groq is returned with Retry-After and no upstream text", async () => {
    installFetch(() => jsonResponse(
      429,
      { error: { message: "slow down SECRET_LIMIT" } },
      { "retry-after": "7" }
    ));
    const response = await POST(contentRequest({ text: LONG_TEXT, topicText: TOPIC }));
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.RATE_LIMIT);
    assert.deepEqual(body, { error: ERRORS.RATE_LIMIT_EXCEEDED, retryAfterSeconds: 7 });
    assert.equal(response.headers.get("Retry-After"), "7");
    assert.equal(JSON.stringify(body).includes("SECRET_LIMIT"), false);
  });

  test("a persistence failure still returns the evaluation", async () => {
    const db = createCheckDb([readyRow()]);
    const error = new Error("SECRET_DB uniquecats");
    error.code = "XX000";
    db.failUpdate(error);
    setContentEvalSql(db.sql);
    const response = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }));
    const body = await response.json();
    assert.equal(response.status, HTTP_STATUS.OK);
    assert.deepEqual(body.contentEvaluation.scores, modelPayload().scores);
    assert.equal(logged.some((line) => line.includes("Failed to save content evaluation")), true);
    assert.equal(logged.join("\n").includes("uniquecats"), false);
    assert.equal(logged.join("\n").includes("SECRET_DB"), false);
    assert.equal(JSON.stringify(body).includes("uniquecats"), false);
  });

  test("a successful save merges contentEvaluation and records content metrics", async () => {
    const db = createCheckDb([readyRow()]);
    setContentEvalSql(db.sql);
    const response = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }));
    assert.equal(response.status, HTTP_STATUS.OK);
    const update = db.calls.find((call) => call.text.includes("update"));
    assert.ok(update, "expected an update");
    const patch = update.values[0];
    assert.equal(typeof patch, "object");
    assert.equal(typeof patch.value, "object");
    assert.notEqual(typeof patch, "string");
    assert.equal(patch.type, 3802);
    assert.deepEqual(patch.value.contentEvaluation, {
      scores: modelPayload().scores,
      feedback: {
        topic: CONTENT_EVAL_DESCRIPTIONS.topic["7-8"],
        understandability: CONTENT_EVAL_DESCRIPTIONS.understandability["5-6"],
        structure: CONTENT_EVAL_DESCRIPTIONS.structure["5-6"],
        connections: CONTENT_EVAL_DESCRIPTIONS.connections["3-4"]
      }
    });
    assert.equal(Number.isInteger(update.values[1]), true);
    assert.equal(update.values[1] >= 0, true);
    assert.equal(update.values[2], GROQ_SETTINGS.model);
    assert.equal(update.values[3], false);
    assert.equal(update.values[4], 20);
    assert.equal(update.values[5], 30);
    assert.equal(update.values[6], CHECK_ID);
    assert.equal(update.values[7], LONG_TEXT);
    assert.equal(update.values[8], TOPIC);
    assert.equal(update.text.includes("content_duration_ms"), true);
    assert.equal(update.text.includes("content_model"), true);
    assert.equal(update.text.includes("content_used_fallback"), true);
    assert.equal(update.text.includes("content_prompt_tokens"), true);
    assert.equal(update.text.includes("content_completion_tokens"), true);
    assert.equal(update.text.includes("is not distinct from"), true);
    assert.equal(update.text.includes("jsonb_typeof(feedback) = 'object'"), true);
    assert.equal(update.text.includes("status = 'ok'"), true);
  });

  test("a failed content evaluation records duration and fallback on the matching check", async () => {
    const db = createCheckDb([readyRow()]);
    setContentEvalSql(db.sql);
    installFetch(() => jsonResponse(500, { error: { message: "upstream down" } }));
    const response = await POST(contentRequest({
      text: LONG_TEXT,
      topicText: TOPIC,
      submissionId: CHECK_ID
    }));
    assert.equal(response.status, HTTP_STATUS.SERVER_ERROR);
    const update = db.calls.find((call) => call.text.includes("update"));
    assert.ok(update, "expected an update");
    assert.equal(update.text.includes("feedback = feedback ||"), false);
    assert.equal(Number.isInteger(update.values[0]), true);
    assert.equal(update.values[0] >= 0, true);
    assert.equal(update.values[1], null);
    assert.equal(update.values[2], true);
    assert.equal(update.values[3], null);
    assert.equal(update.values[4], null);
    assert.equal(update.values[5], CHECK_ID);
    assert.equal(update.values[6], LONG_TEXT);
    assert.equal(update.values[7], TOPIC);
    assert.equal(update.text.includes("content_duration_ms"), true);
    assert.equal(update.text.includes("content_used_fallback"), true);
  });
});
