import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true
});

const { sanitizeClientInput } = await import("../../src/lib/clientSanitize.js");

test("removes script tags while preserving safe text", () => {
  const unsafe = "Hello <script>alert('xss')</script> world";
  const sanitized = sanitizeClientInput(unsafe);

  assert.equal(sanitized.includes("<script"), false);
  assert.equal(sanitized, "Hello  world");
});

test("normalizes whitespace without trimming by default", () => {
  const input = "  Line one\r\nLine two  ";
  const sanitized = sanitizeClientInput(input);

  assert.equal(sanitized, "  Line one\nLine two  ");
});

test("allows optional trimming", () => {
  const input = "  keep me tidy  \n";
  const sanitized = sanitizeClientInput(input, { trim: true });

  assert.equal(sanitized, "keep me tidy");
});

test("script and style removal keeps surrounding text byte-for-byte", () => {
  const cases = [
    ["<style>body{color:red}</style>", ""],
    ["a<style>x</style>b", "ab"],
    ["  <script>x</script>\ttext", "  \ttext"],
    ['<script src="evil.js">alert(1)</script>ok', "ok"],
    ["<SCRIPT>x</SCRIPT>", ""],
    ['<Script type="text/javascript">x</sCrIpT> tail', " tail"],
    ["<style type=\"text/css\">\nbody{}\n</style>", ""],
    ["pre <script>a</script> mid <style>b</style> post", "pre  mid  post"],
    ["<div>hi</div>", " hi "],
    ["tab\t<script>\talert(1)\t</script>\tend", "tab\t\tend"],
    ["line\n<script>\nalert(1)\n</script>\nnext", "line\n\nnext"],
    ["  <STYLE>x</STYLE>  <SCRIPT>y</SCRIPT>\t", "    \t"],
    ["mix\u0000<script>x</script>\u00A0end", "mix end"],
    ["  <script>x</script>  ", "    "],
    ["<<<script>x</script>>>", " >"],
    ["<script>unclosed", " unclosed"],
    ["keep <br> break", "keep   break"]
  ];

  for (const [input, expected] of cases) {
    assert.equal(sanitizeClientInput(input), expected);
  }

  assert.equal(sanitizeClientInput("  <script>x</script>\ttext", { trim: true }), "text");
});
