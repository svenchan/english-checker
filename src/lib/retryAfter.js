/**
 * Parse a Retry-After value into whole seconds.
 * Accepts a positive number, a delta-seconds string, or an HTTP date.
 * Returns fallback when the value is missing or not in the future.
 * @param {number|string|null|undefined} value
 * @param {number} [nowMs]
 * @param {number|null} [fallback]
 * @returns {number|null}
 */
export function parseRetryAfterSeconds(value, nowMs = Date.now(), fallback = null) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.ceil(value);
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback;

    const asNumber = Number(trimmed);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return Math.ceil(asNumber);
    }

    const asDate = Date.parse(trimmed);
    if (Number.isFinite(asDate)) {
      const seconds = Math.ceil((asDate - nowMs) / 1000);
      return seconds > 0 ? seconds : fallback;
    }
  }

  return fallback;
}
