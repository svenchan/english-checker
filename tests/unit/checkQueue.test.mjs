import test from "node:test";
import assert from "node:assert/strict";
import { CHECK_QUEUE_CONCURRENCY, createRequestQueue } from "../../src/app/api/check/queue.js";

test("the shared cap fits one class on one instance", () => {
  assert.equal(CHECK_QUEUE_CONCURRENCY, 8);
});

test("runs at most the configured number of checks at once", async () => {
  const queue = createRequestQueue({ concurrency: 2 });
  let active = 0;
  let maxActive = 0;

  const start = (label) =>
    queue.enqueue(label, () => new Promise((resolve) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active -= 1;
        resolve(label);
      }, 30);
    }));

  const results = await Promise.all([start("a"), start("b"), start("c"), start("d")]);
  assert.deepEqual(results.sort(), ["a", "b", "c", "d"]);
  assert.equal(maxActive, 2);
  assert.equal(active, 0);
});

test("a failed check does not block the checks behind it", async () => {
  const queue = createRequestQueue({ concurrency: 1 });
  const order = [];

  await assert.rejects(
    queue.enqueue("a", async () => {
      order.push("a");
      throw new Error("nope");
    })
  );
  await queue.enqueue("b", async () => {
    order.push("b");
  });

  assert.deepEqual(order, ["a", "b"]);
});
