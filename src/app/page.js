// app/page.js
"use client";

import { useEffect, useRef, useState, useCallback, useSyncExternalStore } from "react";
import { useChecker } from "../features/writing-checker/hooks/useChecker";
import { Header } from "../features/writing-checker/components/Header";
import { WritingInput } from "../features/writing-checker/components/WritingInput";
import { CorrectionsPanel } from "../features/writing-checker/components/CorrectionsPanel";
import { useMistakeHighlight } from "../features/writing-checker/hooks/useMistakeHighlight";
import {
  createDefaultTopicState,
  deriveTopicText
} from "../features/writing-checker/lib/topicState";
import { useTestSession } from "../features/writing-checker/hooks/useTestSession";
import { CHECKER_MODES, TEST_MODE } from "@/config/testMode";
import { GuestLimitDialog } from "../features/writing-checker/components/GuestLimitDialog";
import { countEffectiveWords } from "../lib/wordCount";
import {
  getCheckCooldownSnapshot,
  parseCooldownSnapshot
} from "../features/writing-checker/lib/checkCooldown";
import {
  getClientReadySnapshot,
  getServerReadySnapshot,
  readStoredUiMode,
  subscribeBrowserStore,
  writeStoredUiMode
} from "../features/writing-checker/lib/testSession";

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function cooldownRemainingMs() {
  const parsed = parseCooldownSnapshot(getCheckCooldownSnapshot());
  return (parsed?.remainingSeconds ?? 0) * 1000;
}

