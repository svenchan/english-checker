const SAVED_CHECKS = Symbol.for("english-checker.savedChecks");

if (!Array.isArray(globalThis[SAVED_CHECKS])) {
  globalThis[SAVED_CHECKS] = [];
}

export const savedChecks = globalThis[SAVED_CHECKS];

export function resetSavedChecks() {
  savedChecks.length = 0;
}

export async function saveCheck(row) {
  savedChecks.push(row);
  return "saved-check-id";
}
