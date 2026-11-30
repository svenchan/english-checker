import test from "node:test";
import assert from "node:assert/strict";
import {
  metricDurationMs,
  metricModel,
  metricTokenCount,
  metricsFromGroq
} from "../../src/lib/checkMetrics.js";

test("metric fields keep model ids and counts, and drop anything else", () => {
  assert.equal(metricModel("openai/gpt-oss-20b"), "openai/gpt-oss-20b");
  assert.equal(metricModel("llama-3.3-70b-versatile"), "llama-3.3-70b-versatile");
  assert.equal(metricModel("openai/gpt-oss-20b-20251112"), "openai/gpt-oss-20b-20251112");
  assert.equal(metricModel("a student wrote a sentence"), null);
  assert.equal(metricModel(""), null);
  assert.equal(metricModel(12), null);

  assert.equal(metricTokenCount(0), 0);
  assert.equal(metricTokenCount(180.4), 180);
  assert.equal(metricTokenCount(-1), null);
  assert.equal(metricTokenCount("180"), null);
  assert.equal(metricTokenCount(Number.POSITIVE_INFINITY), null);

  assert.equal(metricDurationMs(0), 0);
  assert.equal(metricDurationMs(12.2), 12);
  assert.equal(metricDurationMs(-5), null);
  assert.equal(metricDurationMs(Number.NaN), null);
});

test("metricsFromGroq records the answering model, fallback, and usage", () => {
  assert.deepEqual(
    metricsFromGroq(
      {
        ok: true,
        model: "openai/gpt-oss-20b",
        usedFallback: false,
        promptTokens: 210,
        completionTokens: 36
      },
      1_000,
      1_040
    ),
    {
      durationMs: 40,
      model: "openai/gpt-oss-20b",
      usedFallback: false,
      promptTokens: 210,
      completionTokens: 36
    }
  );

  assert.deepEqual(
    metricsFromGroq(
      {
        ok: true,
        model: "llama-3.3-70b-versatile",
        usedFallback: true,
        promptTokens: 188,
        completionTokens: 51
      },
      1_000,
      1_250
    ),
    {
      durationMs: 250,
      model: "llama-3.3-70b-versatile",
      usedFallback: true,
      promptTokens: 188,
      completionTokens: 51
    }
  );

  assert.deepEqual(
    metricsFromGroq(
      {
        ok: false,
        usedFallback: true,
        model: "llama-3.3-70b-versatile",
        promptTokens: 9,
        completionTokens: 1
      },
      1_000,
      1_080
    ),
    {
      durationMs: 80,
      model: null,
      usedFallback: true,
      promptTokens: null,
      completionTokens: null
    }
  );

  assert.deepEqual(metricsFromGroq(null, 5_000, 5_010), {
    durationMs: 10,
    model: null,
    usedFallback: false,
    promptTokens: null,
    completionTokens: null
  });
});
