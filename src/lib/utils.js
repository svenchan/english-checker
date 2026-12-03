// lib/utils.js

import { MISTAKE_TYPE_LABELS, MISTAKE_TYPE_COLORS, SCORE_COLORS } from "./constants.js";
import { ON_TOPIC_LABELS } from "./contentEvaluation.js";

export function getScoreColor(score = 0) {
  if (score >= 80) return SCORE_COLORS.high;
  if (score >= 60) return SCORE_COLORS.medium;
  return SCORE_COLORS.low;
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
    if (typeof feedback.overallScore === "number") {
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

    if (feedback.contentEvaluation && typeof feedback.contentEvaluation === "object") {
      copyText = appendContentEvaluation(copyText, feedback.contentEvaluation);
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
