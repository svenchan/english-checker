import test from "node:test";
import assert from "node:assert/strict";

test("database access waits for a configured URL and uses one connection", async () => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  try {
    const { isDatabaseConfigured, getSql } = await import("../../src/lib/db.js");
    const { tryConsumeCheckRateLimit } = await import("../../src/lib/checkRateLimit.js");

    assert.equal(isDatabaseConfigured(), false);
    assert.throws(() => getSql(), /DATABASE_URL is not set/);
    assert.deepEqual(await tryConsumeCheckRateLimit("guest"), {
      limited: false,
      acquired: false,
      sessionId: "guest",
      previousCheckedAt: null
    });

    process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:1/none";
    const sql = getSql();
    assert.equal(sql.options.max, 1);
    await sql.end({ timeout: 1 });
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});
