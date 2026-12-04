// hooks/useChecker.js
"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ERRORS } from "@/config/errors";
import { CHECKER_MODES } from "@/config/testMode";
import { browserTimeZone } from "@/lib/guestTimeZone";
import { submitWritingCheck } from "../services/checkingService";
import {
  GUEST_LIMIT_WARNING_MESSAGE,
  guestLimitDialogForCheck,
  guestLimitFinalMessage,
  rememberGuestWarning
} from "../lib/guestLimitNotice";
import {
  getGuestLimitSnapshot,
  getServerGuestLimitSnapshot,
  subscribeGuestLimit
} from "../lib/guestLimitStore";
import {
  clearCheckCooldown,
  getCheckCooldownSnapshot,
  getServerCheckCooldownSnapshot,
  interpretCheckFailure,
  interpretCheckSuccess,
  parseCooldownSnapshot,
  persistCheckCooldown,
  subscribeCheckCooldown
} from "../lib/checkCooldown";

function browserStorage() {
  if (typeof window === "undefined") return null;
  return window.sessionStorage;
}

export function useChecker() {
  const [studentText, setStudentText] = useState("");
  const [isChecking, setIsChecking] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [submissionId, setSubmissionId] = useState(null);
  const [checkError, setCheckError] = useState("");
  const [checkedLimit, setCheckedLimit] = useState(null);
  const [dialogOverride, setDialogOverride] = useState(null);
  const [loadFinalClosed, setLoadFinalClosed] = useState(false);
  const [guestLimitNote, setGuestLimitNote] = useState("");
  const checkingRef = useRef(false);
  const studentTextRef = useRef("");
  const checkedLimitRef = useRef(null);
  const loadedLimit = useSyncExternalStore(
    subscribeGuestLimit,
    getGuestLimitSnapshot,
    getServerGuestLimitSnapshot
  );
  const cooldownSnapshot = useSyncExternalStore(
    subscribeCheckCooldown,
    getCheckCooldownSnapshot,
    getServerCheckCooldownSnapshot
  );
  const storedCooldown = parseCooldownSnapshot(cooldownSnapshot);
  const cooldown = storedCooldown?.remainingSeconds ?? 0;
  const visibleError = storedCooldown?.message || checkError;
  const activeLimit = checkedLimit || loadedLimit;
  const showLoadedFinal =
    !loadFinalClosed &&
    !checkedLimit &&
    Number(loadedLimit?.remaining) === 0;
  const guestDialog = dialogOverride || (showLoadedFinal ? "final" : null);
  const guestDialogMessage = !guestDialog || !activeLimit
    ? ""
    : guestDialog === "warning"
      ? GUEST_LIMIT_WARNING_MESSAGE
      : guestLimitFinalMessage(activeLimit.limit, activeLimit.resetAt, browserTimeZone());

  const closeGuestDialog = useCallback(() => {
    if (guestDialog === "warning" && activeLimit?.resetAt) {
      rememberGuestWarning(browserStorage(), activeLimit.resetAt);
    }
    if (guestDialog === "final" && activeLimit) {
      setGuestLimitNote(
        guestLimitFinalMessage(activeLimit.limit, activeLimit.resetAt, browserTimeZone())
      );
      setLoadFinalClosed(true);
    }
    setDialogOverride(null);
  }, [activeLimit, guestDialog]);

  useEffect(() => {
    studentTextRef.current = studentText;
    checkedLimitRef.current = checkedLimit;
  });

  const applyCountedLimit = (limit) => {
    if (!limit || typeof limit !== "object") return;
    setCheckedLimit(limit);
    const kind = guestLimitDialogForCheck(limit, browserStorage());
    if (kind === "warning") {
      rememberGuestWarning(browserStorage(), limit.resetAt);
      setDialogOverride("warning");
    } else if (kind === "final") {
      setDialogOverride("final");
    }
  };

  const checkWriting = useCallback(async (options = {}) => {
    const {
      topicText = null,
      mode = CHECKER_MODES.PRACTICE,
      metadata = {},
      text: textOverride
    } = options;
    const text = typeof textOverride === "string" ? textOverride : studentTextRef.current;

    const cooling = parseCooldownSnapshot(getCheckCooldownSnapshot());
    if (checkingRef.current || (cooling?.remainingSeconds ?? 0) > 0) return null;
    if (mode === CHECKER_MODES.PRACTICE && !text.trim()) return null;

    const knownLimit = checkedLimitRef.current || getGuestLimitSnapshot();
    if (knownLimit && Number(knownLimit.remaining) === 0) {
      if (checkedLimitRef.current !== knownLimit) setCheckedLimit(knownLimit);
      setDialogOverride("final");
      return null;
    }

    checkingRef.current = true;
    setIsChecking(true);
    setFeedback(null);
    setSubmissionId(null);
    setCheckError("");

    try {
      const payload = {
        text,
        topicText: topicText ?? null,
        mode,
        ...metadata
      };
      const parsed = await submitWritingCheck(payload);
      const feedbackPayload = parsed?.feedback ?? parsed;
      const nextSubmissionId = typeof parsed?.submissionId === "string" ? parsed.submissionId : null;
      const countedCheck = feedbackPayload?.status !== "too_short";
      if (parsed?.guestLimit && countedCheck) {
        applyCountedLimit(parsed.guestLimit);
      } else if (parsed?.guestLimit) {
        setCheckedLimit(parsed.guestLimit);
        if (Number(parsed.guestLimit.remaining) === 0) setDialogOverride("final");
      }
      const success = interpretCheckSuccess(parsed);
      if (success.cooldownUntil) {
        persistCheckCooldown(browserStorage(), { until: success.cooldownUntil, message: "" });
      } else {
        clearCheckCooldown(browserStorage());
      }
      setSubmissionId(nextSubmissionId);
      setFeedback(feedbackPayload);
      return feedbackPayload;
    } catch (err) {
      console.error("Error checking writing:", err);
      const payload = err?.payload && typeof err.payload === "object" ? err.payload : {};
      if (Number(err?.status) === 503 && payload.error === ERRORS.GUEST_DAILY_LIMIT_REACHED) {
        clearCheckCooldown(browserStorage());
        if (payload.guestLimit && typeof payload.guestLimit === "object") {
          setCheckedLimit(payload.guestLimit);
        }
        setDialogOverride("final");
        return null;
      }
      const failure = interpretCheckFailure(err);
      if (failure.rateLimited && failure.cooldownUntil) {
        persistCheckCooldown(browserStorage(), {
          until: failure.cooldownUntil,
          message: failure.message
        });
      } else {
        clearCheckCooldown(browserStorage());
        setCheckError(failure.message);
      }
      return null;
    } finally {
      checkingRef.current = false;
      setIsChecking(false);
    }
  }, []);

  const reset = () => {
    setStudentText("");
    setFeedback(null);
    setSubmissionId(null);
  };

  return {
    studentText,
    setStudentText,
    isChecking,
    feedback,
    submissionId,
    checkError: visibleError,
    cooldown,
    checkWriting,
    reset,
    guestDialog,
    guestDialogMessage,
    guestLimitNote,
    closeGuestDialog
  };
}
