import { randomUUID } from "node:crypto";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import {
  feedbackObject,
  isMissingContentMetricColumnError,
  mergeContentEvaluation,
  readCheckForContentEval,
  recordContentEvaluationMetrics,
  resetContentEvalSql,
  saveContentEvaluation,
  setContentEvalSql
} from "../../src/lib/contentEvaluationStore.js";

const ID = "11111111-1111-4111-8111-111111111111";
const TEXT = "I like uniquecats.";
const TOPIC = "pets";
const EVALUATION = {
  mark: 5,
  areaBands: {
    topic: "7-8",
    newInformation: "5-6",
    structure: "5-6",
    connections: "3-4"
  },
  weakArea: "connections",
  good: {
    quote: "I play badminton every day.",
    comment: "毎日していることが伝わるね。"
  },
  improvements: []
};

afterEach(() => {
  resetContentEvalSql();
});

test("feedbackObject keeps a plain object and ignores arrays and bad strings", () => {
  const stored = { mistakes: [], contentEvaluation: { onTopic: "yes" } };
  assert.equal(feedbackObject(stored), stored);
  assert.deepEqual(feedbackObject(null), {});
  assert.deepEqual(feedbackObject(undefined), {});
  assert.deepEqual(feedbackObject([stored, "{\"contentEvaluation\":{\"onTopic\":\"no\"}}"]), {});
  assert.deepEqual(feedbackObject("not json"), {});
  assert.deepEqual(feedbackObject("[{\"contentEvaluation\":{}}]"), {});
  assert.deepEqual(feedbackObject(JSON.stringify(stored)), stored);
});

/**
 * Postgres `jsonb || jsonb`: two objects merge; anything else becomes an array.
 * A JavaScript string stands in for the double-encoded jsonb string that caused the bug.
 */
function jsonbConcat(left, right) {
  if (left.kind === "object" && right.kind === "object") {
    return { kind: "object", value: { ...left.value, ...right.value } };
  }
  const asList = (side) => (side.kind === "array" ? side.value : [side.value]);
  return { kind: "array", value: [...asList(left), ...asList(right)] };
}

function jsonbSide(parameter) {
  if (parameter && typeof parameter === "object" && parameter.type === 3802 && !Array.isArray(parameter.value)) {
    return { kind: "object", value: parameter.value };
  }
  if (typeof parameter === "string") return { kind: "string", value: parameter };
  if (Array.isArray(parameter)) return { kind: "array", value: parameter };
  return { kind: "other", value: parameter };
}

test("a string patch concatenates to an array, and a sql.json patch stays an object", () => {
  const original = { mistakes: [], overallScore: 90 };
  const stringPatch = JSON.stringify({ contentEvaluation: EVALUATION });
  const broken = jsonbConcat({ kind: "object", value: original }, jsonbSide(stringPatch));
  assert.equal(broken.kind, "array");
  assert.equal(broken.value[0].overallScore, 90);
  assert.equal(typeof broken.value[1], "string");

  const jsonPatch = { type: 3802, value: { contentEvaluation: EVALUATION } };
  const merged = jsonbConcat({ kind: "object", value: original }, jsonbSide(jsonPatch));
  assert.equal(merged.kind, "object");
  assert.equal(Array.isArray(merged.value), false);
  assert.equal(merged.value.overallScore, 90);
  assert.equal(merged.value.contentEvaluation.mark, 5);
});

function createStore(row) {
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    calls.push({ text, values: [...values] });
    if (text.includes("select")) {
      return row ? [{ ...row, feedback: row.feedback }] : [];
    }
    if (!text.includes("update")) return [];
    const patch = values[0];
    assert.equal(typeof patch, "object");
    assert.notEqual(typeof patch, "string");
    assert.equal(patch.type, 3802);
    assert.equal(typeof patch.value, "object");
    assert.equal(Array.isArray(patch.value), false);
    assert.equal(typeof patch.value.contentEvaluation, "object");
    if (row.kind !== "object") return [];
    if (values[1] !== row.id || values[2] !== row.student_text) return [];
    const merged = jsonbConcat(
      { kind: "object", value: row.feedback },
      jsonbSide(patch)
    );
    row.feedback = merged.value;
    row.kind = merged.kind;
    return [{ id: row.id }];
  };
  sql.json = (value) => ({ type: 3802, value });
  return { sql, calls, row };
}

