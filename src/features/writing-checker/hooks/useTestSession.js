"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CHECKER_MODES, TEST_MODE } from "@/config/testMode";
import {
  createTestSession,
  getClientReadySnapshot,
  getServerReadySnapshot,
  normalizeDraft,
  parseStoredSession,
  readStoredSessionRaw,
  removeStoredSession,
  subscribeBrowserStore,
  submittedSession,
  withDraft,
  writeStoredSession
} from "../lib/testSession";

export function useTestSession(mode) {
  const clientReady = useSyncExternalStore(
    subscribeBrowserStore,
    getClientReadySnapshot,
    getServerReadySnapshot
  );
  const storedRaw = useSyncExternalStore(
    subscribeBrowserStore,
    readStoredSessionRaw,
    () => ""
  );
  const [session, setSession] = useState(null);
  const [hydrated, setHydrated] = useState(false);
  const [nowMs, setNowMs] = useState(null);
  const sessionRef = useRef(null);
  const modeRef = useRef(mode);
  const submitLockRef = useRef(false);

  const shouldEnable = mode === CHECKER_MODES.TEST;

  if (shouldEnable && clientReady && !hydrated) {
    const stored = parseStoredSession(storedRaw);
    const next = stored && !stored.submitted ? stored : createTestSession();
    setSession(next);
    setHydrated(true);
  } else if (!shouldEnable && hydrated) {
    setHydrated(false);
  }

  useEffect(() => {
    sessionRef.current = session;
    modeRef.current = mode;
  });

  useEffect(() => {
    if (!session) return;
    const stored = parseStoredSession(readStoredSessionRaw());
    if (!stored || stored.id !== session.id) {
      writeStoredSession(session);
    }
  }, [session]);

  const sessionId = session?.id ?? null;
  const sessionSubmitted = session?.submitted === true;
  const sessionStarted = session?.started === true;
  const sessionEndsAt = session?.endsAt ?? null;
  const isTimerActive = Boolean(session?.started && session.endsAt);
  const remainingMs =
    sessionStarted && sessionEndsAt != null && nowMs != null
      ? Math.max(0, sessionEndsAt - nowMs)
      : TEST_MODE.durationMs;

  useEffect(() => {
    if (!sessionStarted || sessionSubmitted || !sessionEndsAt) {
      return;
    }
    // The 0ms sample covers a reload, while nowMs is still null. It must not
    // replace a sample from the last second, or the floored display drops
    // from 05:00 as soon as the timer starts.
    const sample = (force) => {
      const current = sessionRef.current;
      if (
        !current ||
        current.id !== sessionId ||
        current.submitted ||
        !current.started ||
        current.endsAt !== sessionEndsAt
      ) {
        return;
      }
      const now = Date.now();
      setNowMs((previous) => {
        if (!force && previous != null && now - previous < 1000) return previous;
        return now;
      });
    };
    const timeoutId = setTimeout(() => sample(false), 0);
    const intervalId = setInterval(() => sample(true), 1000);
    return () => {
      clearTimeout(timeoutId);
      clearInterval(intervalId);
    };
  }, [sessionId, sessionSubmitted, sessionStarted, sessionEndsAt]);

  const commit = useCallback((next) => {
    sessionRef.current = next;
    writeStoredSession(next);
    setSession(next);
    return next;
  }, []);

  const startNewSession = useCallback(() => {
    const next = createTestSession();
    submitLockRef.current = false;
    setNowMs(Date.now());
    return commit(next);
  }, [commit]);

  const startTimer = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    if (current.started && current.endsAt) return;
    const now = Date.now();
    const endsAt = now + TEST_MODE.durationMs;
    const next = { ...current, started: true, endsAt };
    setNowMs(now);
    commit(next);
  }, [commit]);

  const updateDraft = useCallback((text) => {
    if (modeRef.current !== CHECKER_MODES.TEST) return;
    const current = sessionRef.current;
    if (!current?.started || current.submitted) return;
    const draft = normalizeDraft(text);
    if (current.draft === draft) return;
    commit(withDraft(current, draft));
  }, [commit]);

  const markSubmitted = useCallback(() => {
    const current = sessionRef.current;
    if (!current || current.submitted) return current;
    submitLockRef.current = false;
    setNowMs(Date.now());
    const next = submittedSession(current);
    return commit(next);
  }, [commit]);

  const clearInFlight = useCallback(() => {
    submitLockRef.current = false;
    const current = sessionRef.current;
    if (!current || !current.inFlight) return current;
    return commit({ ...current, inFlight: false });
  }, [commit]);

  /**
   * Sets the in-flight flag in the ref and in sessionStorage before any fetch.
   * A second caller in this tab gets null until the first finishes.
   * A flag left from a previous page load does not block a manual submit:
   * the lock ref starts false after a reload.
   */
  const beginSubmit = useCallback(() => {
    if (submitLockRef.current) return null;
    const current = sessionRef.current;
    if (!current?.started || current.submitted) return null;
    submitLockRef.current = true;
    return commit({ ...current, inFlight: true });
  }, [commit]);

  const clearSession = useCallback(() => {
    sessionRef.current = null;
    submitLockRef.current = false;
    removeStoredSession();
    setNowMs(Date.now());
    setSession(null);
    setHydrated(false);
  }, []);

  return {
    session,
    remainingMs,
    isTimerActive,
    shouldEnable,
    clientReady,
    startNewSession,
    startTimer,
    updateDraft,
    markSubmitted,
    beginSubmit,
    clearInFlight,
    clearSession
  };
}
