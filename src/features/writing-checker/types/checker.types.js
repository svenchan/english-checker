// src/features/writing-checker/types/checker.types.js

/**
 * @typedef {Object} Mistake
 * @property {string} original - The text span flagged as incorrect.
 * @property {string} corrected - The corrected version of the text span.
 * @property {string} explanation - Explanation of the correction.
 * @property {number} [index] - Optional unique identifier from the model.
 */

/**
 * @typedef {Object} FeedbackResponse
 * @property {number|null} overallScore - Score out of 100. A known mistake code uses its catalog weight; otherwise spelling costs 5 and every other type costs 10. Null when a test answer under 15 effective words is checked but not scored (`unscored` is true and status stays "ok").
 * @property {boolean} [unscored] - True for a test answer under 15 effective words. The mistake list is still present. Practice answers are always scored. Legacy `too_short` rows do not use this flag.
 * @property {Mistake[]} mistakes - List of detected mistakes.
 * @property {"ok"|"too_short"|"error"} [status] - Submission status coming from the server. `too_short` is only on rows saved before short test answers were checked.
 * @property {string|null} [topicText] - Topic text (if provided).
 * @property {string[]} [pointsForImprovement] - General advice bullet list.
 * @property {string} [summary] - Summary of the student's writing quality.
 * @property {string} [improvementSummary] - Additional message shown when the submission is invalid.
 */

export {}; // This file provides shared JSDoc types.
