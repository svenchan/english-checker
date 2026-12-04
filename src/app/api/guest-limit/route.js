import { NextResponse } from "next/server";
import { ERRORS, HTTP_STATUS } from "@/config/errors";
import { readGuestDailyLimit } from "@/lib/guestDailyCheckCap";
import { GUEST_SESSION_COOKIE } from "@/lib/guestSession";
import { readRequestTimeZone } from "@/lib/guestTimeZone";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req) {
  const sessionId = req.cookies?.get?.(GUEST_SESSION_COOKIE)?.value || "";
  const timeZone = readRequestTimeZone(req, null);
  const result = await readGuestDailyLimit({
    sessionId: typeof sessionId === "string" ? sessionId : "",
    timeZone
  });

  if (!result.guestLimit) {
    return NextResponse.json(
      { error: ERRORS.SERVER_ERROR },
      { status: HTTP_STATUS.SERVER_ERROR, headers: NO_STORE }
    );
  }

  return NextResponse.json(
    { guestLimit: result.guestLimit },
    { status: HTTP_STATUS.OK, headers: NO_STORE }
  );
}
