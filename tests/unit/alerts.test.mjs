import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { jstCalendarDay } from "../../src/lib/dailyCheckCap.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

const {
  DEFAULT_ALERT_REPO,
  GITHUB_TIMEOUT_MS,
  SLOW_CHECK_MS,
  alertResultJson,
  bearerTokenMatches,
  buildAlertIssueBody,
  buildAlertIssueTitle,
  emitAlert,
  emitCheckAlerts,
  evaluateAlertConditions,
  flushScheduledAlerts,
  jstTimestamp,
  resetAlerts,
  scheduleCheckAlerts,
  setAlertFetch,
  setAlertSql,
  testAlertKey
} = await import("../../src/lib/alerts.js");

const TOKEN = "unit-test-github-token";
const STUDENT = "STUDENT_TEXT_SENTINEL";
const TOPIC = "TOPIC_TEXT_SENTINEL";
const FEEDBACK = "FEEDBACK_SENTINEL";
const NAME = "NAME_SENTINEL";
const STUDENT_ID = "STUDENT_ID_SENTINEL";
const CLASS_ID = "CLASS_ID_SENTINEL";
const IP = "203.0.113.44";
const REQUEST_BODY = "REQUEST_BODY_SENTINEL";
const GROQ_BODY = "GROQ_RAW_ERROR_SENTINEL";
const SECRET = "ALERT_TOKEN_SENTINEL";
const DATABASE = "postgres://user:password@db.internal/prod";
const CRON = "CRON_SECRET_SENTINEL";

const PRIVATE_VALUES = [
  STUDENT,
  TOPIC,
  FEEDBACK,
  NAME,
  STUDENT_ID,
  CLASS_ID,
  IP,
  REQUEST_BODY,
  GROQ_BODY,
  SECRET,
  DATABASE,
  CRON
];

const JST_NOON = new Date("2026-11-30T03:00:00.000Z");
const NEXT_JST_DAY = new Date("2026-11-30T15:00:00.000Z");

const originalToken = process.env.ALERT_GITHUB_TOKEN;
const originalRepo = process.env.ALERT_GITHUB_REPO;
const originalEnv = process.env.VERCEL_ENV;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalTimeout = AbortSignal.timeout;

let infoLogs;
let errorLogs;
let timeouts;

function restoreEnv(name, original) {
  if (original === undefined) delete process.env[name];
  else process.env[name] = original;
}

function privateInput(extra = {}) {
  return {
    student_text: STUDENT,
    studentText: STUDENT,
    topic_text: TOPIC,
    topicText: TOPIC,
    feedback: { comment: FEEDBACK, student_text: STUDENT },
    name: NAME,
    studentName: NAME,
    studentId: STUDENT_ID,
    student_id: STUDENT_ID,
    classId: CLASS_ID,
    classCode: CLASS_ID,
    ip: IP,
    requestBody: REQUEST_BODY,
    body: REQUEST_BODY,
    groqError: GROQ_BODY,
    error: { message: GROQ_BODY, code: "blocked_api_access" },
    secret: SECRET,
    ALERT_GITHUB_TOKEN: SECRET,
    DATABASE_URL: DATABASE,
    CRON_SECRET: CRON,
    ...extra
  };
}

function assertNoPrivate(value, label) {
  const encoded = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of PRIVATE_VALUES) {
    assert.equal(encoded.includes(secret), false, `${label} leaked ${secret}`);
  }
}

function createAlertDb(options = {}) {
  const rows = new Map();
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    calls.push({ text, values: [...values] });
    if (options.fail) throw options.fail;
    if (text.startsWith("insert")) {
      const key = `${values[0]}|${values[1]}`;
      if (rows.has(key)) return [];
      rows.set(key, { alertKey: values[0], day: values[1], issueNumber: null });
      return [{ alert_key: values[0] }];
    }
    if (text.startsWith("update")) {
      if (options.failUpdate) throw options.failUpdate;
      const issueNumber = values[0];
      const key = `${values[1]}|${values[2]}`;
      const row = rows.get(key);
      if (row) row.issueNumber = issueNumber;
      return [];
    }
    throw new Error(`unexpected sql: ${text}`);
  };
  return { sql, calls, rows };
}

