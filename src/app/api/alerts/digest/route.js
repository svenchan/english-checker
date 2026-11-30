import { NextResponse } from "next/server";
import { HTTP_STATUS } from "@/config/errors";
import { bearerTokenMatches, readCronSecret } from "@/lib/alerts";
import { digestResultJson, isDigestDay, runDailyDigest } from "@/lib/alertDigest";

/**
 * Daily digest. Vercel Cron calls GET with Authorization: Bearer ${CRON_SECRET}.
 * The default day is yesterday in Asia/Tokyo. ?day=YYYY-MM-DD selects another day.
 * ?force=1 posts even when that day is healthy and uses a unique dedup key.
 * The JSON is posted, reason, the day, and aggregate counts. No writing, no secrets.
 */
export async function GET(req) {
  const secret = readCronSecret();
  if (!secret) {
    return NextResponse.json(
      { posted: false, reason: "missing_cron_secret" },
      { status: HTTP_STATUS.SERVICE_UNAVAILABLE }
    );
  }

  if (!bearerTokenMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json(
      { posted: false, reason: "unauthorized" },
      { status: HTTP_STATUS.UNAUTHORIZED }
    );
  }

  let day = null;
  let force = false;
  try {
    const url = new URL(req.url);
    day = url.searchParams.get("day");
    force = url.searchParams.get("force") === "1";
  } catch {
    day = null;
    force = false;
  }

  if (day != null && !isDigestDay(day)) {
    return NextResponse.json(
      { posted: false, reason: "invalid_day" },
      { status: HTTP_STATUS.BAD_REQUEST }
    );
  }

  try {
    const result = await runDailyDigest({
      day: day ?? undefined,
      force
    });
    return NextResponse.json(digestResultJson(result), { status: HTTP_STATUS.OK });
  } catch {
    return NextResponse.json({ posted: false, reason: "error" }, { status: HTTP_STATUS.OK });
  }
}
