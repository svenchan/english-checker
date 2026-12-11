import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Files applied by scripts/apply-neon-schema.mjs, in order. */
export const SCHEMA_MIGRATIONS = [
  "supabase/migrations/20260219_simplified_checks.sql",
  "supabase/migrations/20260519_teacher_auth.sql",
  "supabase/migrations/20260519_teacher_auth_rebuild.sql",
  "supabase/migrations/20261105_check_rate_limits.sql",
  "supabase/migrations/20261130_check_metrics.sql",
  "supabase/migrations/20261130_daily_check_counts.sql",
  "supabase/migrations/20261130_alert_events.sql",
  "supabase/migrations/20261203_content_eval_count.sql",
  "supabase/migrations/20261204_guest_daily_check_counts.sql",
  "supabase/migrations/20261211_content_eval_metrics.sql"
];

const PROTECTED_TABLES = ["teachers", "sessions"];

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ");
}

export function sqlDropsTable(sql, table) {
  const cleaned = stripSqlComments(sql).toLowerCase();
  const pattern = new RegExp(
    `drop\\s+table\\s+(if\\s+exists\\s+)?(public\\.)?${table}\\b`
  );
  return pattern.test(cleaned);
}

/**
 * Setup must be safe to run again. Dropping teachers or sessions would
 * delete the teacher account and every signed-in session.
 */
export function assertMigrationsDoNotDropAccounts(root) {
  for (const rel of SCHEMA_MIGRATIONS) {
    const sql = readFileSync(resolve(root, rel), "utf8");
    for (const table of PROTECTED_TABLES) {
      if (sqlDropsTable(sql, table)) {
        throw new Error(
          `${rel} drops ${table}. Setup must not wipe teacher accounts or sessions.`
        );
      }
    }
  }
}
