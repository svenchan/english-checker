import { defineConfig } from "@playwright/test";

// Dedicated ports so the E2E suite never reuses a developer's dev server and
// the mock Groq endpoint never collides with anything else. The app is
// reached over `localhost` (not 127.0.0.1) because `next start` builds its
// absolute redirects with that host; the session cookie is host-only.
const APP_PORT = 3100;
const MOCK_GROQ_PORT = 9333;
const BASE_URL = `http://localhost:${APP_PORT}`;
const MOCK_GROQ_BASE_URL = `http://127.0.0.1:${MOCK_GROQ_PORT}`;

// The app must have been built first (`npm run build`). `next start` serves
// that production build. E2E_DATABASE_URL is a throwaway Postgres database,
// seeded by tests/e2e/global-setup.mjs. GROQ_API_KEY_11 is a dummy value and
// GROQ_BASE_URL points at the mock, so the app never calls the real Groq API.
const appEnv = {
  GROQ_API_KEY_11: "e2e-test-key",
  GROQ_BASE_URL: MOCK_GROQ_BASE_URL,
  DATABASE_URL: process.env.E2E_DATABASE_URL || ""
};

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.mjs",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure"
  },
  webServer: [
    {
      command: `node tests/e2e/mock-groq-server.mjs --port ${MOCK_GROQ_PORT}`,
      url: `${MOCK_GROQ_BASE_URL}/health`,
      timeout: 30_000,
      reuseExistingServer: false
    },
    {
      command: `npm run start -- -p ${APP_PORT}`,
      url: BASE_URL,
      timeout: 120_000,
      reuseExistingServer: false,
      env: appEnv
    }
  ]
});
