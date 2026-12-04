/**
 * Error Messages and HTTP Status Codes
 */

export const ERRORS = {
  NO_TEXT: 'テキストが必要です',
  TEXT_TOO_LONG: 'テキストは400文字以内で入力してください',
  NO_TOPIC: 'テストモードではテーマが必要です',
  NO_CLASS_CODE: 'クラスコードが必要です',
  INVALID_CLASS_CODE: '無効なクラスコードです',
  GROQ_API_ERROR: 'チェックできませんでした。もう一度試してください。',
  SERVER_ERROR: 'チェックできませんでした。もう一度試してください。',
  RATE_LIMIT_EXCEEDED: '連続ではチェックできません。秒数が終わるまで待って、もう一度試してください。',
  DAILY_CAP_REACHED: '本日のチェック上限に達しました。明日0時以降にもう一度試してください。',
  GUEST_DAILY_LIMIT_REACHED: '本日のチェック回数の上限に達しました。0:00以降にもう一度試してください。',
  // Groq's organisation spend limit does not clear on retry. Tell the student
  // to ask the teacher, and do not mention Groq, billing, or the writing.
  SPEND_LIMIT_REACHED: '現在チェックをご利用いただけません。先生にお知らせください。',
};

export const HTTP_STATUS = {
  OK: 200,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  METHOD_NOT_ALLOWED: 405,
  RATE_LIMIT: 429,
  SERVER_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
};
