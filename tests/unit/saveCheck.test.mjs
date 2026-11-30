import { register } from "node:module";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

const { isMissingMetricsColumnError, saveCheck } = await import("../../src/lib/saveCheck.js");

const originalConsoleError = console.error;

afterEach(() => {
  console.error = originalConsoleError;
});

function checkInput(overrides = {}) {
  return {
    studentText: "TEXT_NOT_FOR_LOGS",
    topicText: "TOPIC_NOT_FOR_LOGS",
    mode: "practice",
    status: "ok",
    feedback: { mistakes: [], status: "ok" },
    durationMs: 87,
    model: "openai/gpt-oss-20b",
    usedFallback: false,
    promptTokens: 20,
    completionTokens: 5,
    ...overrides
  };
}

function createFakeSql(mode) {
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join("");
    calls.push({ text, values });
    if (!text.includes("duration_ms")) {
      return [{ id: "row-1" }];
    }
    if (mode === "missing-metrics") {
      const error = new Error('column "duration_ms" of relation "checks" does not exist');
      error.code = "42703";
      throw error;
    }
    if (mode === "missing-student-text") {
      const error = new Error('column "student_text" of relation "checks" does not exist');
      error.code = "42703";
      throw error;
    }
    if (mode === "constraint") {
      const error = new Error('new row for relation "checks" violates check constraint');
      error.code = "23514";
      throw error;
    }
    return [{ id: "row-1" }];
  };
  sql.json = (value) => value;
  sql.calls = calls;
  return sql;
}

test("a 42703 names a missing metrics column only when it is one of the new columns", () => {
  const error = new Error("missing column");
  error.code = "42703";
  error.column = "prompt_tokens";
  assert.equal(isMissingMetricsColumnError(error), true);

  error.column = "student_text";
  assert.equal(isMissingMetricsColumnError(error), false);
  assert.equal(isMissingMetricsColumnError({ code: "23514", message: 'column "model"' }), false);
});

test("saveCheck writes metrics in columns and not in feedback", async () => {
  const sql = createFakeSql("ok");
  const feedback = { mistakes: [], status: "ok" };
  const id = await saveCheck(checkInput({ feedback, model: "a sentence with spaces" }), sql);

  assert.equal(id, "row-1");
  assert.equal(sql.calls.length, 1);
  const { text, values } = sql.calls[0];
  assert.match(text, /duration_ms/);
  assert.match(text, /used_fallback/);
  assert.match(text, /prompt_tokens/);
  assert.match(text, /completion_tokens/);
  assert.equal(values[0], "TEXT_NOT_FOR_LOGS");
  assert.equal(values[5], 87);
  assert.equal(values[6], null);
  assert.equal(values[7], false);
  assert.equal(values[8], 20);
  assert.equal(values[9], 5);
  assert.equal(Object.hasOwn(values[4], "durationMs"), false);
  assert.equal(Object.hasOwn(values[4], "model"), false);
  assert.equal(feedback, values[4]);
});

test("saveCheck retries without metrics columns when they are not migrated yet", async () => {
  const logged = [];
  console.error = (...args) => {
    logged.push(args.map((part) => String(part)).join(" "));
  };
  const sql = createFakeSql("missing-metrics");

  const id = await saveCheck(checkInput({ usedFallback: true }), sql);

  assert.equal(id, "row-1");
  assert.equal(sql.calls.length, 2);
  assert.match(sql.calls[0].text, /duration_ms/);
  assert.equal(sql.calls[1].text.includes("duration_ms"), false);
  assert.equal(sql.calls[1].text.includes("used_fallback"), false);
  assert.equal(sql.calls[1].text.includes("prompt_tokens"), false);
  assert.equal(sql.calls[1].values[0], "TEXT_NOT_FOR_LOGS");
  assert.equal(sql.calls[1].values[1], "TOPIC_NOT_FOR_LOGS");
  assert.deepEqual(logged, [
    "checks metrics columns are missing; saved the check without them"
  ]);
  assert.equal(logged.join("\n").includes("TEXT_NOT_FOR_LOGS"), false);
  assert.equal(logged.join("\n").includes("TOPIC_NOT_FOR_LOGS"), false);
});

test("saveCheck does not hide a different database error", async () => {
  const sql = createFakeSql("constraint");
  console.error = () => {};
  assert.equal(await saveCheck(checkInput(), sql), null);
  assert.equal(sql.calls.length, 1);

  const missingCore = createFakeSql("missing-student-text");
  assert.equal(await saveCheck(checkInput(), missingCore), null);
  assert.equal(missingCore.calls.length, 1);
});

test("saveCheck returns null when the database is not configured", async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.equal(await saveCheck(checkInput()), null);
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});
