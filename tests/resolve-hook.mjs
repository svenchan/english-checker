import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const srcRoot = fileURLToPath(new URL("../src/", import.meta.url));

function fileForAlias(specifier) {
  const base = path.join(srcRoot, specifier.slice(2));
  const candidates = [base, `${base}.js`, `${base}.ts`, `${base}.tsx`, `${base}.mjs`];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

/**
 * Lets node:test import the App Router check handler.
 * Next resolves extensionless `@/` imports and `next/server`; Node ESM does not.
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return nextResolve("next/server.js", context);
  }
  if (specifier.startsWith("@/")) {
    const fileUrl = fileForAlias(specifier);
    if (fileUrl) return nextResolve(fileUrl, context);
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !path.extname(specifier)
  ) {
    return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
}
