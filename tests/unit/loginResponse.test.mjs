import test from "node:test";
import assert from "node:assert/strict";
import { loginResult } from "../../src/lib/loginResponse.js";

test("a form sign-in redirects to /teacher", () => {
  assert.deepEqual(loginResult({ asJson: false, ok: true }), {
    kind: "redirect",
    status: 303,
    path: "/teacher"
  });
});

test("a failed form sign-in redirects back to /login", () => {
  assert.deepEqual(loginResult({ asJson: false, ok: false }), {
    kind: "redirect",
    status: 303,
    path: "/login?error=1"
  });
});

test("the header menu still gets JSON", () => {
  assert.deepEqual(loginResult({ asJson: true, ok: true }), {
    kind: "json",
    status: 200,
    body: { success: true }
  });
  assert.deepEqual(loginResult({ asJson: true, ok: false }), {
    kind: "json",
    status: 401,
    body: { message: "Invalid credentials" }
  });
});
