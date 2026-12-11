import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { HTTP_STATUS } from "../../src/config/errors.js";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

const { GET } = await import("../../src/app/api/alerts/digest/route.js");
const { resetDigest, setDigestClock, setDigestSql } = await import("../../src/lib/alertDigest.js");
const { resetAlerts, setAlertFetch } = await import("../../src/lib/alerts.js");

const CRON = "cron-test-secret";
const TOKEN = "unit-test-github-token";
const STUDENT = "STUDENT_TEXT_SENTINEL";

const originalCron = process.env.CRON_SECRET;
const originalToken = process.env.ALERT_GITHUB_TOKEN;
const originalRepo = process.env.ALERT_GITHUB_REPO;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalVercelEnv = process.env.VERCEL_ENV;
const originalCap = process.env.DAILY_CHECK_CAP;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;

function restoreEnv(name, original) {
  if (original === undefined) delete process.env[name];
  else process.env[name] = original;
}

function request(url, authorization) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return new Request(url, { method: "GET", headers });
}

function assertNoSecrets(value) {
  const encoded = typeof value === "string" ? value : JSON.stringify(value);
  assert.equal(encoded.includes(CRON), false);
  assert.equal(encoded.includes(TOKEN), false);
  assert.equal(encoded.includes(STUDENT), false);
}

