import { randomUUID } from "node:crypto";

export const GUEST_SESSION_COOKIE = "wc_session_id";
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export function getGuestSession(req) {
  const sessionCookie = req.cookies?.get?.(GUEST_SESSION_COOKIE)?.value;
  const sessionId = sessionCookie || randomUUID();
  return {
    sessionId,
    shouldSetCookie: !sessionCookie
  };
}

export function attachGuestCookie(response, sessionInfo) {
  if (!response || !sessionInfo?.sessionId) return;
  try {
    response.cookies.set(GUEST_SESSION_COOKIE, sessionInfo.sessionId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: COOKIE_MAX_AGE_SECONDS
    });
  } catch (error) {
    console.error("Failed to attach guest session cookie:", error);
  }
}
