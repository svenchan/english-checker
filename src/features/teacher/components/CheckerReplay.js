"use client";

import { useCallback, useRef } from "react";
import { CHECKER_MODES } from "@/config/testMode";
import { countEffectiveWords } from "@/lib/wordCount";
import { CorrectionsPanel } from "@/features/writing-checker/components/CorrectionsPanel";
import { HighlightedText } from "@/features/writing-checker/components/HighlightedText";
import { useMistakeHighlight } from "@/features/writing-checker/hooks/useMistakeHighlight";

export function CheckerReplay({ check }) {
  const mode =
    check?.mode === CHECKER_MODES.TEST ? CHECKER_MODES.TEST : CHECKER_MODES.PRACTICE;
  const studentText = check?.studentText ?? "";
  const feedback = check?.feedback ?? null;
  const mistakeHighlight = useMistakeHighlight(studentText, feedback?.mistakes);
  const surfaceRef = useRef(null);
  const isTestMode = mode === CHECKER_MODES.TEST;
  const topicText = (check?.topicText || feedback?.topicText || "").trim();
  const wordCount = countEffectiveWords(studentText);
  const countChipClass = isTestMode
    ? "border-red-200 text-red-800"
    : "border-sky-200 text-sky-800";

  const focusMistakeInWriting = useCallback((mistakeId) => {
    const root = surfaceRef.current;
    if (!root || !mistakeId) return;
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(mistakeId)
      : String(mistakeId).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const target = root.querySelector(`[data-mistake-id="${escaped}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  if (!check) {
    return (
      <p className="px-6 py-12 text-center text-sm text-gray-500">
        左の一覧から提出を選んでください。
      </p>
    );
  }

  const reviewTokens = mistakeHighlight.tokens;

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        {topicText && (
          <div className="shrink-0 px-8 pt-6">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">お題</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-base font-semibold text-slate-900">
              {topicText}
            </p>
          </div>
        )}

        <div ref={surfaceRef} className="min-h-[8rem] min-w-0 flex-1 overflow-y-auto">
          <div className="whitespace-pre-wrap break-words px-8 py-8 text-lg leading-8 text-slate-900">
            {reviewTokens && reviewTokens.length > 0 ? (
              <HighlightedText
                tokens={reviewTokens}
                activeMistakeId={mistakeHighlight.selectedMistakeId}
                onMistakeClick={mistakeHighlight.handleHighlightClick}
                appearance="underline"
                activeTone={isTestMode ? "red" : "blue"}
              />
            ) : (
              <span>{studentText}</span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center border-t border-slate-200 bg-white px-4 py-3">
          <span className={`rounded-full border bg-white px-3 py-1.5 text-sm font-medium ${countChipClass}`}>
            {wordCount}語 · {studentText.length}/400
          </span>
        </div>
      </div>

      <CorrectionsPanel
        feedback={feedback}
        studentText={studentText}
        mistakeHighlight={mistakeHighlight}
        mode={mode}
        allowContentFetch={false}
        onSelectMistake={focusMistakeInWriting}
      />
    </div>
  );
}
