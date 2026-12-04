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
  const [remainingMs, setRemainingMs] = useState(TEST_MODE.durationMs);
  const [isTimerActive, setIsTimerActive] = useState(false);
  const sessionRef = useRef(null);
  const modeRef = useRef(mode);
  const submitLockRef = useRef(false);

  const shouldEnable = mode === CHECKER_MODES.TEST;

  if (shouldEnable && clientReady && !hydrated) {
    const stored = parseStoredSession(storedRaw);
    const next = stored && !stored.submitted ? stored : createTestSession();
    setSession(next);
    setHydrated(true);
    setIsTimerActive(Boolean(next.started && next.endsAt));
  } else if (!shouldEnable && hydrated) {
    setHydrated(false);
  }

  const refreshRemaining = useCallback((targetSession) => {
    if (!targetSession) {
      setRemainingMs(TEST_MODE.durationMs);
      return;
    }
    if (!targetSession?.started || !targetSession.endsAt) {
      setRemainingMs(TEST_MODE.durationMs);
      return;
    }
    const ms = Math.max(0, targetSession.endsAt - Date.now());
    setRemainingMs(ms);
  }, []);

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

  useEffect(() => {
    if (!session || session.submitted || !session.started || !session.endsAt) {
      return;
    }
    refreshRemaining(session);
    const interval = setInterval(() => refreshRemaining(session), 1000);
    return () => clearInterval(interval);
  }, [session?.id, session?.submitted, session?.endsAt, session?.started, refreshRemaining]);

  const commit = useCallback((next) => {
    sessionRef.current = next;
    writeStoredSession(next);
    setSession(next);
    return next;
  }, []);

  const startNewSession = useCallback(() => {
    const next = createTestSession();
    submitLockRef.current = false;
    setIsTimerActive(Boolean(next.started && next.endsAt));
    setRemainingMs(TEST_MODE.durationMs);
    return commit(next);
  }, [commit]);

  const startTimer = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    if (current.started && current.endsAt) return;
    const now = Date.now();
    const endsAt = now + TEST_MODE.durationMs;
    const next = { ...current, started: true, endsAt };
    setIsTimerActive(true);
    refreshRemaining(next);
    commit(next);
  }, [commit, refreshRemaining]);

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
    const next = submittedSession(current);
    if (next.endsAt) {
      setRemainingMs((prev) => Math.min(prev, Math.max(0, next.endsAt - Date.now())));
    }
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
    setSession(null);
    setRemainingMs(TEST_MODE.durationMs);
    setIsTimerActive(false);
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
