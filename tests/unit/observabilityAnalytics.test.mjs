import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const layout = readFileSync(resolve(root, "src/app/layout.js"), "utf8");
const proxy = readFileSync(resolve(root, "src/proxy.js"), "utf8");

test("root layout imports and renders the Vercel Analytics component", () => {
  assert.match(layout, /import\s*\{\s*Analytics\s*\}\s*from\s*"@vercel\/analytics\/next"/);
  assert.match(layout, /<Analytics\s*\/>/);
});

test("CSP allows the analytics debug script only outside production", () => {
  const devBlock = proxy.match(/if \(process\.env\.NODE_ENV !== "production"\) \{([\s\S]*?)\}/);
  assert.ok(devBlock, "dev-only script-src block should exist");
  assert.match(devBlock[1], /https:\/\/va\.vercel-scripts\.com/);
  assert.equal(proxy.includes("_vercel"), false);
});