export default function Page() {
  const {
    studentText,
    setStudentText,
    isChecking,
    feedback,
    submissionId,
    checkError,
    cooldown,
    checkWriting,
    reset,
    guestDialog,
    guestDialogMessage,
    guestLimitNote,
    closeGuestDialog
  } = useChecker();
  const [topic, setTopic] = useState(() => createDefaultTopicState());
  const clientReady = useSyncExternalStore(
    subscribeBrowserStore,
    getClientReadySnapshot,
    getServerReadySnapshot
  );
  const storedMode = useSyncExternalStore(
    subscribeBrowserStore,
    readStoredUiMode,
    () => CHECKER_MODES.PRACTICE
  );
  const [mode, setMode] = useState(CHECKER_MODES.PRACTICE);
  const [appliedStoredMode, setAppliedStoredMode] = useState(false);
  const {
    session: testSession,
    remainingMs,
    startNewSession,
    startTimer,
    updateDraft,
    markSubmitted,
    beginSubmit,
    clearInFlight
  } = useTestSession(mode);
  const surfaceRef = useRef(null);

  const mistakeHighlight = useMistakeHighlight(studentText, feedback?.mistakes);
  const focusMistakeInWriting = useCallback((mistakeId) => {
    const root = surfaceRef.current;
    if (!root || !mistakeId) return;
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(mistakeId)
      : String(mistakeId).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const target = root.querySelector(`[data-mistake-id="${escaped}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  const previousModeRef = useRef(mode);
  const appliedModeRef = useRef(false);
  const submitRef = useRef(async () => {});
  const autoStartedRef = useRef(null);
  const sessionRef = useRef(testSession);
  const textRef = useRef(studentText);

  if (clientReady && !appliedStoredMode) {
    setAppliedStoredMode(true);
    if (storedMode !== mode) setMode(storedMode);
  }

  if (
    clientReady &&
    mode === CHECKER_MODES.TEST &&
    testSession?.started &&
    !testSession.submitted &&
    !studentText &&
    testSession.draft
  ) {
    setStudentText(testSession.draft);
  }

  useEffect(() => {
    sessionRef.current = testSession;
    textRef.current = studentText;
  });

  useEffect(() => {
    if (!clientReady) return;
    writeStoredUiMode(mode);
  }, [clientReady, mode]);

  useEffect(() => {
    if (!clientReady) return;
    if (!appliedModeRef.current) {
      appliedModeRef.current = true;
      previousModeRef.current = mode;
      return;
    }
    if (previousModeRef.current !== mode) {
      const enteredTimeAttack =
        mode === CHECKER_MODES.TEST &&
        previousModeRef.current === CHECKER_MODES.PRACTICE;
      const returnedToPractice =
        mode === CHECKER_MODES.PRACTICE &&
        previousModeRef.current === CHECKER_MODES.TEST;
      if (enteredTimeAttack || returnedToPractice) {
        reset();
      }
      previousModeRef.current = mode;
    }
  }, [clientReady, mode, reset]);

  useEffect(() => {
    const flush = () => {
      if (mode !== CHECKER_MODES.TEST) return;
      updateDraft(textRef.current);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [mode, updateDraft]);

  const handleModeChange = (nextMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
  };

  const handleReset = () => {
    reset();
  };

  const handlePracticeSubmit = async () => {
    const topicText = deriveTopicText(topic);
    await checkWriting({ topicText, mode: CHECKER_MODES.PRACTICE });
  };

  const handleStudentTextChange = (value) => {
    setStudentText(value);
    textRef.current = value;
    if (mode === CHECKER_MODES.TEST) {
      updateDraft(value);
    }
  };

  const handleTestSubmit = useCallback(
    async (trigger = "manual") => {
      const current = sessionRef.current;
      if (
        mode !== CHECKER_MODES.TEST ||
        !current?.started ||
        current.submitted
      ) {
        return;
      }
      if (trigger === "auto" && current.inFlight) return;

      let textToSend = trigger === "auto" ? (current.draft || "") : textRef.current;
      if (trigger === "auto") {
        if (current.endsAt != null && current.endsAt > Date.now()) {
          await sleep(current.endsAt - Date.now());
        }
        const sessionId = current.id;
        let latest = sessionRef.current;
        if (!latest || latest.id !== sessionId || latest.submitted || latest.inFlight) return;
        for (let attempt = 0; attempt < 4 && cooldownRemainingMs() > 0; attempt += 1) {
          await sleep(cooldownRemainingMs() + 50);
          latest = sessionRef.current;
          if (!latest || latest.id !== sessionId || latest.submitted) return;
        }
        if (cooldownRemainingMs() > 0) return;
        latest = sessionRef.current;
        if (!latest || latest.id !== sessionId || latest.submitted || latest.inFlight) return;
        textToSend = latest.draft || "";
        if (countEffectiveWords(textToSend) === 0) {
          reset();
          startNewSession();
          return;
        }
      } else if (countEffectiveWords(textToSend) === 0) {
        return;
      }

      const locked = beginSubmit();
      if (!locked) return;

      try {
        const result = await checkWriting({
          text: textToSend,
          topicText: locked.topic,
          mode: CHECKER_MODES.TEST,
          metadata: {
            trigger,
            testSessionId: locked.id
          }
        });
        if (result) {
          markSubmitted();
        } else {
          clearInFlight();
        }
      } catch (error) {
        clearInFlight();
        console.error("テストモードの提出に失敗しました", error);
      }
    },
    [beginSubmit, checkWriting, clearInFlight, markSubmitted, mode, reset, startNewSession]
  );

  useEffect(() => {
    submitRef.current = handleTestSubmit;
  });

  const expirySessionId = testSession?.id ?? null;
  const expiryEndsAt = testSession?.endsAt ?? null;
  const expirySubmitted = testSession?.submitted === true;
  const expiryStarted = testSession?.started === true;
  const expiryInFlight = testSession?.inFlight === true;

  useEffect(() => {
    if (!clientReady) return;
    const session = sessionRef.current;
    if (!session || session.submitted || !session.started || !session.endsAt) return;
    if (session.inFlight) return;
    if (autoStartedRef.current === session.id) return;

    const remaining = Math.max(0, session.endsAt - Date.now());
    const fire = () => {
      if (autoStartedRef.current === session.id) return;
      autoStartedRef.current = session.id;
      void submitRef.current("auto");
    };
    if (remaining <= 0) {
      fire();
      return;
    }
    const timeout = setTimeout(fire, remaining);
    return () => clearTimeout(timeout);
  }, [clientReady, expirySessionId, expiryEndsAt, expirySubmitted, expiryStarted, expiryInFlight]);

  const handleCheck = async () => {
    if (mode === CHECKER_MODES.TEST) {
      await handleTestSubmit("manual");
    } else {
      await handlePracticeSubmit();
    }
  };

  const handleTestSessionRestart = () => {
    if (mode === CHECKER_MODES.TEST) {
      startNewSession();
    }
  };

  const handleExitTimeAttack = () => {
    reset();
    startNewSession();
  };

  return (
    <div className="h-screen bg-white">
      <div className="flex h-full min-h-0 flex-col md:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
          <Header
            mode={mode}
            showBrand={false}
            onModeChange={handleModeChange}
            testTimer={
              mode === CHECKER_MODES.TEST
                ? {
                    remainingMs,
                    started: Boolean(testSession?.started),
                    submitted: Boolean(testSession?.submitted)
                  }
                : null
            }
          />
            <WritingInput
              layout="split"
              surfaceRef={surfaceRef}
              mistakeHighlight={mistakeHighlight}
              mode={mode}
              testSession={mode === CHECKER_MODES.TEST ? testSession : null}
              remainingMs={mode === CHECKER_MODES.TEST ? remainingMs : TEST_MODE.durationMs}
              onTestSessionRestart={handleTestSessionRestart}
              onTestTimerStart={startTimer}
              onExitTimeAttack={handleExitTimeAttack}
              text={studentText}
              onChange={handleStudentTextChange}
              onCheck={handleCheck}
              isChecking={isChecking}
              cooldown={cooldown}
              checkError={checkError}
              guestLimitNote={guestLimitNote}
              isDisabled={!!feedback}
              feedback={feedback}
              onReset={handleReset}
              topic={topic}
              onTopicChange={mode === CHECKER_MODES.PRACTICE ? setTopic : undefined}
            />
        </div>
        <CorrectionsPanel
          feedback={feedback}
          studentText={studentText}
          submissionId={submissionId}
          mistakeHighlight={mistakeHighlight}
          mode={mode}
          isChecking={isChecking}
          allowContentFetch
          onSelectMistake={focusMistakeInWriting}
        />
      </div>
      <GuestLimitDialog
        open={Boolean(guestDialog)}
        message={guestDialogMessage}
        onClose={closeGuestDialog}
      />
    </div>
  );
}
