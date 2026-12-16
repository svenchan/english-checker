// Playwright global setup. Prepares a throwaway database before any test.
// Requires E2E_DATABASE_URL (never the class/production DATABASE_URL).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

export default function globalSetup() {
  if (!process.env.E2E_DATABASE_URL) {
    throw new Error(
      "E2E_DATABASE_URL is not set. Point it at a throwaway Postgres database."
    );
  }

  const result = spawnSync(process.execPath, ["scripts/seed-e2e-db.mjs"], {
    cwd: root,
    env: process.env,
    stdio: "inherit"
  });

  if (result.status !== 0) {
    throw new Error("Failed to seed the E2E database. See output above.");
  }
}
