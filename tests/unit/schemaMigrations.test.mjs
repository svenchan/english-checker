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

test("check metrics columns are added without rewriting existing rows", () => {
  const rel = "supabase/migrations/20261130_check_metrics.sql";
  assert.equal(SCHEMA_MIGRATIONS.includes(rel), true);
  const sql = readFileSync(resolve(root, rel), "utf8");
  const lowered = sql.toLowerCase();
  for (const column of [
    "duration_ms",
    "model",
    "used_fallback",
    "prompt_tokens",
    "completion_tokens"
  ]) {
    assert.match(lowered, new RegExp(`add column if not exists ${column}\\b`));
  }
  assert.equal(lowered.includes("not null"), false);
  assert.equal(/\bdefault\b/.test(lowered), false);
  assert.equal(/\bupdate\b/.test(lowered), false);
  assert.equal(sqlDropsTable(sql, "checks"), false);
});

test("content eval metrics columns are added without rewriting existing rows", () => {
  const rel = "supabase/migrations/20261211_content_eval_metrics.sql";
  assert.equal(SCHEMA_MIGRATIONS.includes(rel), true);
  const sql = readFileSync(resolve(root, rel), "utf8");
  const lowered = sql.toLowerCase();
  for (const column of [
    "content_duration_ms",
    "content_model",
    "content_used_fallback",
    "content_prompt_tokens",
    "content_completion_tokens"
  ]) {
    assert.match(lowered, new RegExp(`add column if not exists ${column}\\b`));
  }
  assert.equal(lowered.includes("not null"), false);
  assert.equal(/\bdefault\b/.test(lowered), false);
  assert.equal(/\bupdate\b/.test(lowered), false);
  assert.equal(sqlDropsTable(sql, "checks"), false);
});

test("daily check counts are created only when the table is missing", () => {
  const rel = "supabase/migrations/20261130_daily_check_counts.sql";
  assert.equal(SCHEMA_MIGRATIONS.includes(rel), true);
  const sql = readFileSync(resolve(root, rel), "utf8");
  const lowered = sql.toLowerCase();
  assert.match(lowered, /create table if not exists public\.daily_check_counts/);
  assert.match(lowered, /day\s+date\s+primary key/);
  assert.match(lowered, /count\s+integer\s+not null/);
  assert.equal(/\bdrop\s+table\b/.test(lowered), false);
  assert.equal(sqlDropsTable(sql, "checks"), false);
  assert.equal(sqlDropsTable(sql, "teachers"), false);
  assert.equal(sqlDropsTable(sql, "sessions"), false);
  assert.equal(sqlDropsTable(sql, "daily_check_counts"), false);
});

test("alert events are created only when the table is missing", () => {
  const rel = "supabase/migrations/20261130_alert_events.sql";
  const daily = "supabase/migrations/20261130_daily_check_counts.sql";
  assert.ok(SCHEMA_MIGRATIONS.includes(rel));
  assert.ok(SCHEMA_MIGRATIONS.indexOf(rel) > SCHEMA_MIGRATIONS.indexOf(daily));
  const sql = readFileSync(resolve(root, rel), "utf8");
  const lowered = sql.toLowerCase();
  assert.match(lowered, /create table if not exists public\.alert_events/);
  assert.match(lowered, /alert_key\s+text\s+not null/);
  assert.match(lowered, /day\s+date\s+not null/);
  assert.match(lowered, /created_at\s+timestamptz\s+not null\s+default\s+now\(\)/);
  assert.match(lowered, /issue_number\s+integer\s+null/);
  assert.match(lowered, /primary key\s*\(\s*alert_key\s*,\s*day\s*\)/);
  assert.equal(/\bdrop\s+table\b/.test(lowered), false);
  assert.equal(sqlDropsTable(sql, "checks"), false);
  assert.equal(sqlDropsTable(sql, "teachers"), false);
  assert.equal(sqlDropsTable(sql, "sessions"), false);
  assert.equal(sqlDropsTable(sql, "daily_check_counts"), false);
  assert.equal(sqlDropsTable(sql, "alert_events"), false);
});

test("content_eval_count is an additive column on daily_check_counts", () => {
  const rel = "supabase/migrations/20261203_content_eval_count.sql";
  assert.equal(SCHEMA_MIGRATIONS.includes(rel), true);
  const sql = readFileSync(resolve(root, rel), "utf8");
  const lowered = sql.toLowerCase();
  assert.match(
    lowered,
    /alter table public\.daily_check_counts\s+add column if not exists content_eval_count integer not null default 0;/
  );
  assert.equal(/\bdrop\s+table\b/.test(lowered), false);
  assert.equal(/\bupdate\b/.test(lowered), false);
  assert.equal(sqlDropsTable(sql, "checks"), false);
  assert.equal(sqlDropsTable(sql, "teachers"), false);
  assert.equal(sqlDropsTable(sql, "sessions"), false);
  assert.equal(sqlDropsTable(sql, "daily_check_counts"), false);
});

test("guest daily check counts are created only when the table is missing", () => {
  const rel = "supabase/migrations/20261204_guest_daily_check_counts.sql";
  const previous = "supabase/migrations/20261203_content_eval_count.sql";
  assert.ok(SCHEMA_MIGRATIONS.indexOf(rel) > SCHEMA_MIGRATIONS.indexOf(previous));
  const sql = readFileSync(resolve(root, rel), "utf8");
  const lowered = sql.toLowerCase();
  assert.match(lowered, /create table if not exists public\.guest_daily_check_counts/);
  assert.match(lowered, /session_id\s+text\s+not null/);
  assert.match(lowered, /reset_at\s+timestamptz\s+not null/);
  assert.match(lowered, /time_zone\s+text\s+not null/);
  assert.match(lowered, /local_day\s+date\s+not null/);
  assert.match(lowered, /count\s+integer\s+not null\s+default\s+0/);
  assert.match(lowered, /created_at\s+timestamptz\s+not null\s+default\s+now\(\)/);
  assert.match(lowered, /updated_at\s+timestamptz\s+not null\s+default\s+now\(\)/);
  assert.match(lowered, /primary key\s*\(\s*session_id\s*,\s*reset_at\s*\)/);
  assert.equal(/\bdrop\s+table\b/.test(lowered), false);
  assert.equal(/\bip_address\b/.test(lowered), false);
  assert.equal(sqlDropsTable(sql, "checks"), false);
  assert.equal(sqlDropsTable(sql, "teachers"), false);
  assert.equal(sqlDropsTable(sql, "sessions"), false);
  assert.equal(sqlDropsTable(sql, "daily_check_counts"), false);
  assert.equal(sqlDropsTable(sql, "guest_daily_check_counts"), false);
});

test("the old writing_submissions test-mode migration is not applied", () => {
  const leftover = "supabase/migrations/20241216_test_mode.sql";
  assert.equal(SCHEMA_MIGRATIONS.includes(leftover), false);
  assert.equal(existsSync(resolve(root, leftover)), false);
});
