import { localMonthDay } from "../../../lib/guestTimeZone.js";

export const GUEST_LIMIT_WARNING_MESSAGE =
  "本日のチェックはあと3回です。回数は0:00にリセットされます。";

export const GUEST_LIMIT_WARNING_REMAINING = 3;
const WARNING_STORAGE_KEY = "wc_guest_limit_warning_v1";

/**
 * @param {Pick<Storage, "getItem"> | null | undefined} storage
 * @param {string | null | undefined} resetAt
 */
export function wasGuestWarningShown(storage, resetAt) {
  if (!storage || !resetAt) return false;
  try {
    return storage.getItem(WARNING_STORAGE_KEY) === String(resetAt);
  } catch {
    return false;
  }
}

/**
 * @param {Pick<Storage, "setItem"> | null | undefined} storage
 * @param {string | null | undefined} resetAt
 */
export function rememberGuestWarning(storage, resetAt) {
  if (!storage || !resetAt) return;
  try {
    storage.setItem(WARNING_STORAGE_KEY, String(resetAt));
  } catch {
    return;
  }
}

/**
 * Final notice. The cap number replaces 20 when the deployment uses another cap.
 * Month and day are resetAt in the guest's timezone.
 * @param {number | string} limit
 * @param {Date | string | number} resetAt
 * @param {string} timeZone
 */
export function guestLimitFinalMessage(limit, resetAt, timeZone) {
  const capNumber = Number(limit);
  const cap = Number.isInteger(capNumber) && capNumber > 0 ? String(capNumber) : "20";
  const monthDay = localMonthDay(resetAt, timeZone);
  if (!monthDay) {
    return `本日のチェックは${cap}回までです。次は0:00以降に利用できます。`;
  }
  return `本日のチェックは${cap}回までです。次は${monthDay.month}月${monthDay.day}日 0:00以降に利用できます。`;
}

/**
 * Warning only when exactly 3 checks remain and this period has not shown it.
 * A finished allowance is the final notice.
 * @param {{ remaining?: number, resetAt?: string } | null | undefined} guestLimit
 * @param {Pick<Storage, "getItem"> | null | undefined} storage
 * @returns {"warning" | "final" | null}
 */
export function guestLimitDialogForCheck(guestLimit, storage) {
  const remaining = Number(guestLimit?.remaining);
  if (remaining === 0) return "final";
  if (
    remaining === GUEST_LIMIT_WARNING_REMAINING &&
    !wasGuestWarningShown(storage, guestLimit?.resetAt)
  ) {
    return "warning";
  }
  return null;
}
