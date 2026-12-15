import { register } from "node:module";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

const {
  DIGEST_COST_BASIS,
  DIGEST_THRESHOLDS,
  buildDigestIssueBody,
  buildDigestIssueTitle,
  digestResultJson,
  estimateDigestCostUsd,
  evaluateDigestConditions,
  isDigestDay,
  jstYesterday,
  loadDigestStats,
  resetDigest,
  runDailyDigest,
  setDigestSql
} = await import("../../src/lib/alertDigest.js");

const { GITHUB_TIMEOUT_MS, SLOW_CHECK_MS, resetAlerts, setAlertFetch } = await import(
  "../../src/lib/alerts.js"
);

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
  CRON,
  TOKEN
];

const JST_NOON = new Date("2026-11-30T03:00:00.000Z");
const BEFORE_JST_MIDNIGHT = new Date("2026-11-30T14:59:59.000Z");
const AT_JST_MIDNIGHT = new Date("2026-11-30T15:00:00.000Z");

const originalToken = process.env.ALERT_GITHUB_TOKEN;
const originalRepo = process.env.ALERT_GITHUB_REPO;
const originalEnv = process.env.VERCEL_ENV;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalCap = process.env.DAILY_CHECK_CAP;
const originalConsoleError = console.error;
const originalConsoleInfo = console.info;
const originalTimeout = AbortSignal.timeout;

function restoreEnv(name, original) {
  if (original === undefined) delete process.env[name];
  else process.env[name] = original;
}

function assertNoPrivate(value, label) {
  const encoded = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of PRIVATE_VALUES) {
    assert.equal(encoded.includes(secret), false, `${label} leaked ${secret}`);
  }
}

function baseStats(overrides = {}) {
  return {
    checks: 100,
    practice: 80,
    test: 20,
    errors: 0,
    too_short: 0,
    fallback: 0,
    checks_with_metrics: 100,
    median_duration_ms: 400.5,
    max_duration_ms: 19999,
    p95_duration_ms: 1500,
    prompt_tokens: 0,
    completion_tokens: 0,
    reserved: 90,
    cap: 2000,
    ...overrides
  };
}

function createDigestDb({
  checksRow = {},
  contentTokensRow = {},
  reserved = 0,
  failChecks = null,
  failContentTokens = null,
  failReserved = null,
  failInsert = null
} = {}) {
  const calls = [];
  const rows = new Map();
  const sql = async (strings, ...values) => {
    const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    calls.push({ text, values: [...values] });
    if (text.startsWith("select") && text.includes("content_prompt_tokens")) {
      if (failContentTokens) throw failContentTokens;
      return [contentTokensRow];
    }
    if (text.startsWith("select") && text.includes("from public.checks")) {
      if (failChecks) throw failChecks;
      return [checksRow];
    }
    if (text.startsWith("select") && text.includes("daily_check_counts")) {
      if (failReserved) throw failReserved;
      if (reserved == null) return [];
      return [{ reserved }];
    }
    if (text.startsWith("insert")) {
      if (failInsert) throw failInsert;
      const key = `${values[0]}|${values[1]}`;
      if (rows.has(key)) return [];
      rows.set(key, true);
      return [{ alert_key: values[0] }];
    }
    if (text.startsWith("update")) return [];
    throw new Error(`unexpected sql: ${text}`);
  };
  return { sql, calls, rows };
}

function githubFetch({ issue = "created", number = 41 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/labels")) return new Response("{}", { status: 201 });
    if (issue === "throw") throw new Error(`issue failed ${SECRET} ${STUDENT}`);
    if (issue === "500") {
      return new Response(JSON.stringify({ message: SECRET, body: STUDENT }), { status: 500 });
    }
    return new Response(JSON.stringify({ number, html_url: `https://example.invalid/${SECRET}` }), {
      status: 201
    });
  };
  return { fetchImpl, calls };
}

