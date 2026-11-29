import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  SCHEMA_MIGRATIONS,
  sqlDropsTable,
  assertMigrationsDoNotDropAccounts
} from "../../scripts/schema-migrations.mjs";

const root = resolve(import.meta.dirname, "../..");

test("setup migrations do not drop teachers or sessions", () => {
  assert.doesNotThrow(() => assertMigrationsDoNotDropAccounts(root));
  for (const rel of SCHEMA_MIGRATIONS) {
    const sql = readFileSync(resolve(root, rel), "utf8");
    assert.equal(sqlDropsTable(sql, "teachers"), false, rel);
    assert.equal(sqlDropsTable(sql, "sessions"), false, rel);
  }
});

test("teacher auth migrations create tables only when missing", () => {
  const authFiles = SCHEMA_MIGRATIONS.filter((rel) => rel.includes("teacher_auth"));
  assert.equal(authFiles.length, 2);
  for (const rel of authFiles) {
    const sql = readFileSync(resolve(root, rel), "utf8").toLowerCase();
    assert.match(sql, /create table if not exists public\.teachers/);
    assert.match(sql, /create table if not exists public\.sessions/);
  }
});

test("the old writing_submissions test-mode migration is not applied", () => {
  const leftover = "supabase/migrations/20241216_test_mode.sql";
  assert.equal(SCHEMA_MIGRATIONS.includes(leftover), false);
  assert.equal(existsSync(resolve(root, leftover)), false);
});