test("mergeContentEvaluation passes a sql.json object and stores an object", async () => {
  const db = createStore({
    id: ID,
    student_text: TEXT,
    topic_text: TOPIC,
    status: "ok",
    kind: "object",
    feedback: { mistakes: [{ original: "cat" }], overallScore: 80 }
  });
  setContentEvalSql(db.sql);

  const saved = await mergeContentEvaluation(ID, TEXT, TOPIC, EVALUATION);
  const update = db.calls.find((call) => call.text.includes("update"));

  assert.equal(saved, true);
  assert.ok(update);
  assert.equal(update.text.includes("jsonb_typeof(feedback) = 'object'"), true);
  assert.equal(update.text.includes("status = 'ok'"), true);
  assert.equal(update.text.includes("is not distinct from"), true);
  assert.equal(db.row.kind, "object");
  assert.equal(Array.isArray(db.row.feedback), false);
  assert.equal(db.row.feedback.overallScore, 80);
  assert.equal(db.row.feedback.mistakes[0].original, "cat");
  assert.deepEqual(db.row.feedback.contentEvaluation, EVALUATION);
});

test("mergeContentEvaluation does not write when feedback is not an object", async () => {
  const db = createStore({
    id: ID,
    student_text: TEXT,
    topic_text: TOPIC,
    status: "ok",
    kind: "array",
    feedback: [{ mistakes: [] }, "{\"contentEvaluation\":{}}"]
  });
  setContentEvalSql(db.sql);

  const saved = await mergeContentEvaluation(ID, TEXT, TOPIC, EVALUATION);
  assert.equal(saved, false);
  assert.equal(db.row.kind, "array");
  assert.equal(Array.isArray(db.row.feedback), true);
});

test("readCheckForContentEval turns array or string feedback into an empty object", async () => {
  const rows = [
    { id: ID, student_text: TEXT, topic_text: TOPIC, status: "ok", feedback: [{ a: 1 }, "patch"] }
  ];
  const sql = async () => rows.splice(0, 1);
  sql.json = (value) => ({ type: 3802, value });
  setContentEvalSql(sql);

  const loaded = await readCheckForContentEval(ID);
  assert.equal(loaded.error, false);
  assert.deepEqual(loaded.row.feedback, {});
  assert.equal(loaded.row.feedback.contentEvaluation, undefined);
});

test("isMissingContentMetricColumnError matches only content metric columns", () => {
  assert.equal(isMissingContentMetricColumnError(null), false);
  assert.equal(isMissingContentMetricColumnError({ code: "42P01" }), false);

  const contentColumn = new Error('column "content_duration_ms" does not exist');
  contentColumn.code = "42703";
  contentColumn.column = "content_duration_ms";
  assert.equal(isMissingContentMetricColumnError(contentColumn), true);

  const grammarColumn = new Error('column "duration_ms" does not exist');
  grammarColumn.code = "42703";
  grammarColumn.column = "duration_ms";
  assert.equal(isMissingContentMetricColumnError(grammarColumn), false);

  const messageOnly = new Error('column "content_prompt_tokens" does not exist');
  messageOnly.code = "42703";
  assert.equal(isMissingContentMetricColumnError(messageOnly), true);
});

test("saveContentEvaluation merges feedback and records content metrics", async () => {
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    calls.push({ text, values: [...values] });
    if (text.includes("update")) return [{ id: ID }];
    return [];
  };
  sql.json = (value) => ({ type: 3802, value });
  setContentEvalSql(sql);

  const metrics = {
    durationMs: 1234,
    model: "openai/gpt-oss-20b",
    usedFallback: false,
    promptTokens: 20,
    completionTokens: 30
  };
  const saved = await saveContentEvaluation(ID, TEXT, TOPIC, EVALUATION, metrics);
  assert.equal(saved, true);
  const update = calls.find((call) => call.text.includes("update"));
  assert.ok(update);
  assert.equal(update.values[0].type, 3802);
  assert.equal(update.values[0].value.contentEvaluation.mark, 5);
  assert.equal(update.values[1], 1234);
  assert.equal(update.values[2], "openai/gpt-oss-20b");
  assert.equal(update.values[3], false);
  assert.equal(update.values[4], 20);
  assert.equal(update.values[5], 30);
  assert.equal(update.values[6], ID);
  assert.equal(update.values[7], TEXT);
  assert.equal(update.values[8], TOPIC);
  assert.equal(update.text.includes("content_duration_ms"), true);
  assert.equal(update.text.includes("jsonb_typeof(feedback) = 'object'"), true);
});