function assertReadOnly(calls) {
  const selects = calls.filter((call) => call.text.startsWith("select"));
  assert.equal(selects.length >= 1, true);
  for (const call of selects) {
    assert.equal(call.text.includes("student_text"), false);
    assert.equal(call.text.includes("topic_text"), false);
    assert.equal(call.text.includes("feedback"), false);
    assert.equal(/\bselect\s+\*/.test(call.text), false);
    assert.equal(/\b(insert|update|delete|truncate)\b/.test(call.text), false);
  }
}

describe("daily digest", { concurrency: 1 }, () => {
  afterEach(() => {
    restoreEnv("ALERT_GITHUB_TOKEN", originalToken);
    restoreEnv("ALERT_GITHUB_REPO", originalRepo);
    restoreEnv("VERCEL_ENV", originalEnv);
    restoreEnv("DATABASE_URL", originalDatabaseUrl);
    restoreEnv("DAILY_CHECK_CAP", originalCap);
    console.error = originalConsoleError;
    console.info = originalConsoleInfo;
    AbortSignal.timeout = originalTimeout;
    resetDigest();
    resetAlerts();
  });

  test("yesterday in Asia/Tokyo changes at midnight, including the new year and leap day", () => {
    assert.equal(jstYesterday(BEFORE_JST_MIDNIGHT), "2026-11-29");
    assert.equal(jstYesterday(AT_JST_MIDNIGHT), "2026-11-30");
    assert.equal(jstYesterday(new Date("2026-11-30T15:00:01.000Z")), "2026-11-30");
    assert.equal(jstYesterday(new Date("2025-12-31T15:00:00.000Z")), "2025-12-31");
    assert.equal(jstYesterday(new Date("2026-12-31T14:59:59.000Z")), "2026-12-30");
    assert.equal(jstYesterday(new Date("2024-02-29T15:00:00.000Z")), "2024-02-29");
    assert.equal(jstYesterday(new Date("2025-02-28T15:00:00.000Z")), "2025-02-28");
    assert.equal(isDigestDay("2024-02-29"), true);
    assert.equal(isDigestDay("2025-02-29"), false);
    assert.equal(isDigestDay("2026-02-31"), false);
    assert.equal(isDigestDay("2026-11-29"), true);
    assert.equal(isDigestDay("2026-1-01"), false);
    assert.equal(isDigestDay(`2026-11-29 ${STUDENT}`), false);
  });

  test("the cron schedule is once a day, which the Hobby plan allows", () => {
    const config = JSON.parse(
      readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")
    );
    assert.equal(config.buildCommand, "npm run build");
    assert.equal(config.outputDirectory, ".next");
    assert.equal(config.framework, "nextjs");
    assert.deepEqual(config.crons, [{ path: "/api/alerts/digest", schedule: "0 23 * * *" }]);
    const [minute, hour, dayOfMonth, month, dayOfWeek] = config.crons[0].schedule.split(" ");
    assert.equal(minute, "0");
    assert.equal(hour, "23");
    assert.equal(dayOfMonth, "*");
    assert.equal(month, "*");
    assert.equal(dayOfWeek, "*");
  });

  test("cost is an estimate at the published token rates", () => {
    assert.equal(estimateDigestCostUsd(1000000n, 0n), "0.075000");
    assert.equal(estimateDigestCostUsd(0n, 1000000n), "0.300000");
    assert.equal(estimateDigestCostUsd(1000000n, 500000n), "0.225000");
    assert.equal(estimateDigestCostUsd(1n, 0n), "0.000000");
    assert.equal(estimateDigestCostUsd(6n, 0n), "0.000000");
    assert.equal(estimateDigestCostUsd(7n, 0n), "0.000001");
    assert.equal(DIGEST_COST_BASIS, "estimate");
  });

  test("each threshold trips on its boundary and not one step below", () => {
    assert.equal(DIGEST_THRESHOLDS.slowDurationMs, SLOW_CHECK_MS);
    assert.equal(DIGEST_THRESHOLDS.errorsAtLeast, 1);
    assert.equal(DIGEST_THRESHOLDS.fallbackAtLeast, 1);
    assert.equal(DIGEST_THRESHOLDS.gapCountGreaterThan, 5);

    assert.deepEqual(evaluateDigestConditions(baseStats()), []);
    assert.deepEqual(evaluateDigestConditions(baseStats({ errors: 0 })), []);
    assert.deepEqual(evaluateDigestConditions(baseStats({ errors: 1 })), ["errors"]);
    assert.deepEqual(evaluateDigestConditions(baseStats({ fallback: 0 })), []);
    assert.deepEqual(evaluateDigestConditions(baseStats({ fallback: 1 })), ["fallback"]);
    assert.deepEqual(evaluateDigestConditions(baseStats({ max_duration_ms: null })), []);
    assert.deepEqual(evaluateDigestConditions(baseStats({ max_duration_ms: 19999 })), []);
    assert.deepEqual(evaluateDigestConditions(baseStats({ max_duration_ms: 20000 })), ["slow_check"]);
    assert.deepEqual(evaluateDigestConditions(baseStats({ max_duration_ms: 20001 })), ["slow_check"]);

    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 1599, reserved: 1599, cap: 2000 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 1600, reserved: 1600, cap: 2000 })),
      ["cap_80"]
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 7, reserved: 7, cap: 10 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 8, reserved: 8, cap: 10 })),
      ["cap_80"]
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 1, reserved: 1, cap: 1 })),
      ["cap_80"]
    );

    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 100, reserved: 110, cap: 2000 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 100, reserved: 111, cap: 2000 })),
      ["reservation_gap"]
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 50, reserved: 55, cap: 2000 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 50, reserved: 56, cap: 2000 })),
      ["reservation_gap"]
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 60, reserved: 66, cap: 2000 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 59, reserved: 65, cap: 2000 })),
      ["reservation_gap"]
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 0, reserved: 5, cap: 2000 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 0, reserved: 6, cap: 2000 })),
      ["reservation_gap"]
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({ checks: 10, reserved: 12, cap: 2000 })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({
        checks: 100,
        reserved: 150,
        content_eval_count: 50,
        cap: 2000
      })),
      []
    );
    assert.deepEqual(
      evaluateDigestConditions(baseStats({
        checks: 100,
        reserved: 161,
        content_eval_count: 50,
        cap: 2000
      })),
      ["reservation_gap"]
    );
    assert.deepEqual(evaluateDigestConditions(baseStats({ reserved: null, errors: 0 })), []);

    assert.deepEqual(
      evaluateDigestConditions(
        baseStats({
          checks: 100,
          errors: 1,
          fallback: 1,
          max_duration_ms: 20000,
          reserved: 1600,
          cap: 2000
        })
      ),
      ["errors", "fallback", "slow_check", "cap_80", "reservation_gap"]
    );
  });

  test("the issue body is an allowlist and the title uses the stats day", () => {
    const stats = baseStats({
      checks: 12,
      practice: 9,
      test: 3,
      errors: 2,
      too_short: 1,
      fallback: 0,
      checks_with_metrics: 11,
      median_duration_ms: 800.5,
      max_duration_ms: 21000,
      p95_duration_ms: 15000,
      prompt_tokens: 1000000,
      completion_tokens: 500000,
      reserved: 1600,
      cap: 2000
    });
    const body = buildDigestIssueBody({
      day: "2026-11-29",
      now: AT_JST_MIDNIGHT,
      environment: "production",
      conditions: ["errors", "slow_check", STUDENT],
      stats,
      student_text: STUDENT,
      topic_text: TOPIC,
      feedback: FEEDBACK,
      secret: SECRET
    });
    assert.equal(
      body,
      [
        "kind: digest",
        "day: 2026-11-29",
        "time_jst: 2026-12-01T00:00:00+09:00",
        "environment: production",
        "conditions: errors, slow_check",
        "checks: 12",
        "practice: 9",
        "test: 3",
        "errors: 2",
        "too_short: 1",
        "fallback: 0",
        "checks_with_metrics: 11",
        "median_duration_ms: 800.5",
        "max_duration_ms: 21000",
        "p95_duration_ms: 15000.0",
        "prompt_tokens: 1000000",
        "completion_tokens: 500000",
        "estimated_cost_usd: 0.225000",
        "cost_basis: estimate",
        "reserved: 1600",
        "content_eval_count: 0",
        "cap: 2000",
        "reservation_excess: 1588"
      ].join("\n")
    );
    assert.equal(
      buildDigestIssueTitle({ day: "2026-11-29", environment: "preview" }),
      "[digest] 2026-11-29 (preview)"
    );
    assert.equal(
      buildDigestIssueTitle({ day: "2026-11-29", environment: `production ${STUDENT}` }),
      "[digest] 2026-11-29 (unknown)"
    );
    assertNoPrivate(body, "body");

    const poisoned = buildDigestIssueBody({
      day: STUDENT,
      environment: DATABASE,
      now: JST_NOON,
      force: STUDENT,
      conditions: [STUDENT, "not-a-condition"],
      stats: {
        ...baseStats(),
        student_text: STUDENT,
        topic_text: TOPIC,
        feedback: FEEDBACK,
        median_duration_ms: STUDENT,
        max_duration_ms: SECRET,
        p95_duration_ms: TOPIC,
        prompt_tokens: REQUEST_BODY,
        completion_tokens: GROQ_BODY,
        errors: IP,
        reserved: NAME
      }
    });
    assertNoPrivate(poisoned, "poisoned body");
    assert.match(poisoned, /day: unknown/);
    assert.match(poisoned, /environment: unknown/);
    assert.match(poisoned, /conditions: none/);
    assert.equal(poisoned.includes("force:"), false);
  });

  test("a healthy day does not post, insert, or call GitHub", async () => {
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    delete process.env.DAILY_CHECK_CAP;
    const info = [];
    console.info = (...args) => {
      info.push(args.join(" "));
    };
    const db = createDigestDb({
      checksRow: {
        checks: 4,
        practice: 3,
        test: 1,
        errors: 0,
        too_short: 1,
        fallback: 0,
        checks_with_metrics: 3,
        max_duration_ms: 19999,
        median_duration_ms: "80.5",
        p95_duration_ms: "90.0",
        prompt_tokens: "1000",
        completion_tokens: 250,
        student_text: STUDENT,
        topic_text: TOPIC,
        feedback: FEEDBACK
      },
      reserved: 2
    });
    setDigestSql(db.sql);
    setAlertFetch(async () => {
      throw new Error(`github should not be called ${SECRET}`);
    });

    const result = await runDailyDigest({ now: JST_NOON });
    const json = digestResultJson(result);

    assert.equal(result.posted, false);
    assert.equal(result.reason, "healthy");
    assert.equal(result.day, "2026-11-29");
    assert.deepEqual(json, {
      posted: false,
      reason: "healthy",
      day: "2026-11-29",
      conditions: [],
      stats: {
        checks: 4,
        practice: 3,
        test: 1,
        errors: 0,
        too_short: 1,
        fallback: 0,
        checks_with_metrics: 3,
        median_duration_ms: 80.5,
        max_duration_ms: 19999,
        p95_duration_ms: 90,
        prompt_tokens: 1000,
        completion_tokens: 250,
        estimated_cost_usd: "0.000150",
        cost_basis: "estimate",
        reserved: 2,
        content_eval_count: 0,
        cap: 2000,
        reservation_excess: -2
      }
    });
    assert.equal(db.calls.some((call) => call.text.startsWith("insert")), false);
    assert.equal(info.length, 0);
    assertReadOnly(db.calls);
    assert.match(db.calls[0].text, /percentile_cont\(0\.5\)/);
    assert.match(db.calls[0].text, /percentile_cont\(0\.95\)/);
    assert.match(db.calls[0].text, /max\(duration_ms\)/);
    assert.match(db.calls[0].text, /used_fallback is true/);
    assert.match(db.calls[0].text, /status = 'error'/);
    assert.match(db.calls[0].text, /status = 'too_short'/);
    assert.match(db.calls[0].text, /asia\/tokyo/);
    assert.equal(db.calls[0].text.includes("2026-11-29"), false);
    assert.equal(db.calls[0].values[0], "2026-11-29");
    assert.equal(db.calls[1].values[0], "2026-11-29");
    assertNoPrivate(json, "healthy json");
  });

  test("the default day is yesterday on both sides of midnight in Japan", async () => {
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    const before = createDigestDb({ checksRow: { checks: 1, errors: 0 }, reserved: 0 });
    setDigestSql(before.sql);
    const beforeResult = await runDailyDigest({ now: BEFORE_JST_MIDNIGHT });
    assert.equal(beforeResult.day, "2026-11-29");
    assert.equal(beforeResult.reason, "healthy");
    assert.equal(before.calls[0].values[0], "2026-11-29");

    const after = createDigestDb({ checksRow: { checks: 1, errors: 0 }, reserved: 0 });
    setDigestSql(after.sql);
    const afterResult = await runDailyDigest({ now: AT_JST_MIDNIGHT });
    assert.equal(afterResult.day, "2026-11-30");
    assert.equal(afterResult.reason, "healthy");
    assert.equal(after.calls[0].values[0], "2026-11-30");
  });

  test("an explicit day is queried, and the effective cap is DAILY_CHECK_CAP", async () => {
    delete process.env.DATABASE_URL;
    process.env.DAILY_CHECK_CAP = "10";
    const under = createDigestDb({
      checksRow: { checks: 7, errors: 0, fallback: 0, max_duration_ms: 10 },
      reserved: 7
    });
    const underLoaded = await loadDigestStats("2026-01-15", under.sql);
    assert.equal(underLoaded.stats.cap, 10);
    assert.deepEqual(evaluateDigestConditions(underLoaded.stats), []);

    const over = createDigestDb({
      checksRow: { checks: 8, errors: 0, fallback: 0, max_duration_ms: 10 },
      reserved: 8
    });
    const overLoaded = await loadDigestStats("2026-01-15", over.sql);
    assert.deepEqual(evaluateDigestConditions(overLoaded.stats), ["cap_80"]);
    assert.equal(under.calls[0].values[0], "2026-01-15");
  });

  test("a crossed threshold posts once, then the same day is a duplicate", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "production";
    delete process.env.ALERT_GITHUB_REPO;
    delete process.env.DATABASE_URL;
    console.error = () => {};
    console.info = () => {};
    const db = createDigestDb({
      checksRow: {
        checks: 5,
        practice: 4,
        test: 1,
        errors: 1,
        too_short: 0,
        fallback: 0,
        checks_with_metrics: 5,
        max_duration_ms: 100,
        median_duration_ms: 40,
        p95_duration_ms: 80,
        prompt_tokens: 10,
        completion_tokens: 4,
        student_text: STUDENT,
        topic_text: TOPIC,
        feedback: { comment: FEEDBACK }
      },
      reserved: 4
    });
    setDigestSql(db.sql);
    const github = githubFetch({ number: 41 });
    setAlertFetch(github.fetchImpl);

    const first = digestResultJson(await runDailyDigest({ now: JST_NOON }));
    const second = digestResultJson(await runDailyDigest({ now: JST_NOON }));

    assert.deepEqual(first, {
      posted: true,
      day: "2026-11-29",
      conditions: ["errors"],
      stats: first.stats,
      issue_number: 41
    });
    assert.equal(first.stats.errors, 1);
    assert.equal(first.stats.cap, 2000);
    assert.deepEqual(second, {
      posted: false,
      reason: "duplicate",
      day: "2026-11-29",
      conditions: ["errors"],
      stats: second.stats
    });

    const inserts = db.calls.filter((call) => call.text.startsWith("insert"));
    assert.equal(inserts.length, 2);
    assert.equal(inserts[0].values[0], "digest");
    assert.equal(inserts[0].values[1], "2026-11-29");
    assert.match(inserts[0].text, /on conflict \(alert_key, day\) do nothing/);
    const issues = github.calls.filter((call) => call.url.endsWith("/issues"));
    assert.equal(issues.length, 1);
    const payload = JSON.parse(issues[0].init.body);
    assert.equal(payload.title, "[digest] 2026-11-29 (production)");
    assert.deepEqual(payload.labels, ["alert"]);
    assert.match(payload.body, /conditions: errors/);
    assert.match(payload.body, /cost_basis: estimate/);
    assert.equal(payload.body.includes(STUDENT), false);
    assert.equal(payload.body.includes(TOPIC), false);
    assert.equal(payload.body.includes(FEEDBACK), false);
    assertNoPrivate(payload, "issue");
    assertNoPrivate(first, "first");
    assertNoPrivate(second, "second");
    assertReadOnly(db.calls.filter((call) => call.text.startsWith("select")));
  });

  test("force posts a healthy day on a unique key and leaves the daily slot free", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "preview";
    delete process.env.DATABASE_URL;
    console.error = () => {};
    const checksRow = { checks: 2, errors: 0, fallback: 0, max_duration_ms: 10 };
    const db = createDigestDb({ checksRow, reserved: 1 });
    setDigestSql(db.sql);
    const github = githubFetch({ number: 7 });
    setAlertFetch(github.fetchImpl);

    const forced = digestResultJson(
      await runDailyDigest({ now: JST_NOON, force: true, day: "2026-11-01" })
    );
    const healthy = digestResultJson(await runDailyDigest({ now: JST_NOON, day: "2026-11-01" }));
    checksRow.errors = 1;
    const real = digestResultJson(await runDailyDigest({ now: JST_NOON, day: "2026-11-01" }));

    assert.equal(forced.posted, true);
    assert.equal(forced.forced, true);
    assert.deepEqual(forced.conditions, []);
    assert.equal(healthy.reason, "healthy");
    assert.equal(healthy.posted, false);
    assert.equal(real.posted, true);
    assert.deepEqual(real.conditions, ["errors"]);

    const inserts = db.calls.filter((call) => call.text.startsWith("insert"));
    assert.equal(inserts.length, 2);
    assert.match(inserts[0].values[0], /^digest:[0-9a-f-]{36}$/);
    assert.equal(inserts[0].values[1], "2026-11-01");
    assert.equal(inserts[1].values[0], "digest");
    assert.equal(inserts[1].values[1], "2026-11-01");
    const issues = github.calls.filter((call) => call.url.endsWith("/issues"));
    assert.equal(issues.length, 2);
    assert.match(JSON.parse(issues[0].init.body).body, /force: true/);
    assert.match(JSON.parse(issues[0].init.body).body, /conditions: none/);
    assertNoPrivate(forced, "forced");
  });

  test("a missing token or a missing table does not throw or write a digest row", async () => {
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    const info = [];
    const errors = [];
    console.info = (...args) => {
      info.push(args.join(" "));
    };
    console.error = (...args) => {
      errors.push(args.map((part) => String(part)).join(" "));
    };
    const db = createDigestDb({
      checksRow: { checks: 1, errors: 1 },
      reserved: 1
    });
    setDigestSql(db.sql);
    setAlertFetch(async () => {
      throw new Error(`github should not be called ${TOKEN}`);
    });

    const missingToken = await runDailyDigest({ now: JST_NOON });
    assert.equal(missingToken.posted, false);
    assert.equal(missingToken.reason, "missing_token");
    assert.equal(db.calls.some((call) => call.text.startsWith("insert")), false);
    assert.deepEqual(info, ["ALERT_GITHUB_TOKEN is unset; skipping alert"]);
    assertNoPrivate(digestResultJson(missingToken), "missing token");
    assertNoPrivate(info, "info");

    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    const missingChecks = new Error(`relation "checks" does not exist ${STUDENT} ${SECRET}`);
    missingChecks.code = "42P01";
    const checksDb = createDigestDb({ failChecks: missingChecks });
    setDigestSql(checksDb.sql);
    const noChecks = await runDailyDigest({ now: JST_NOON });
    assert.equal(noChecks.reason, "missing_table");
    assert.equal(checksDb.calls.some((call) => call.text.startsWith("insert")), false);
    assert.equal(errors.includes("checks is missing; skipping digest"), true);

    const missingCounts = new Error(`relation "daily_check_counts" does not exist ${SECRET}`);
    missingCounts.code = "42P01";
    const countsDb = createDigestDb({
      checksRow: { checks: 3, errors: 0, fallback: 0, max_duration_ms: 10 },
      failReserved: missingCounts
    });
    setDigestSql(countsDb.sql);
    const unknownCap = digestResultJson(await runDailyDigest({ now: JST_NOON }));
    assert.equal(unknownCap.reason, "healthy");
    assert.equal(unknownCap.stats.reserved, null);
    assert.equal(countsDb.calls.some((call) => call.text.startsWith("insert")), false);
    assert.equal(
      errors.includes("daily_check_counts is missing; digest cap is unknown"),
      true
    );

    const alertTable = new Error(`relation "alert_events" does not exist ${TOKEN} ${STUDENT}`);
    alertTable.code = "42P01";
    const alertDb = createDigestDb({
      checksRow: { checks: 1, errors: 1 },
      reserved: 0,
      failInsert: alertTable
    });
    setDigestSql(alertDb.sql);
    const skipped = await runDailyDigest({ now: JST_NOON });
    assert.equal(skipped.reason, "missing_table");
    assert.equal(skipped.posted, false);
    assert.deepEqual(errors.filter((line) => line.includes("alert_events")), [
      "alert_events is missing; skipping alert"
    ]);
    assertNoPrivate(errors, "errors");
    assertNoPrivate(digestResultJson(skipped), "skipped");
  });

  test("a missing content_eval_count column counts as 0 and is logged once", async () => {
    const errors = [];
    console.error = (...args) => {
      errors.push(args.map((part) => String(part)).join(" "));
    };
    let reservedReads = 0;
    const sql = async (strings) => {
      const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
      if (text.includes("from public.checks")) {
        return [{ checks: 100, errors: 0, fallback: 0, max_duration_ms: 10 }];
      }
      if (text.includes("content_eval_count")) {
        const error = new Error('column "content_eval_count" does not exist SECRET');
        error.code = "42703";
        error.column = "content_eval_count";
        throw error;
      }
      if (text.includes("daily_check_counts")) {
        reservedReads += 1;
        return [{ reserved: 150 }];
      }
      throw new Error(`unexpected sql: ${text}`);
    };

    const first = await loadDigestStats("2026-11-29", sql);
    const second = await loadDigestStats("2026-11-29", sql);
    assert.equal(first.ok, true);
    assert.equal(first.stats.reserved, 150);
    assert.equal(first.stats.content_eval_count, 0);
    assert.equal(second.stats.content_eval_count, 0);
    assert.deepEqual(evaluateDigestConditions(first.stats), ["reservation_gap"]);
    assert.equal(reservedReads, 2);
    assert.deepEqual(errors, ["content_eval_count is missing; digest treats it as 0"]);
    assert.equal(errors.join("\n").includes("SECRET"), false);
  });

  test("content tokens are added to the digest token totals and cost", async () => {
    delete process.env.ALERT_GITHUB_TOKEN;
    delete process.env.DATABASE_URL;
    const db = createDigestDb({
      checksRow: {
        checks: 1,
        errors: 0,
        fallback: 0,
        max_duration_ms: 10,
        prompt_tokens: "100",
        completion_tokens: "50"
      },
      contentTokensRow: {
        prompt_tokens: "40",
        completion_tokens: "10"
      },
      reserved: 1
    });
    const loaded = await loadDigestStats("2026-11-29", db.sql);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.stats.prompt_tokens, 140n);
    assert.equal(loaded.stats.completion_tokens, 60n);
    assert.equal(loaded.stats.estimated_cost_usd, "0.000029");
  });

  test("missing content metric columns count as 0 content tokens and are logged once", async () => {
    const errors = [];
    console.error = (...args) => {
      errors.push(args.map((part) => String(part)).join(" "));
    };
    const missing = new Error('column "content_prompt_tokens" does not exist SECRET');
    missing.code = "42703";
    missing.column = "content_prompt_tokens";
    const db = createDigestDb({
      checksRow: {
        checks: 1,
        errors: 0,
        fallback: 0,
        max_duration_ms: 10,
        prompt_tokens: "100",
        completion_tokens: "50"
      },
      failContentTokens: missing,
      reserved: 1
    });
    const first = await loadDigestStats("2026-11-29", db.sql);
    const second = await loadDigestStats("2026-11-29", db.sql);
    assert.equal(first.ok, true);
    assert.equal(first.stats.prompt_tokens, 100n);
    assert.equal(first.stats.completion_tokens, 50n);
    assert.equal(second.stats.prompt_tokens, 100n);
    assert.deepEqual(errors, [
      "content metric columns are missing; digest counts 0 content tokens"
    ]);
    assert.equal(errors.join("\n").includes("SECRET"), false);
  });

  test("a GitHub failure does not throw and still consumes the day's slot", async () => {
    process.env.ALERT_GITHUB_TOKEN = TOKEN;
    process.env.VERCEL_ENV = "production";
    delete process.env.DATABASE_URL;
    const errors = [];
    console.error = (...args) => {
      errors.push(args.map((part) => String(part)).join(" "));
    };
    const db = createDigestDb({
      checksRow: { checks: 2, errors: 0, fallback: 1, max_duration_ms: 10 },
      reserved: 2
    });
    setDigestSql(db.sql);
    const thrown = githubFetch({ issue: "throw" });
    setAlertFetch(thrown.fetchImpl);
    const timeouts = [];
    AbortSignal.timeout = (ms) => {
      timeouts.push(ms);
      return originalTimeout.call(AbortSignal, ms);
    };

    let failed;
    await assert.doesNotReject(async () => {
      failed = await runDailyDigest({ now: JST_NOON });
    });
    const again = await runDailyDigest({ now: JST_NOON });
    assert.equal(failed.reason, "github_error");
    assert.equal(failed.posted, false);
    assert.equal(again.reason, "duplicate");
    assert.equal(timeouts.includes(GITHUB_TIMEOUT_MS), true);
    assert.equal(thrown.calls.filter((call) => call.url.endsWith("/issues")).length, 1);
    assertNoPrivate(errors, "throw log");
    assertNoPrivate(digestResultJson(failed), "failed json");

    const httpDb = createDigestDb({
      checksRow: { checks: 1, errors: 1 },
      reserved: 0
    });
    setDigestSql(httpDb.sql);
    const http = githubFetch({ issue: "500" });
    setAlertFetch(http.fetchImpl);
    let httpFailed;
    await assert.doesNotReject(async () => {
      httpFailed = await runDailyDigest({ now: JST_NOON, day: "2026-11-28" });
    });
    assert.equal(httpFailed.reason, "github_error");
    assert.equal(errors.some((line) => line.includes("alert issue was not created digest")), true);
    assert.equal(errors.join("\n").includes(TOKEN), false);
    assertNoPrivate(errors, "http log");
  });

  test("a database that is not configured does not throw", async () => {
    delete process.env.DATABASE_URL;
    delete process.env.ALERT_GITHUB_TOKEN;
    const info = [];
    console.info = (...args) => {
      info.push(args.join(" "));
    };
    const result = await runDailyDigest({ now: JST_NOON });
    assert.deepEqual(digestResultJson(result), {
      posted: false,
      reason: "no_database",
      day: "2026-11-29"
    });
    assert.deepEqual(info, ["digest database is not configured; skipping digest"]);
    assertNoPrivate(info, "info");
  });
});
