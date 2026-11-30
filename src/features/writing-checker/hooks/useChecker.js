// hooks/useChecker.js
"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { CHECKER_MODES } from "@/config/testMode";
import { submitWritingCheck } from "../services/checkingService";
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
  const [checkError, setCheckError] = useState("");
  const checkingRef = useRef(false);
  const cooldownSnapshot = useSyncExternalStore(
    subscribeCheckCooldown,
    getCheckCooldownSnapshot,
    getServerCheckCooldownSnapshot
  );
  const storedCooldown = parseCooldownSnapshot(cooldownSnapshot);
  const cooldown = storedCooldown?.remainingSeconds ?? 0;
  const visibleError = storedCooldown?.message || checkError;

  const checkWriting = async (options = {}) => {
    const {
      topicText = null,
      mode = CHECKER_MODES.PRACTICE,
      metadata = {}
    } = options;

    if (checkingRef.current || isChecking || cooldown > 0) return null;
    if (mode === CHECKER_MODES.PRACTICE && !studentText.trim()) return null;

    checkingRef.current = true;
    setIsChecking(true);
    setFeedback(null);
    setCheckError("");

    try {
      const payload = {
        text: studentText,
        topicText: topicText ?? null,
        mode,
        ...metadata
      };
      const parsed = await submitWritingCheck(payload);
      const feedbackPayload = parsed?.feedback ?? parsed;
      const success = interpretCheckSuccess(parsed);
      if (success.cooldownUntil) {
        persistCheckCooldown(browserStorage(), { until: success.cooldownUntil, message: "" });
      } else {
        clearCheckCooldown(browserStorage());
      }
      setFeedback(feedbackPayload);
      return feedbackPayload;
    } catch (err) {
      console.error("Error checking writing:", err);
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
  };

  const reset = () => {
    setStudentText("");
    setFeedback(null);
  };

  return {
    studentText,
    setStudentText,
    isChecking,
    feedback,
    checkError: visibleError,
    cooldown,
    checkWriting,
    reset
  };
}