test("saveContentEvaluation falls back to the feedback-only merge when columns are missing", async () => {
  const calls = [];
  const missing = new Error('column "content_duration_ms" does not exist');
  missing.code = "42703";
  missing.column = "content_duration_ms";
  let updateCount = 0;
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    calls.push({ text, values: [...values] });
    if (text.includes("update")) {
      updateCount += 1;
      if (updateCount === 1) throw missing;
      return [{ id: ID }];
    }
    return [];
  };
  sql.json = (value) => ({ type: 3802, value });
  setContentEvalSql(sql);

  const saved = await saveContentEvaluation(ID, TEXT, TOPIC, EVALUATION, {
    durationMs: 10,
    model: null,
    usedFallback: false,
    promptTokens: null,
    completionTokens: null
  });
  assert.equal(saved, true);
  const updates = calls.filter((call) => call.text.includes("update"));
  assert.equal(updates.length, 2);
  assert.equal(updates[1].text.includes("content_duration_ms"), false);
  assert.equal(updates[1].text.includes("feedback = feedback ||"), true);
});

test("recordContentEvaluationMetrics writes metrics without touching feedback", async () => {
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    calls.push({ text, values: [...values] });
    if (text.includes("update")) return [{ id: ID }];
    return [];
  };
  sql.json = (value) => ({ type: 3802, value });
  setContentEvalSql(sql);

  const saved = await recordContentEvaluationMetrics(ID, TEXT, TOPIC, {
    durationMs: 42,
    model: null,
    usedFallback: true,
    promptTokens: null,
    completionTokens: null
  });
  assert.equal(saved, true);
  const update = calls.find((call) => call.text.includes("update"));
  assert.ok(update);
  assert.equal(update.text.includes("feedback = feedback ||"), false);
  assert.equal(update.values[0], 42);
  assert.equal(update.values[1], null);
  assert.equal(update.values[2], true);
  assert.equal(update.values[3], null);
  assert.equal(update.values[4], null);
  assert.equal(update.values[5], ID);
  assert.equal(update.values[6], TEXT);
  assert.equal(update.values[7], TOPIC);
});

test("recordContentEvaluationMetrics skips silently when content columns are missing", async () => {
  const missing = new Error('column "content_used_fallback" does not exist');
  missing.code = "42703";
  missing.column = "content_used_fallback";
  const sql = async () => {
    throw missing;
  };
  sql.json = (value) => ({ type: 3802, value });
  setContentEvalSql(sql);

  const saved = await recordContentEvaluationMetrics(ID, TEXT, TOPIC, {
    durationMs: 1,
    model: null,
    usedFallback: true,
    promptTokens: null,
    completionTokens: null
  });
  assert.equal(saved, false);
});

const testDatabaseUrl = typeof process.env.TEST_DATABASE_URL === "string"
  ? process.env.TEST_DATABASE_URL.trim()
  : "";

test("real Postgres stores contentEvaluation as a jsonb object", {
  skip: testDatabaseUrl ? false : "TEST_DATABASE_URL is not set"
}, async () => {
  const sql = postgres(testDatabaseUrl, { max: 1, idle_timeout: 1 });
  const id = randomUUID();
  const text = "I like cats and dogs at the park.";
  const topic = "weekend";
  try {
    await sql.begin(async (tx) => {
      setContentEvalSql(tx);
      await tx`
        insert into checks (id, student_text, topic_text, mode, status, feedback)
        values (
          ${id}::uuid,
          ${text},
          ${topic},
          'practice',
          'ok',
          ${tx.json({ mistakes: [], overallScore: 90, topicText: topic })}
        )
      `;
      const saved = await mergeContentEvaluation(id, text, topic, EVALUATION);
      assert.equal(saved, true);
      const [row] = await tx`
        select
          jsonb_typeof(feedback) as kind,
          jsonb_typeof(feedback->'contentEvaluation') as eval_kind,
          feedback->'contentEvaluation'->>'mark' as mark,
          feedback->>'overallScore' as score
        from checks
        where id = ${id}::uuid
      `;
      assert.equal(row.kind, "object");
      assert.equal(row.eval_kind, "object");
      assert.equal(row.mark, "5");
      assert.equal(row.score, "90");
      throw new Error("rollback");
    });
    assert.fail("the probe transaction should roll back");
  } catch (error) {
    if (!error || error.message !== "rollback") throw error;
  } finally {
    resetContentEvalSql();
    await sql.end({ timeout: 1 });
  }
});