function createDigestDb(checksRow = { checks: 0, errors: 0 }) {
  const calls = [];
  const rows = new Set();
  const sql = async (strings, ...values) => {
    const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    calls.push({ text, values: [...values] });
    if (text.includes("from public.checks")) return [checksRow];
    if (text.includes("daily_check_counts")) return [{ reserved: 0 }];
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

describe("GET /api/alerts/digest", { concurrency: 1 }, () => {
  afterEach(() => {
    restoreEnv("CRON_SECRET", originalCron);
    restoreEnv("ALERT_GITHUB_TOKEN", originalToken);
    restoreEnv("ALERT_GITHUB_REPO", originalRepo);
    restoreEnv("DATABASE_URL", originalDatabaseUrl);
    restoreEnv("VERCEL_ENV", originalVercelEnv);
    restoreEnv("DAILY_CHECK_CAP", originalCap);
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    resetDigest();
    resetAlerts();
  });

  test("a missing cron secret is 503 and a wrong bearer is 401", async () => {
    delete process.env.CRON_SECRET;
    delete process.env.DATABASE_URL;
    const db = createDigestDb();
    setDigestSql(db.sql);
    const github = [];
    setAlertFetch(async () => {
      github.push("called");
      throw new Error(`github ${CRON} ${TOKEN}`);
    });

    const missing = await GET(request("http://localhost/api/alerts/digest", `Bearer ${CRON}`));
    assert.equal(missing.status, HTTP_STATUS.SERVICE_UNAVAILABLE);
    assert.deepEqual(await missing.json(), {
      posted: false,
      reason: "missing_cron_secret"
    });

    process.env.CRON_SECRET = "   ";
    const blank = await GET(request("http://localhost/api/alerts/digest", `Bearer ${CRON}`));
    assert.equal(blank.status, HTTP_STATUS.SERVICE_UNAVAILABLE);

    process.env.CRON_SECRET = CRON;
    const cases = [
      request("http://localhost/api/alerts/digest"),
      request("http://localhost/api/alerts/digest", "Bearer wrong-secret"),
      request("http://localhost/api/alerts/digest", "Bearer short"),
      request("http://localhost/api/alerts/digest", `bearer ${CRON}`),
      request("http://localhost/api/alerts/digest?force=1", `Bearer ${CRON}x`)
    ];
    for (const req of cases) {
      const response = await GET(req);
      const body = await response.json();
      assert.equal(response.status, HTTP_STATUS.UNAUTHORIZED);
      assert.deepEqual(body, { posted: false, reason: "unauthorized" });
      assertNoSecrets(body);
    }
    assert.equal(db.calls.length, 0);
    assert.equal(github.length, 0);
  });

  test("the default day follows midnight in Japan and an explicit day is used", async () => {
    process.env.CRON_SECRET = CRON;
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    console.info = () => {};
    const db = createDigestDb({ checks: 1, errors: 0, max_duration_ms: 10 });
    setDigestSql(db.sql);
    setAlertFetch(async () => {
      throw new Error("github should not be called");
    });

    setDigestClock(new Date("2026-11-30T14:59:59.000Z"));
    const before = await GET(request("http://localhost/api/alerts/digest", `Bearer ${CRON}`));
    const beforeBody = await before.json();
    assert.equal(before.status, HTTP_STATUS.OK);
    assert.equal(beforeBody.posted, false);
    assert.equal(beforeBody.reason, "healthy");
    assert.equal(beforeBody.day, "2026-11-29");
    assert.equal(db.calls[0].values[0], "2026-11-29");

    setDigestClock(new Date("2026-11-30T15:00:00.000Z"));
    const after = await GET(request("http://localhost/api/alerts/digest", `Bearer ${CRON}`));
    const afterBody = await after.json();
    assert.equal(afterBody.day, "2026-11-30");
    assert.equal(afterBody.reason, "healthy");
    assert.equal(db.calls[3].values[0], "2026-11-30");

    const chosen = await GET(
      request("http://localhost/api/alerts/digest?day=2026-01-15", `Bearer ${CRON}`)
    );
    const chosenBody = await chosen.json();
    assert.equal(chosenBody.day, "2026-01-15");
    assert.equal(chosenBody.reason, "healthy");
    assert.equal(db.calls[6].values[0], "2026-01-15");
    assertNoSecrets(beforeBody);
    assertNoSecrets(afterBody);
    assertNoSecrets(chosenBody);

    const invalid = await GET(
      request(`http://localhost/api/alerts/digest?day=${CRON}`, `Bearer ${CRON}`)
    );
    const invalidBody = await invalid.json();
    assert.equal(invalid.status, HTTP_STATUS.BAD_REQUEST);
    assert.deepEqual(invalidBody, { posted: false, reason: "invalid_day" });
    assertNoSecrets(invalidBody);
    assert.equal(db.calls.length, 9);
  });

  test("force posts when healthy, a duplicate does not, and GitHub failure does not throw", async () => {
    process.env.CRON_SECRET = CRON;
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "preview";
    delete process.env.DATABASE_URL;
    delete process.env.ALERT_GITHUB_REPO;
    console.error = () => {};
    console.info = () => {};
    setDigestClock(new Date("2026-11-30T03:00:00.000Z"));
    const checksRow = {
      checks: 1,
      practice: 1,
      test: 0,
      errors: 0,
      fallback: 0,
      max_duration_ms: 10,
      student_text: STUDENT
    };
    const db = createDigestDb(checksRow);
    setDigestSql(db.sql);
    let issueMode = "ok";
    setAlertFetch(async (url) => {
      if (String(url).endsWith("/labels")) return new Response("{}", { status: 201 });
      if (issueMode === "throw") throw new Error(`github down ${TOKEN} ${STUDENT}`);
      return new Response(JSON.stringify({ number: 18, body: STUDENT }), { status: 201 });
    });

    const forced = await GET(
      request("http://localhost/api/alerts/digest?force=1", `Bearer ${CRON}`)
    );
    const forcedBody = await forced.json();
    assert.equal(forced.status, HTTP_STATUS.OK);
    assert.equal(forcedBody.posted, true);
    assert.equal(forcedBody.forced, true);
    assert.equal(forcedBody.day, "2026-11-29");
    assert.deepEqual(forcedBody.conditions, []);
    assert.equal(forcedBody.issue_number, 18);
    assert.equal(forcedBody.stats.checks, 1);
    assertNoSecrets(forcedBody);

    const inserts = db.calls.filter((call) => call.text.startsWith("insert"));
    assert.match(inserts[0].values[0], /^digest:[0-9a-f-]{36}$/);
    assert.equal(inserts[0].values[1], "2026-11-29");
    for (const call of db.calls.filter((call) => call.text.startsWith("select"))) {
      assert.equal(call.text.includes("student_text"), false);
      assert.equal(call.text.includes("topic_text"), false);
      assert.equal(call.text.includes("feedback"), false);
    }

    issueMode = "throw";
    checksRow.errors = 1;
    let failed;
    await assert.doesNotReject(async () => {
      failed = await GET(
        request("http://localhost/api/alerts/digest?day=2026-11-20", `Bearer ${CRON}`)
      );
    });
    const failedBody = await failed.json();
    assert.equal(failed.status, HTTP_STATUS.OK);
    assert.deepEqual(
      { posted: failedBody.posted, reason: failedBody.reason, day: failedBody.day },
      { posted: false, reason: "github_error", day: "2026-11-20" }
    );
    assertNoSecrets(failedBody);

    const duplicate = await GET(
      request("http://localhost/api/alerts/digest?day=2026-11-20", `Bearer ${CRON}`)
    );
    const duplicateBody = await duplicate.json();
    assert.equal(duplicate.status, HTTP_STATUS.OK);
    assert.equal(duplicateBody.posted, false);
    assert.equal(duplicateBody.reason, "duplicate");
    assertNoSecrets(duplicateBody);
  });
});