function githubFetch({ label = "created", issue = "created", number = 15 } = {}) {
  const calls = [];
  let issueAttempts = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const target = String(url);
    if (target.endsWith("/labels")) {
      if (label === "throw") throw new Error(`label failed ${SECRET}`);
      if (label === "500") return new Response("label down", { status: 500 });
      if (label === "exists") return new Response("exists", { status: 422 });
      return new Response("{}", { status: 201 });
    }
    issueAttempts += 1;
    if (issue === "throw") throw new Error(`issue failed ${SECRET} ${STUDENT}`);
    if (issue === "500") return new Response(JSON.stringify({ message: SECRET }), { status: 500 });
    if (issue === "422-once" && issueAttempts === 1) {
      return new Response(JSON.stringify({ message: "Label does not exist", token: SECRET }), {
        status: 422
      });
    }
    return new Response(
      JSON.stringify({ number, html_url: `https://example.invalid/${SECRET}`, body: STUDENT }),
      { status: 201 }
    );
  };
  return { fetchImpl, calls };
}

function issuePosts(calls) {
  return calls.filter((call) => call.url.endsWith("/issues"));
}

function parsedBody(call) {
  return JSON.parse(call.init.body);
}

describe("operational alerts", { concurrency: 1 }, () => {
  afterEach(() => {
    restoreEnv("ALERT_GITHUB_TOKEN", originalToken);
    restoreEnv("ALERT_GITHUB_REPO", originalRepo);
    restoreEnv("VERCEL_ENV", originalEnv);
    restoreEnv("DATABASE_URL", originalDatabaseUrl);
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    AbortSignal.timeout = originalTimeout;
    resetAlerts();
  });

  test("conditions use the exact 80%, 100%, and 20000ms boundaries", () => {
    assert.equal(SLOW_CHECK_MS, 20000);
    assert.deepEqual(evaluateAlertConditions({ status: "too_short", durationMs: 20000 }), [
      "slow_check"
    ]);
    assert.deepEqual(evaluateAlertConditions({ status: "ok" }), []);
    assert.deepEqual(evaluateAlertConditions({ status: "error" }), ["check_error"]);
    assert.deepEqual(evaluateAlertConditions({ status: "ERROR" }), []);
    assert.deepEqual(evaluateAlertConditions({ usedFallback: true }), ["fallback_used"]);
    assert.deepEqual(evaluateAlertConditions({ usedFallback: false }), []);
    assert.deepEqual(evaluateAlertConditions({ usedFallback: "true" }), []);
    assert.deepEqual(evaluateAlertConditions({ durationMs: 19999 }), []);
    assert.deepEqual(evaluateAlertConditions({ durationMs: 20000 }), ["slow_check"]);
    assert.deepEqual(evaluateAlertConditions({ durationMs: 20001 }), ["slow_check"]);

    assert.deepEqual(evaluateAlertConditions({ count: 1599, cap: 2000 }), []);
    assert.deepEqual(evaluateAlertConditions({ count: 1600, cap: 2000 }), ["cap_80"]);
    assert.deepEqual(evaluateAlertConditions({ count: 1999, cap: 2000 }), ["cap_80"]);
    assert.deepEqual(evaluateAlertConditions({ count: 2000, cap: 2000 }), ["cap_80", "cap_100"]);
    assert.deepEqual(evaluateAlertConditions({ count: 8, cap: 10 }), ["cap_80"]);
    assert.deepEqual(evaluateAlertConditions({ count: 7, cap: 10 }), []);
    assert.deepEqual(evaluateAlertConditions({ count: 1, cap: 1 }), ["cap_80", "cap_100"]);
    assert.deepEqual(evaluateAlertConditions({ groqBlocked: true, status: "error" }), [
      "check_error",
      "groq_blocked"
    ]);
    assert.deepEqual(evaluateAlertConditions({ groqBlocked: false, status: "too_short" }), []);

    assert.deepEqual(
      evaluateAlertConditions({
        status: "error",
        usedFallback: true,
        durationMs: 20000,
        count: 2000,
        cap: 2000,
        groqBlocked: true
      }),
      ["check_error", "fallback_used", "slow_check", "cap_80", "cap_100", "groq_blocked"]
    );
  });

  test("timestamps follow the Asia/Tokyo day", () => {
    const midnight = new Date("2026-11-29T15:00:00.000Z");
    assert.equal(jstCalendarDay(midnight), "2026-11-30");
    assert.equal(jstTimestamp(midnight), "2026-11-30T00:00:00+09:00");
    assert.equal(
      buildAlertIssueTitle({ type: "slow_check", now: JST_NOON, environment: "preview" }),
      "[alert] slow_check on 2026-11-30 (preview)"
    );
  });

  test("the issue body keeps operational fields and ignores private ones", () => {
    const body = buildAlertIssueBody(
      privateInput({
        type: "slow_check",
        now: JST_NOON,
        environment: "preview",
        count: 1600,
        cap: 2000,
        durationMs: 20000,
        model: "openai/gpt-oss-20b",
        errorCode: "blocked_api_access"
      })
    );
    const title = buildAlertIssueTitle(
      privateInput({
        type: "slow_check",
        now: JST_NOON,
        environment: `preview ${STUDENT}`
      })
    );

    assert.equal(
      body,
      [
        "type: slow_check",
        "time_jst: 2026-11-30T12:00:00+09:00",
        "environment: preview",
        "count: 1600",
        "cap: 2000",
        "duration_ms: 20000",
        "model: openai/gpt-oss-20b",
        "error_code: blocked_api_access"
      ].join("\n")
    );
    assertNoPrivate(body, "body");
    assert.equal(title, "[alert] slow_check on 2026-11-30 (unknown)");
    assertNoPrivate(title, "title");

    const rejected = buildAlertIssueBody(
      privateInput({
        type: STUDENT,
        environment: DATABASE,
        count: REQUEST_BODY,
        cap: IP,
        durationMs: GROQ_BODY,
        model: `${STUDENT} is writing`,
        errorCode: GROQ_BODY,
        now: JST_NOON
      })
    );
    assert.equal(rejected.includes(STUDENT), false);
    assert.equal(rejected.includes("error_code"), false);
    assert.equal(rejected.includes("model:"), false);
    assert.match(rejected, /type: unknown/);
    assert.match(rejected, /environment: unknown/);
  });

  test("a missing token skips the write and the GitHub call", async () => {
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    infoLogs = [];
    console.info = (...args) => {
      infoLogs.push(args.join(" "));
    };
    const db = createAlertDb();
    const github = githubFetch();
    db.sql = async () => {
      throw new Error(`sql should not run ${SECRET}`);
    };

    const once = await emitAlert(
      privateInput({ type: "check_error", alertKey: "check_error", now: JST_NOON }),
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );
    const several = await emitCheckAlerts(
      privateInput({
        status: "error",
        usedFallback: true,
        groqBlocked: true,
        studentText: STUDENT,
        now: JST_NOON
      }),
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );

    assert.deepEqual(once, { created: false, skippedReason: "missing_token" });
    assert.equal(several.length, 3);
    assert.equal(several.every((item) => item.skippedReason === "missing_token"), true);
    assert.deepEqual(infoLogs, [
      "ALERT_GITHUB_TOKEN is unset; skipping alert",
      "ALERT_GITHUB_TOKEN is unset; skipping alert"
    ]);
    assert.equal(github.calls.length, 0);
    assertNoPrivate(infoLogs, "info");
  });

  test("the same alert type does not open a second issue on the same JST day", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    delete process.env.ALERT_GITHUB_REPO;
    process.env.VERCEL_ENV = "preview";
    const db = createAlertDb();
    const github = githubFetch({ number: 21 });
    const input = {
      type: "check_error",
      alertKey: "check_error",
      now: JST_NOON,
      errorCode: "check_failed",
      studentText: STUDENT,
      feedback: FEEDBACK
    };

    const first = await emitAlert(input, { sql: db.sql, fetchImpl: github.fetchImpl });
    const issueCallsAfterFirst = issuePosts(github.calls).length;
    const second = await emitAlert(input, { sql: db.sql, fetchImpl: github.fetchImpl });
    const nextDay = await emitAlert(
      { ...input, now: NEXT_JST_DAY },
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );

    assert.deepEqual(first, { created: true, issueNumber: 21 });
    assert.deepEqual(second, { created: false, skippedReason: "duplicate" });
    assert.equal(issuePosts(github.calls).length, issueCallsAfterFirst + 1);
    assert.deepEqual(nextDay, { created: true, issueNumber: 21 });
    assert.match(db.calls[0].text, /insert into alert_events/);
    assert.match(db.calls[0].text, /on conflict \(alert_key, day\) do nothing/);
    assert.match(db.calls[0].text, /returning alert_key/);
    assert.equal(db.calls[0].values[0], "check_error");
    assert.equal(db.calls[0].values[1], "2026-11-30");
    assert.equal(db.calls[1].text.startsWith("update alert_events"), true);
    assert.equal(db.calls[1].values[0], 21);

    const createdIssue = parsedBody(issuePosts(github.calls)[0]);
    assert.equal(createdIssue.title, "[alert] check_error on 2026-11-30 (preview)");
    assert.deepEqual(createdIssue.labels, ["alert"]);
    assert.equal(createdIssue.body.includes(STUDENT), false);
    assert.equal(createdIssue.body.includes(FEEDBACK), false);
    assert.match(github.calls[0].url, new RegExp(`/repos/${DEFAULT_ALERT_REPO}/labels$`));
    assert.equal(github.calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(JSON.stringify(alertResultJson(second)).includes(TOKEN), false);
  });

  test("a GitHub failure does not throw and still consumes the day's slot", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    errorLogs = [];
    console.error = (...args) => {
      errorLogs.push(args.map((part) => String(part)).join(" "));
    };
    const db = createAlertDb();
    const github = githubFetch({ issue: "throw" });
    timeouts = [];
    AbortSignal.timeout = (ms) => {
      timeouts.push(ms);
      return originalTimeout.call(AbortSignal, ms);
    };

    const result = await emitAlert(
      { type: "fallback_used", alertKey: "fallback_used", now: JST_NOON, model: "llama-3.3-70b-versatile" },
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );
    const again = await emitAlert(
      { type: "fallback_used", alertKey: "fallback_used", now: JST_NOON },
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );

    assert.deepEqual(result, { created: false, skippedReason: "github_error" });
    assert.deepEqual(again, { created: false, skippedReason: "duplicate" });
    assert.equal(timeouts.includes(GITHUB_TIMEOUT_MS), true);
    assertNoPrivate(errorLogs, "error log");
    assert.equal(errorLogs.join("\n").includes(TOKEN), false);
  });

  test("an HTTP failure from GitHub does not throw", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    errorLogs = [];
    console.error = (...args) => {
      errorLogs.push(args.map((part) => String(part)).join(" "));
    };
    const db = createAlertDb();
    const github = githubFetch({ issue: "500" });

    await assert.doesNotReject(() =>
      emitAlert(
        { type: "slow_check", alertKey: "slow_check", now: JST_NOON, durationMs: 20000 },
        { sql: db.sql, fetchImpl: github.fetchImpl }
      )
    );
    const result = await emitAlert(
      { type: "cap_80", alertKey: "cap_80", now: JST_NOON, count: 1600, cap: 2000 },
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );
    assert.deepEqual(result, { created: false, skippedReason: "github_error" });
    assert.equal(errorLogs.some((line) => line.includes("alert issue was not created")), true);
    assert.equal(errorLogs.join("\n").includes(TOKEN), false);
    assertNoPrivate(errorLogs, "error log");
  });

  test("a missing alert_events table skips without throwing", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    errorLogs = [];
    console.error = (...args) => {
      errorLogs.push(args.map((part) => String(part)).join(" "));
    };
    const failure = new Error(`relation "alert_events" does not exist ${SECRET} ${STUDENT}`);
    failure.code = "42P01";
    const db = createAlertDb({ fail: failure });
    const github = githubFetch();

    const result = await emitAlert(
      privateInput({ type: "groq_blocked", alertKey: "groq_blocked", now: JST_NOON }),
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );

    assert.deepEqual(result, { created: false, skippedReason: "missing_table" });
    assert.equal(github.calls.length, 0);
    assert.deepEqual(errorLogs, ["alert_events is missing; skipping alert"]);
    assertNoPrivate(errorLogs, "error log");
  });

  test("label creation failure still creates the issue", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    const db = createAlertDb();
    const thrown = githubFetch({ label: "throw", number: 8 });
    const created = await emitAlert(
      { type: "test_alert", alertKey: "test_alert", now: JST_NOON },
      { sql: db.sql, fetchImpl: thrown.fetchImpl }
    );
    assert.deepEqual(created, { created: true, issueNumber: 8 });
    const posted = parsedBody(issuePosts(thrown.calls)[0]);
    assert.equal(Object.hasOwn(posted, "labels"), false);
    assertNoPrivate(posted, "issue");

    const rejected = githubFetch({ label: "exists", issue: "422-once", number: 9 });
    const retried = await emitAlert(
      { type: "cap_100", alertKey: "cap_100", now: JST_NOON, count: 2000, cap: 2000 },
      { sql: db.sql, fetchImpl: rejected.fetchImpl }
    );
    assert.deepEqual(retried, { created: true, issueNumber: 9 });
    const posts = issuePosts(rejected.calls);
    assert.equal(posts.length, 2);
    assert.deepEqual(parsedBody(posts[0]).labels, ["alert"]);
    assert.equal(Object.hasOwn(parsedBody(posts[1]), "labels"), false);
    assertNoPrivate(parsedBody(posts[1]), "retry");
  });

  test("the bearer compare accepts only the exact secret", () => {
    assert.equal(bearerTokenMatches("Bearer cron-test-secret", "cron-test-secret"), true);
    assert.equal(bearerTokenMatches("Bearer cron-test-secret-x", "cron-test-secret"), false);
    assert.equal(bearerTokenMatches("Bearer other-value-here", "cron-test-secret"), false);
    assert.equal(bearerTokenMatches("bearer cron-test-secret", "cron-test-secret"), false);
    assert.equal(bearerTokenMatches(null, "cron-test-secret"), false);
    assert.equal(bearerTokenMatches("Bearer cron-test-secret", ""), false);
    assert.equal(bearerTokenMatches("Bearer short", "cron-test-secret"), false);
    assert.doesNotThrow(() => bearerTokenMatches("Bearer short", "cron-test-secret"));
  });

  test("a forced test key is unique and the plain key is stable", () => {
    assert.equal(testAlertKey(false), "test_alert");
    const first = testAlertKey(true);
    const second = testAlertKey(true);
    assert.notEqual(first, second);
    assert.match(first, /^test_alert:[0-9a-f-]{36}$/);
    assert.match(second, /^test_alert:[0-9a-f-]{36}$/);
  });

  test("scheduling does not throw outside a request and still sends the alert", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "development";
    const db = createAlertDb();
    const github = githubFetch({ number: 4 });
    setAlertSql(db.sql);
    setAlertFetch(github.fetchImpl);

    assert.doesNotThrow(() =>
      scheduleCheckAlerts(
        privateInput({
          status: "error",
          errorCode: "exception",
          durationMs: 20000,
          now: JST_NOON
        })
      )
    );
    await flushScheduledAlerts();

    assert.equal(issuePosts(github.calls).length, 2);
    const bodies = issuePosts(github.calls).map((call) => parsedBody(call).body);
    assert.equal(bodies.some((body) => body.startsWith("type: check_error")), true);
    assert.equal(bodies.some((body) => body.startsWith("type: slow_check")), true);
    for (const body of bodies) assertNoPrivate(body, "scheduled body");
  });

  test("an invalid repository does not call GitHub", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.ALERT_GITHUB_REPO = "https://example.invalid/not-a-repo";
    console.error = () => {};
    const github = githubFetch();
    const db = createAlertDb();
    const result = await emitAlert(
      { type: "check_error", alertKey: "check_error", now: JST_NOON },
      { sql: db.sql, fetchImpl: github.fetchImpl }
    );
    assert.deepEqual(result, { created: false, skippedReason: "invalid_repo" });
    assert.equal(github.calls.length, 0);
    assert.equal(db.calls.length, 0);
  });

  test("the public result does not gain extra fields", () => {
    assert.deepEqual(alertResultJson({ created: true, issueNumber: 12, skippedReason: SECRET }), {
      created: true,
      issue_number: 12
    });
    assert.deepEqual(alertResultJson({ created: false, skippedReason: "duplicate", token: TOKEN }), {
      created: false,
      skipped_reason: "duplicate"
    });
    assert.deepEqual(alertResultJson({ created: false, skippedReason: SECRET }), { created: false });
  });
});
