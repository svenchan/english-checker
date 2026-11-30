const mockUrl = new URL("./mocks/saveCheck.mjs", import.meta.url).href;

function isRealSaveCheck(specifier) {
  return (
    specifier === "@/lib/saveCheck" ||
    specifier.endsWith("/src/lib/saveCheck.js") ||
    specifier.endsWith("/src/lib/saveCheck")
  );
}

/**
 * Test hook: the check route imports @/lib/saveCheck. Point that at the
 * in-memory mock so a test can see the metrics passed to saveCheck.
 */
export async function resolve(specifier, context, nextResolve) {
  if (isRealSaveCheck(specifier)) {
    return {
      format: "module",
      shortCircuit: true,
      url: mockUrl
    };
  }
  return nextResolve(specifier, context);
}
