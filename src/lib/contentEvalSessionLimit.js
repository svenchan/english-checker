export const CONTENT_EVAL_SESSION_LIMIT_SECONDS = 15;

const WINDOW_MS = CONTENT_EVAL_SESSION_LIMIT_SECONDS * 1000;
const buckets = new Map();

export function resetContentEvalSessionLimit() {
  buckets.clear();
}

function freshStamps(stamps, now) {
  return stamps.filter((stamp) => now - stamp < WINDOW_MS);
}

/**
 * One content-evaluation call every 15 seconds for a guest session that
 * has no saved check id. This is separate from the 60-second grammar slot.
 */
export function tryConsumeContentEvalSession(sessionId, now = Date.now()) {
  if (!sessionId) {
    return { limited: false, retryAfterSeconds: 0, consumedAt: null };
  }

  const recent = freshStamps(buckets.get(sessionId) || [], now);
  if (recent.length >= 1) {
    const retryAfterSeconds = Math.max(1, Math.ceil((WINDOW_MS - (now - recent[0])) / 1000));
    buckets.set(sessionId, recent);
    return { limited: true, retryAfterSeconds, consumedAt: null };
  }

  recent.push(now);
  buckets.set(sessionId, recent);
  return { limited: false, retryAfterSeconds: 0, consumedAt: now };
}

export function releaseContentEvalSession(sessionId, consumedAt) {
  if (!sessionId || !consumedAt) return;
  const recent = buckets.get(sessionId);
  if (!recent) return;
  const index = recent.lastIndexOf(consumedAt);
  if (index >= 0) recent.splice(index, 1);
  if (recent.length === 0) buckets.delete(sessionId);
}
