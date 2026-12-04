import { browserTimeZone, GUEST_TIME_ZONE_HEADER } from "../../../lib/guestTimeZone.js";

let snapshot = null;
let started = false;
const listeners = new Set();

export function getGuestLimitSnapshot() {
  return snapshot;
}

export function getServerGuestLimitSnapshot() {
  return null;
}

function emit(next) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

/**
 * Page-load read of the guest limit. Does not reserve a check.
 * The snapshot stays null until the response arrives, so server and client
 * render the same empty state.
 */
export function subscribeGuestLimit(listener) {
  listeners.add(listener);
  if (!started && typeof window !== "undefined") {
    started = true;
    const timeZone = browserTimeZone();
    const url = `/api/guest-limit?timeZone=${encodeURIComponent(timeZone)}`;
    fetch(url, { headers: { [GUEST_TIME_ZONE_HEADER]: timeZone } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const limit = data?.guestLimit;
        if (limit && typeof limit === "object") emit(limit);
      })
      .catch(() => {});
  }
  return () => listeners.delete(listener);
}
