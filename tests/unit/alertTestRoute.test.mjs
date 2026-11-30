import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { HTTP_STATUS } from "../../src/config/errors.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

const { GET, POST } = await import("../../src/app/api/alerts/test/route.js");
const { resetAlerts, setAlertFetch, setAlertSql } = await import("../../src/lib/alerts.js");

const CRON = "cron-test-secret";
const TOKEN = "unit-test-github-token";

const originalCron = process.env.CRON_SECRET;
const originalToken = process.env.ALERT_GITHUB_TOKEN;
const originalRepo = process.env.ALERT_GITHUB_REPO;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalVercelEnv = process.env.VERCEL_ENV;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;

function restoreEnv(name, original) {
  if (original === undefined) delete process.env[name];
  else process.env[name] = original;
}

function request(method, url, authorization) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return new Request(url, { method, headers });
}

function assertNoSecrets(value) {
  const encoded = typeof value === "string" ? value : JSON.stringify(value);
  assert.equal(encoded.includes(CRON), false);
  assert.equal(encoded.includes(TOKEN), false);
}

function createAlertDb() {
  const rows = new Set();
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    calls.push({ text, values: [...values] });
    if (text.startsWith("insert")) {
      const key = `${values[0]}|${values[1]}`;
      if (rows.has(key)) return [];
      rows.add(key);
      return [{ alert_key: values[0] }];
    }
    return [];
  };
  return { sql, calls };
}

describe("GET and POST /api/alerts/test", { concurrency: 1 }, () => {
  afterEach(() => {
    restoreEnv("CRON_SECRET", originalCron);
    restoreEnv("ALERT_GITHUB_TOKEN", originalToken);
    restoreEnv("ALERT_GITHUB_REPO", originalRepo);
    restoreEnv("DATABASE_URL", originalDatabaseUrl);
    restoreEnv("VERCEL_ENV", originalVercelEnv);
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    resetAlerts();
  });

  test("a missing cron secret is 503 and a wrong bearer is 401", async () => {
    delete process.env.CRON_SECRET;
    delete process.env.DATABASE_URL;
    const github = [];
    setAlertFetch(async (url) => {
      github.push(String(url));
      throw new Error("github should not be called");
    });

    const missing = await POST(request("POST", "http://localhost/api/alerts/test", `Bearer ${CRON}`));
    const missingBody = await missing.json();
    assert.equal(missing.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(missingBody, { created: false, skipped_reason: "missing_cron_secret" });
    assertNoSecrets(missingBody);

    process.env.CRON_SECRET = "   ";
    const blank = await GET(request("GET", "http://localhost/api/alerts/test", `Bearer ${CRON}`));
    assert.equal(blank.status, HTTP_STATUS.SERVICE_UNAVAILABLE);

    process.env.CRON_SECRET = CRON;
    const cases = [
      request("POST", "http://localhost/api/alerts/test"),
      request("POST", "http://localhost/api/alerts/test", "Bearer wrong-secret"),
      request("POST", "http://localhost/api/alerts/test", "Bearer short"),
      request("GET", "http://localhost/api/alerts/test", `bearer ${CRON}`),
      request("POST", "http://localhost/api/alerts/test?force=1", `Bearer ${CRON}x`)
    ];
    for (const req of cases) {
      const response = req.method === "GET" ? await GET(req) : await POST(req);
      const body = await response.json();
      assert.equal(response.status, HTTP_STATUS.UNAUTHORIZED);
      assert.deepEqual(body, { created: false, skipped_reason: "unauthorized" });
      assertNoSecrets(body);
    }
    assert.equal(github.length, 0);
  });

  test("the right bearer uses the test alert path and does not echo secrets", async () => {
    process.env.CRON_SECRET = CRON;
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    const info = [];
    console.info = (...args) => {
      info.push(args.join(" "));
    };
    const db = createAlertDb();
    setAlertSql(db.sql);

    const posted = await POST(request("POST", "http://localhost/api/alerts/test", `Bearer ${CRON}`));
    const got = await GET(request("GET", "http://localhost/api/alerts/test", `Bearer ${CRON}`));
    const postedBody = await posted.json();
    const gotBody = await got.json();

    assert.equal(posted.status, HTTP_STATUS.OK);
    assert.equal(got.status, HTTP_STATUS.OK);
    assert.deepEqual(postedBody, { created: false, skipped_reason: "missing_token" });
    assert.deepEqual(gotBody, { created: false, skipped_reason: "missing_token" });
    assert.equal(db.calls.length, 0);
    assert.deepEqual(info, [
      "ALERT_GITHUB_TOKEN is unset; skipping alert",
      "ALERT_GITHUB_TOKEN is unset; skipping alert"
    ]);
    assertNoSecrets(postedBody);
    assertNoSecrets(gotBody);
    assertNoSecrets(info);
  });

  test("a second call on the same day does not open another issue unless force=1", async () => {
    process.env.CRON_SECRET = CRON;
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "preview";
    delete process.env.DATABASE_URL;
    delete process.env.ALERT_GITHUB_REPO;
    console.error = () => {};
    console.info = () => {};
    const db = createAlertDb();
    setAlertSql(db.sql);
    const github = [];
    setAlertFetch(async (url, init) => {
      github.push({ url: String(url), init });
      if (String(url).endsWith("/labels")) return new Response("{}", { status: 201 });
      return new Response(JSON.stringify({ number: 33 }), { status: 201 });
    });

    const first = await POST(request("POST", "http://localhost/api/alerts/test", `Bearer ${CRON}`));
    const second = await POST(request("POST", "http://localhost/api/alerts/test", `Bearer ${CRON}`));
    const forced = await GET(
      request("GET", "http://localhost/api/alerts/test?force=1", `Bearer ${CRON}`)
    );
    const firstBody = await first.json();
    const secondBody = await second.json();
    const forcedBody = await forced.json();

    assert.equal(first.status, HTTP_STATUS.OK);
    assert.deepEqual(firstBody, { created: true, issue_number: 33 });
    assert.deepEqual(secondBody, { created: false, skipped_reason: "duplicate" });
    assert.deepEqual(forcedBody, { created: true, issue_number: 33 });
    assert.deepEqual(Object.keys(firstBody).sort(), ["created", "issue_number"]);
    assert.deepEqual(Object.keys(secondBody).sort(), ["created", "skipped_reason"]);

    const inserts = db.calls.filter((call) => call.text.startsWith("insert"));
    assert.equal(inserts.length, 3);
    assert.equal(inserts[0].values[0], "test_alert");
    assert.equal(inserts[1].values[0], "test_alert");
    assert.match(inserts[2].values[0], /^test_alert:[0-9a-f-]{36}$/);
    assert.notEqual(inserts[2].values[0], "test_alert");

    const issues = github.filter((call) => call.url.endsWith("/issues"));
    assert.equal(issues.length, 2);
    for (const call of issues) {
      const payload = JSON.parse(call.init.body);
      assert.match(payload.title, /^\[alert\] test_alert on \d{4}-\d{2}-\d{2} \(preview\)$/);
      assert.match(payload.body, /^type: test_alert/);
      assertNoSecrets(payload);
    }
    assertNoSecrets(firstBody);
    assertNoSecrets(secondBody);
    assertNoSecrets(forcedBody);
  });
});
