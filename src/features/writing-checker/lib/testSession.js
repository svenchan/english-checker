import { CHECKER_MODES, TEST_MODE } from "../../../config/testMode.js";
import { flattenTopicPresets } from "../../../config/topicPresets.js";
import { MAX_CHAR_COUNT } from "../constants.js";
import { countEffectiveWords } from "../../../lib/wordCount.js";

const PRESET_TOPICS = flattenTopicPresets().map((topic) => topic.label);

function randomId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `test_${Date.now()}_${suffix}`;
  }
  return `test_${Date.now()}`;
}

export function pickRandomTestTopic() {
  if (!PRESET_TOPICS.length) {
    return "Write about your favorite memory.";
  }
  const index = Math.floor(Math.random() * PRESET_TOPICS.length);
  return PRESET_TOPICS[index];
}

/**
 * Drafts live on the session object in sessionStorage only.
 * Anything past 400 characters is dropped, same as the textarea.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeDraft(value) {
  if (typeof value !== "string") return "";
  return value.length > MAX_CHAR_COUNT ? value.slice(0, MAX_CHAR_COUNT) : value;
}

export function createTestSession(overrides = {}) {
  const now = Date.now();
  const startedAt = overrides.startedAt ?? now;
  const topic = (overrides.topic && overrides.topic.trim()) || pickRandomTestTopic();
  const hasStarted = overrides.started ?? false;
  const endsAt = overrides.endsAt ?? (hasStarted ? startedAt + TEST_MODE.durationMs : null);
  return {
    id: overrides.id || randomId(),
    topic,
    startedAt,
    endsAt,
    submitted: overrides.submitted ?? false,
    started: hasStarted,
    draft: normalizeDraft(overrides.draft),
    inFlight: overrides.inFlight === true
  };
}

export function isValidTestSession(candidate) {
  if (!candidate || typeof candidate !== "object") return false;
  if (typeof candidate.topic !== "string" || !candidate.topic.trim()) return false;
  if (!Number.isFinite(candidate.startedAt)) return false;
  if (candidate.endsAt !== null) {
    if (!Number.isFinite(candidate.endsAt)) return false;
    if (candidate.startedAt > candidate.endsAt) return false;
  }
  if (typeof candidate.started !== "boolean") return false;
  if (typeof candidate.submitted !== "boolean") return false;
  if (candidate.draft != null && typeof candidate.draft !== "string") return false;
  if (candidate.inFlight != null && typeof candidate.inFlight !== "boolean") return false;
  return typeof candidate.id === "string" && Boolean(candidate.id.trim());
}

/**
 * A stored session from before drafts existed has no `draft` or `inFlight`.
 * Those fields stay optional. A draft longer than 400 characters is truncated.
 * @param {unknown} candidate
 */
export function normalizeStoredSession(candidate) {
  if (!isValidTestSession(candidate)) return null;
  return {
    ...candidate,
    draft: normalizeDraft(candidate.draft),
    inFlight: candidate.inFlight === true
  };
}

export function withDraft(session, text) {
  if (!session) return session;
  return { ...session, draft: normalizeDraft(text) };
}

/** Successful submit drops the draft so a reload cannot send it again. */
export function submittedSession(session) {
  if (!session) return session;
  return { ...session, submitted: true, draft: "", inFlight: false };
}

/**
 * What a reload, or the timer reaching zero, should do with one session.
 *
 * - `restore`: the timer is still running. Put the draft back. Do not submit.
 * - `reset`: the timer is over and the draft has no effective words. Drop the
 *   session and return to the start screen. Do not call `/api/check`.
 * - `submit`: the timer is over and the draft has at least one effective word.
 *   Submit that draft once. 1–14 words are checked and left unscored; 15 or
 *   more are scored. The route decides the score.
 * - `skip-in-flight`: a submit was already started. Do not start another.
 * - `none`: the session is missing, not started, or already submitted.
 *
 * @param {object | null | undefined} session
 * @param {number} [now]
 * @returns {"none"|"restore"|"reset"|"submit"|"skip-in-flight"}
 */
export function timeAttackExpiryPlan(session, now = Date.now()) {
  const stored = normalizeStoredSession(session);
  if (!stored || !stored.started || stored.submitted) return "none";
  if (stored.inFlight) return "skip-in-flight";
  if (stored.endsAt == null || stored.endsAt > now) return "restore";
  if (countEffectiveWords(stored.draft) === 0) return "reset";
  return "submit";
}

/**
 * How a test answer is treated once it is actually submitted.
 * Zero effective words are not submitted. 1–14 are submitted and unscored.
 * 15 or more are submitted and scored. Practice mode is not this function.
 * @param {number} wordCount
 * @returns {"reset"|"unscored"|"scored"}
 */
export function testAnswerBand(wordCount) {
  if (!Number.isFinite(wordCount) || wordCount <= 0) return "reset";
  if (wordCount < TEST_MODE.minWords) return "unscored";
  return "scored";
}

export function readStoredUiMode() {
  if (typeof window === "undefined") return CHECKER_MODES.PRACTICE;
  try {
    return window.sessionStorage.getItem(TEST_MODE.uiModeStorageKey) === CHECKER_MODES.TEST
      ? CHECKER_MODES.TEST
      : CHECKER_MODES.PRACTICE;
  } catch {
    return CHECKER_MODES.PRACTICE;
  }
}

export function writeStoredUiMode(mode) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      TEST_MODE.uiModeStorageKey,
      mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE
    );
  } catch (error) {
    console.warn("Failed to persist checker mode", error);
  }
}

export function readStoredSessionRaw() {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(TEST_MODE.storageKey) ?? "";
  } catch {
    return "";
  }
}

export function parseStoredSession(raw) {
  if (!raw || typeof raw !== "string") return null;
  try {
    return normalizeStoredSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeStoredSession(session) {
  if (typeof window === "undefined" || !session) return;
  try {
    window.sessionStorage.setItem(TEST_MODE.storageKey, JSON.stringify(session));
  } catch (error) {
    console.warn("Failed to persist test session", error);
  }
}

export function removeStoredSession() {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(TEST_MODE.storageKey);
  } catch (error) {
    console.warn("Failed to remove test session", error);
  }
}

/** useSyncExternalStore: server render has no sessionStorage. */
export function subscribeBrowserStore() {
  return () => {};
}

export function getClientReadySnapshot() {
  return true;
}

export function getServerReadySnapshot() {
  return false;
}
