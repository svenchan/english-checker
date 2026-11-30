import { ERRORS } from "../../../config/errors.js";
import { parseRetryAfterSeconds } from "../../../lib/retryAfter.js";
import { COOLDOWN_SECONDS } from "../constants.js";

export const CHECK_COOLDOWN_STORAGE_KEY = "wc_check_cooldown_v1";
export const CHECK_COOLDOWN_EVENT = "wc-check-cooldown";

let cooldownTick = 0;

function notifyCheckCooldown() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHECK_COOLDOWN_EVENT));
}

const KNOWN_STUDENT_ERRORS = new Set(Object.values(ERRORS));

/**
 * Student-facing copy only. Unknown or internal strings become the retry message.
 * @param {number} status
 * @param {{ error?: unknown, details?: unknown } | null | undefined} payload
 */
export function studentFacingMessage(status, payload) {
  if (Number(status) === 429) return ERRORS.RATE_LIMIT_EXCEEDED;
  const candidate = payload?.error;
  if (typeof candidate === "string" && KNOWN_STUDENT_ERRORS.has(candidate)) {
    return candidate;
  }
  return ERRORS.SERVER_ERROR;
}

/**
 * @param {{ status?: number, payload?: object, retryAfterSeconds?: number|string|null }} error
 * @param {number} [nowMs]
 */
export function interpretCheckFailure(error, nowMs = Date.now()) {
  const status = Number(error?.status);
  const payload = error?.payload && typeof error.payload === "object" ? error.payload : {};
  const message = studentFacingMessage(status, payload);

  if (status !== 429) {
    return {
      message,
      rateLimited: false,
      retryAfterSeconds: null,
      cooldownUntil: null,
      remainingSeconds: 0
    };
  }

  const fromHeader = parseRetryAfterSeconds(error?.retryAfterSeconds, nowMs, COOLDOWN_SECONDS);
  const retryAfterSeconds = parseRetryAfterSeconds(payload.retryAfterSeconds, nowMs, fromHeader);
  return {
    message,
    rateLimited: true,
    retryAfterSeconds,
    cooldownUntil: nowMs + retryAfterSeconds * 1000,
    remainingSeconds: retryAfterSeconds
  };
}

/**
 * A successful check starts the on-page cooldown only when the server
 * reports how long the guest session must wait.
 * @param {{ retryAfterSeconds?: number|string|null } | null | undefined} data
 * @param {number} [nowMs]
 */
export function interpretCheckSuccess(data, nowMs = Date.now()) {
  const retryAfterSeconds = parseRetryAfterSeconds(data?.retryAfterSeconds, nowMs, null);
  if (!retryAfterSeconds) {
    return { retryAfterSeconds: null, cooldownUntil: null, remainingSeconds: 0 };
  }
  return {
    retryAfterSeconds,
    cooldownUntil: nowMs + retryAfterSeconds * 1000,
    remainingSeconds: retryAfterSeconds
  };
}

export function remainingCooldownSeconds(untilMs, nowMs = Date.now()) {
  if (!Number.isFinite(untilMs)) return 0;
  const remaining = Math.ceil((untilMs - nowMs) / 1000);
  return remaining > 0 ? remaining : 0;
}

/**
 * @param {Pick<Storage, "setItem"> | null | undefined} storage
 * @param {{ until: number, message?: string }} cooldown
 */
export function persistCheckCooldown(storage, cooldown) {
  if (!storage || !Number.isFinite(cooldown?.until)) return;
  try {
    storage.setItem(
      CHECK_COOLDOWN_STORAGE_KEY,
      JSON.stringify({
        until: cooldown.until,
        message: typeof cooldown.message === "string" ? cooldown.message : ""
      })
    );
  } catch {
    return;
  }
  notifyCheckCooldown();
}

/**
 * Read the deadline saved after the last server response.
 * A second reader (refresh, or a remount after switching to タイムアタック)
 * sees the same remaining seconds.
 * @param {Pick<Storage, "getItem" | "removeItem"> | null | undefined} storage
 * @param {number} [nowMs]
 */
export function readCheckCooldown(storage, nowMs = Date.now()) {
  if (!storage) return null;
  const raw = storage.getItem(CHECK_COOLDOWN_STORAGE_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    const until = Number(parsed?.until);
    const remainingSeconds = remainingCooldownSeconds(until, nowMs);
    if (remainingSeconds <= 0) {
      storage.removeItem(CHECK_COOLDOWN_STORAGE_KEY);
      return null;
    }
    return {
      until,
      message: typeof parsed?.message === "string" ? parsed.message : "",
      remainingSeconds
    };
  } catch {
    storage.removeItem(CHECK_COOLDOWN_STORAGE_KEY);
    return null;
  }
}

/**
 * @param {Pick<Storage, "removeItem"> | null | undefined} storage
 */
export function clearCheckCooldown(storage) {
  if (!storage) return;
  storage.removeItem(CHECK_COOLDOWN_STORAGE_KEY);
  notifyCheckCooldown();
}

/**
 * Snapshot for useSyncExternalStore. The tick changes once a second only
 * while a deadline is stored, so the countdown moves and an idle page does not.
 */
export function getCheckCooldownSnapshot() {
  if (typeof window === "undefined") return "";
  const raw = window.sessionStorage.getItem(CHECK_COOLDOWN_STORAGE_KEY) ?? "";
  if (!raw) return "";
  return `${cooldownTick}\n${raw}`;
}

export function getServerCheckCooldownSnapshot() {
  return "";
}

export function subscribeCheckCooldown(onChange) {
  if (typeof window === "undefined") return () => {};

  const notify = (force) => {
    const before = window.sessionStorage.getItem(CHECK_COOLDOWN_STORAGE_KEY);
    if (before) readCheckCooldown(window.sessionStorage);
    const after = window.sessionStorage.getItem(CHECK_COOLDOWN_STORAGE_KEY);
    if (!force && !after && before === after) return;
    cooldownTick += 1;
    onChange();
  };

  const onEvent = () => notify(true);
  const onInterval = () => notify(false);
  const interval = window.setInterval(onInterval, 1000);
  window.addEventListener(CHECK_COOLDOWN_EVENT, onEvent);
  return () => {
    window.clearInterval(interval);
    window.removeEventListener(CHECK_COOLDOWN_EVENT, onEvent);
  };
}

/**
 * @param {string} snapshot
 * @param {number} [nowMs]
 */
export function parseCooldownSnapshot(snapshot, nowMs = Date.now()) {
  if (!snapshot) return null;
  const newline = snapshot.indexOf("\n");
  const raw = newline === -1 ? snapshot : snapshot.slice(newline + 1);
  try {
    const parsed = JSON.parse(raw);
    const until = Number(parsed?.until);
    const remainingSeconds = remainingCooldownSeconds(until, nowMs);
    if (remainingSeconds <= 0) return null;
    return {
      until,
      message: typeof parsed?.message === "string" ? parsed.message : "",
      remainingSeconds
    };
  } catch {
    return null;
  }
}
