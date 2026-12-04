import test from "node:test";
import assert from "node:assert/strict";
import {
  GUEST_LIMIT_WARNING_MESSAGE,
  guestLimitDialogForCheck,
  guestLimitFinalMessage,
  rememberGuestWarning,
  wasGuestWarningShown
} from "../../src/features/writing-checker/lib/guestLimitNotice.js";

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    }
  };
}

const TOKYO_RESET = "2026-12-04T15:00:00.000Z";

test("remaining 3 triggers the warning once per period", () => {
  const storage = memoryStorage();
  const limit = { limit: 20, used: 17, remaining: 3, resetAt: TOKYO_RESET };

  assert.equal(guestLimitDialogForCheck(limit, storage), "warning");
  assert.equal(GUEST_LIMIT_WARNING_MESSAGE, "本日のチェックはあと3回です。回数は0:00にリセットされます。");
  assert.equal(wasGuestWarningShown(storage, TOKYO_RESET), false);

  rememberGuestWarning(storage, TOKYO_RESET);
  assert.equal(wasGuestWarningShown(storage, TOKYO_RESET), true);
  assert.equal(guestLimitDialogForCheck(limit, storage), null);
  assert.equal(guestLimitDialogForCheck({ ...limit, remaining: 2 }, storage), null);
  assert.equal(guestLimitDialogForCheck({ ...limit, remaining: 4 }, storage), null);

  const nextPeriod = "2026-12-05T15:00:00.000Z";
  assert.equal(
    guestLimitDialogForCheck({ ...limit, resetAt: nextPeriod }, storage),
    "warning"
  );
});

test("remaining 0 is the final notice, and the cap number and local date come from the payload", () => {
  const storage = memoryStorage();
  const limit = { limit: 20, used: 20, remaining: 0, resetAt: TOKYO_RESET };
  assert.equal(guestLimitDialogForCheck(limit, storage), "final");
  assert.equal(
    guestLimitFinalMessage(20, TOKYO_RESET, "Asia/Tokyo"),
    "本日のチェックは20回までです。次は12月5日 0:00以降に利用できます。"
  );
  assert.equal(
    guestLimitFinalMessage(4, TOKYO_RESET, "Asia/Tokyo"),
    "本日のチェックは4回までです。次は12月5日 0:00以降に利用できます。"
  );
  assert.equal(
    guestLimitFinalMessage(20, TOKYO_RESET, "UTC"),
    "本日のチェックは20回までです。次は12月4日 0:00以降に利用できます。"
  );
});
