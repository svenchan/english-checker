// lib/utils.js

import { MISTAKE_TYPE_LABELS, MISTAKE_TYPE_COLORS, SCORE_COLORS } from "./constants.js";
import {
  CONTENT_EVAL_BAND_LABELS,
  CONTENT_EVAL_CHECK_KEYS,
  CONTENT_EVAL_CHECK_LABELS,
  contentEvalProgressMessage,
  isLegacyContentEvaluation,
  ON_TOPIC_LABELS,
  validateContentEvaluation
} from "./contentEvaluation.js";

export function getScoreColor(score = 0) {
  if (typeof score !== "number" || !Number.isFinite(score)) return SCORE_COLORS.low;
  if (score >= 80) return SCORE_COLORS.high;
  if (score >= 60) return SCORE_COLORS.medium;
  return SCORE_COLORS.low;
}

export const LEGACY_TOO_SHORT_SCORE_LABEL = "未採点";
export const UNSCORED_SCORE_LABEL = "短すぎるため採点なし";

/** Older rows saved before short test answers were checked. */
export function isLegacyTooShort(feedback) {
  return feedback?.status === "too_short";
}

/**
 * A test answer under 15 effective words. status stays "ok", overallScore
 * is null, and unscored is true. A missing score on an error row is not this.
 */
export function isUnscoredFeedback(feedback) {
  if (!feedback || isLegacyTooShort(feedback)) return false;
  return feedback.unscored === true && feedback.status === "ok";
}

export function scoreLabel(feedback) {
  if (!feedback) return "";
  if (isLegacyTooShort(feedback)) return LEGACY_TOO_SHORT_SCORE_LABEL;
  if (isUnscoredFeedback(feedback)) return UNSCORED_SCORE_LABEL;
  if (typeof feedback.overallScore === "number") return `${feedback.overallScore}点`;
  return "";
}

export function scoreLabelClass(feedback) {
  if (!feedback) return "";
  if (isLegacyTooShort(feedback) || isUnscoredFeedback(feedback)) {
    return "text-amber-700 bg-amber-100";
  }
  if (typeof feedback.overallScore === "number") return getScoreColor(feedback.overallScore);
  return "";
}

export function getMistakeTypeLabel(type) {
  return MISTAKE_TYPE_LABELS[type] || "文法";
}

export function getMistakeTypeColor(type) {
  return MISTAKE_TYPE_COLORS[type] || "bg-blue-100 text-blue-700";
}

// Build a copy-friendly text block combining the student's text, score, mistakes, and level-up advice
export function buildCopyText(text = "", feedback) {
  let copyText = `【英文】\n${text}\n\n`;

  if (feedback) {
    if (isUnscoredFeedback(feedback)) {
      copyText += `【スコア】\n${UNSCORED_SCORE_LABEL}\n\n`;
    } else if (typeof feedback.overallScore === "number") {
      copyText += `【スコア】\n${feedback.overallScore}点\n\n`;
    }

    if (Array.isArray(feedback.mistakes) && feedback.mistakes.length > 0) {
      copyText += `【間違い】\n`;
      feedback.mistakes.forEach((mistake, idx) => {
        const original = mistake?.original ?? "";
        const corrected = mistake?.corrected ?? "";
        const explanation = mistake?.explanation ?? "";
        copyText += `\n${idx + 1}. ${original} → ${corrected}\n`;
        if (explanation) {
          copyText += `   説明: ${explanation}\n`;
        }
      });
    } else {
      copyText += `【間違い】\nなし - 完璧です！\n`;
    }

    const contentEvaluation = validateContentEvaluation(feedback.contentEvaluation);
    if (contentEvaluation) {
      copyText = appendContentEvaluation(copyText, contentEvaluation);
    } else if (feedback.topicFeedback) {
      copyText += `\n【テーマフィードバック】\n`;
      if (feedback.topicFeedback.onTopicSummary) {
        copyText += `${feedback.topicFeedback.onTopicSummary}\n`;
      }
      if (feedback.topicFeedback.prepChecklist) {
        const checklist = feedback.topicFeedback.prepChecklist;
        const labelMap = {
          point: "P",
          reason: "R",
          evidence: "E",
          pointSummary: "P(まとめ)"
        };
        for (const key of Object.keys(labelMap)) {
          if (checklist[key]) {
            const statusText = checklist[key].met ? "◯" : "×";
            const note = checklist[key].note || "";
            copyText += `${labelMap[key]} ${statusText}: ${note}\n`;
          }
        }
      }
      if (feedback.topicFeedback.improvementTips) {
        copyText += `改善のヒント: ${feedback.topicFeedback.improvementTips}\n`;
      }
    }
  }

  return copyText;
}

function appendContentEvaluation(copyText, evaluation) {
  if (isLegacyContentEvaluation(evaluation)) {
    return appendLegacyContentEvaluation(copyText, evaluation);
  }

  let next = `${copyText}\n【内容】\n`;
  if (typeof evaluation.mark === "number") {
    const message = contentEvalProgressMessage(evaluation.mark);
    if (message) next += `${message}\n`;
  }

  for (const key of CONTENT_EVAL_CHECK_KEYS) {
    const label = CONTENT_EVAL_BAND_LABELS[evaluation.areaBands?.[key]];
    if (label) next += `${CONTENT_EVAL_CHECK_LABELS[key]}: ${label}\n`;
  }

  if (evaluation.weakArea && CONTENT_EVAL_CHECK_LABELS[evaluation.weakArea]) {
    next += `特に伸ばしたいところ: ${CONTENT_EVAL_CHECK_LABELS[evaluation.weakArea]}\n`;
  }

  if (evaluation.good) {
    next += `\n【よかったところ】\n`;
    if (evaluation.good.quote) next += `「${evaluation.good.quote}」\n`;
    if (evaluation.good.comment) next += `${evaluation.good.comment}\n`;
  }

  if (Array.isArray(evaluation.improvements) && evaluation.improvements.length > 0) {
    next += `\n【改善ポイント】\n`;
    for (const improvement of evaluation.improvements) {
      next += `\n`;
      if (improvement.check && CONTENT_EVAL_CHECK_LABELS[improvement.check]) {
        next += `${CONTENT_EVAL_CHECK_LABELS[improvement.check]}\n`;
      }
      if (improvement.quote) next += `「${improvement.quote}」\n`;
      if (improvement.comment) next += `${improvement.comment}\n`;
      if (improvement.question) next += `考えてみよう: ${improvement.question}\n`;
      if (improvement.before) next += `前: ${improvement.before}\n`;
      if (improvement.after) next += `後: ${improvement.after}\n`;
    }
  }

  return next;
}

function appendLegacyContentEvaluation(copyText, evaluation) {
  const label = ON_TOPIC_LABELS[evaluation.onTopic] || "";
  let next = `${copyText}\n【内容】\n`;
  if (label) next += `${label}\n`;
  if (evaluation.onTopicSummary) next += `${evaluation.onTopicSummary}\n`;

  const sections = [
    ["あいまいなところ", evaluation.vaguePoints],
    ["足りないところ", evaluation.missingPoints]
  ];
  for (const [title, points] of sections) {
    if (!Array.isArray(points) || points.length === 0) continue;
    next += `\n【${title}】\n`;
    for (const point of points) {
      if (point?.note) next += `・${point.note}\n`;
    }
  }

  if (evaluation.suggestions) {
    next += `\n【提案】\n${evaluation.suggestions}\n`;
  }
  return next;
}
