import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ERRORS, HTTP_STATUS } from "../../src/config/errors.js";
import { resetDailyCheckCap, setDailyCheckSql } from "../../src/lib/dailyCheckCap.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);
register(new URL("../save-check-mock-hook.mjs", import.meta.url), import.meta.url);

process.env.GROQ_API_KEY_11 ||= "unit-test-key";

const { resetSavedChecks } = await import("../mocks/saveCheck.mjs");
const { POST } = await import("../../src/app/api/check/route.js");
const { flushScheduledAlerts, resetAlerts, setAlertFetch, setAlertSql } = await import(
  "../../src/lib/alerts.js"
);

const STUDENT = "STUDENT_TEXT_SENTINEL wrote a sentence yesterday.";
const TOPIC = "TOPIC_TEXT_SENTINEL";
const GROQ_BODY = "GROQ_RAW_ERROR_SENTINEL";
const TOKEN = "unit-test-github-token";

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalToken = process.env.ALERT_GITHUB_TOKEN;
const originalRepo = process.env.ALERT_GITHUB_REPO;
const originalCap = process.env.DAILY_CHECK_CAP;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalVercelEnv = process.env.VERCEL_ENV;

function restoreEnv(name, original) {
  if (original === undefined) delete process.env[name];
  else process.env[name] = original;
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function checkRequest(body) {
  return new Request("http://localhost/api/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function groqOk() {
  return jsonResponse(200, {
    model: "openai/gpt-oss-20b",
    choices: [{ message: { content: JSON.stringify({ mistakes: [] }) } }],
    usage: { prompt_tokens: 20, completion_tokens: 5 }
  });
}

function assertNoPrivate(value) {
  const encoded = typeof value === "string" ? value : JSON.stringify(value);
  assert.equal(encoded.includes(STUDENT), false);
  assert.equal(encoded.includes("STUDENT_TEXT_SENTINEL"), false);
  assert.equal(encoded.includes(TOPIC), false);
  assert.equal(encoded.includes(GROQ_BODY), false);
  assert.equal(encoded.includes(TOKEN), false);
}

function isGithubHost(url) {
  try {
    const host = new URL(String(url)).hostname;
    return host === "github.com" || host.endsWith(".github.com");
  } catch {
    return false;
  }
}

function holdGithub() {
  const calls = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  setAlertFetch(async (url, init) => {
    calls.push({ url: String(url), init });
    await gate;
    if (String(url).endsWith("/labels")) return new Response("{}", { status: 201 });
    return new Response(JSON.stringify({ number: 7 }), { status: 201 });
  });
  return {
    calls,
    release,
    issues() {
      return calls
        .filter((call) => call.url.endsWith("/issues"))
        .map((call) => JSON.parse(call.init.body));
    }
  };
}

describe("POST /api/check alerts stay off the student response", { concurrency: 1 }, () => {
  afterEach(async () => {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    restoreEnv("ALERT_GITHUB_TOKEN", originalToken);
    restoreEnv("ALERT_GITHUB_REPO", originalRepo);
    restoreEnv("DAILY_CHECK_CAP", originalCap);
    restoreEnv("DATABASE_URL", originalDatabaseUrl);
    restoreEnv("VERCEL_ENV", originalVercelEnv);
    resetDailyCheckCap();
    resetAlerts();
    resetSavedChecks();
  });

  test("an error check keeps its response when no alert token is set", async () => {
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    const info = [];
    const urls = [];
    console.info = (...args) => {
      info.push(args.join(" "));
    };
    console.error = () => {};
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return jsonResponse(500, { error: { message: GROQ_BODY } });
    };

    const response = await POST(checkRequest({ text: STUDENT }));
    const body = await response.json();
    await flushScheduledAlerts();

    assert.equal(response.status, HTTP_STATUS.SERVER_ERROR);
    assert.deepEqual(body, { error: ERRORS.SERVER_ERROR });
    assertNoPrivate(body);
    assert.equal(urls.some((url) => isGithubHost(url)), false);
    assert.equal(info.length, 1);
    assert.equal(info[0], "ALERT_GITHUB_TOKEN is unset; skipping alert");
    assertNoPrivate(info);
  });

  test("a short test answer is not reported as a check error", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    delete process.env.DATABASE_URL;
    const keys = [];
    setAlertSql(async (_strings, ...values) => {
      keys.push(values[0]);
      return [{ alert_key: values[0] }];
    });
    const github = holdGithub();
    globalThis.fetch = async () => groqOk();

    const response = await POST(
      checkRequest({ text: "Too short.", mode: "test", topicText: "My topic" })
    );
    const body = await response.json();
    await flushScheduledAlerts();

    assert.equal(response.status, HTTP_STATUS.OK);
    assert.equal(body.feedback.status, "ok");
    assert.equal(body.feedback.unscored, true);
    assert.equal(body.feedback.overallScore, null);
    assert.ok(Array.isArray(body.feedback.mistakes));
    assert.deepEqual(keys, []);
    assert.equal(github.calls.length, 0);
    github.release();
  });

  test("the daily cap alert does not delay the check response", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.DAILY_CHECK_CAP = "10";
    process.env.VERCEL_ENV = "preview";
    delete process.env.DATABASE_URL;
    delete process.env.ALERT_GITHUB_REPO;
    console.error = () => {};
    console.info = () => {};
    setDailyCheckSql(async () => [{ count: 8 }]);
    const dbCalls = [];
    setAlertSql(async (strings, ...values) => {
      const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
      dbCalls.push({ text, values });
      if (text.startsWith("insert")) return [{ alert_key: values[0] }];
      return [];
    });
    const github = holdGithub();
    globalThis.fetch = async (url) => {
      assert.equal(isGithubHost(url), false);
      return groqOk();
    };

    let response;
    try {
      response = await Promise.race([
        POST(checkRequest({ text: STUDENT, topicText: TOPIC })),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error("student response waited for the alert")), 1000);
        })
      ]);
      const body = await response.json();
      assert.equal(response.status, HTTP_STATUS.OK);
      assert.equal(typeof body.submissionId, "string");
      assert.equal(Array.isArray(body.feedback.mistakes), true);
      assert.equal(Object.hasOwn(body, "created"), false);
      assert.equal(Object.hasOwn(body, "issue_number"), false);
    } finally {
      github.release();
      await flushScheduledAlerts();
    }

    const issues = github.issues();
    assert.equal(issues.length, 1);
    assert.match(issues[0].title, /^\[alert\] cap_80 on \d{4}-\d{2}-\d{2} \(preview\)$/);
    assert.match(issues[0].body, /type: cap_80/);
    assert.match(issues[0].body, /count: 8/);
    assert.match(issues[0].body, /cap: 10/);
    assert.deepEqual(issues[0].labels, ["alert"]);
    assertNoPrivate(issues[0]);
    assert.equal(dbCalls.some((call) => call.text.includes("alert_events")), true);
    assert.equal(issues[0].body.includes("prompt_tokens"), false);
  });

  test("a Groq spend-limit block alerts without changing the Japanese message", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "production";
    delete process.env.DATABASE_URL;
    console.error = () => {};
    console.info = () => {};
    setAlertSql(async (strings, ...values) => {
      const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
      if (text.startsWith("insert")) return [{ alert_key: values[0] }];
      return [];
    });
    const github = holdGithub();
    globalThis.fetch = async () =>
      jsonResponse(400, {
        error: { message: `Organisation spend limit ${GROQ_BODY}`, code: "blocked_api_access" }
      });

    let response;
    try {
      response = await Promise.race([
        POST(checkRequest({ text: STUDENT, topicText: TOPIC })),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error("student response waited for the alert")), 1000);
        })
      ]);
      const body = await response.json();
      assert.equal(response.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
      assert.deepEqual(body, { error: ERRORS.SPEND_LIMIT_REACHED });
      assertNoPrivate(body);
    } finally {
      github.release();
      await flushScheduledAlerts();
    }

    const issues = github.issues();
    const types = issues.map((issue) => issue.body.split("\n")[0]);
    assert.deepEqual(types.sort(), ["type: check_error", "type: groq_blocked"]);
    for (const issue of issues) {
      assert.match(issue.body, /error_code: blocked_api_access/);
      assert.match(issue.title, /\(production\)$/);
      assertNoPrivate(issue);
    }
  });
});
