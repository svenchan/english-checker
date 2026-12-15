// End-to-end database setup. Applies the schema migrations, then upserts a
// teacher account that the E2E specs sign in with. Idempotent: safe to run
// again against the same database.
//
// Environment:
//   E2E_DATABASE_URL      (required) throwaway Postgres connection string.
//   E2E_TEACHER_USERNAME  (default "teacher")
//   E2E_TEACHER_PASSWORD  (default "e2e-password")
//
// This reads E2E_DATABASE_URL, never DATABASE_URL, so it can never touch the
// class/production Neon database even when a developer has .env.local set.
// The CI E2E job points E2E_DATABASE_URL at its throwaway Postgres service,
// and this same command is the documented local setup (see README).

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import postgres from "postgres";
import {
  SCHEMA_MIGRATIONS,
  assertMigrationsDoNotDropAccounts
} from "./schema-migrations.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const username = process.env.E2E_TEACHER_USERNAME || "teacher";
const password = process.env.E2E_TEACHER_PASSWORD || "e2e-password";

function loadEnvLocal() {
  try {
    const raw = readFileSync(resolve(root, ".env.local"), "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // No .env.local is fine; DATABASE_URL may come from the environment.
  }
}

loadEnvLocal();

assertMigrationsDoNotDropAccounts(root);

const databaseUrl = process.env.E2E_DATABASE_URL;
if (!databaseUrl) {
  console.error("E2E_DATABASE_URL is not set. Point it at a throwaway Postgres.");
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1 });

try {
  for (const rel of SCHEMA_MIGRATIONS) {
    const ddl = readFileSync(resolve(root, rel), "utf8");
    await sql.unsafe(ddl);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await sql`
    insert into teachers (username, password_hash)
    values (${username}, ${passwordHash})
    on conflict (username) do update
      set password_hash = excluded.password_hash
  `;

  console.log(`E2E database ready. Teacher "${username}" upserted.`);
} catch (error) {
  console.error("E2E database setup failed:", error.message);
  process.exit(1);
} finally {
  await sql.end();
}
