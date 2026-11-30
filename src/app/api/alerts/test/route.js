import { NextResponse } from "next/server";
import { HTTP_STATUS } from "@/config/errors";
import { alertResultJson, bearerTokenMatches, emitAlert, testAlertKey } from "@/lib/alerts";

function cronSecret() {
  const raw = process.env.CRON_SECRET;
  if (typeof raw !== "string") return "";
  return raw.trim();
}

/**
 * Opens one test_alert through the same dedup and GitHub path as a real alert.
 * ?force=1 uses a unique key so the call can be repeated the same JST day.
 * The response is only created, issue_number, and skipped_reason.
 */
async function handle(req) {
  const secret = cronSecret();
  if (!secret) {
    return NextResponse.json(
      { created: false, skipped_reason: "missing_cron_secret" },
      { status: HTTP_STATUS.SERVICE_UNAVAILABLE }
    );
  }

  if (!bearerTokenMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json(
      { created: false, skipped_reason: "unauthorized" },
      { status: HTTP_STATUS.UNAUTHORIZED }
    );
  }

  let force = false;
  try {
    force = new URL(req.url).searchParams.get("force") === "1";
  } catch {
    force = false;
  }

  try {
    const result = await emitAlert({
      type: "test_alert",
      alertKey: testAlertKey(force)
    });
    return NextResponse.json(alertResultJson(result), { status: HTTP_STATUS.OK });
  } catch {
    return NextResponse.json(
      { created: false, skipped_reason: "error" },
      { status: HTTP_STATUS.OK }
    );
  }
}

export function GET(req) {
  return handle(req);
}

export function POST(req) {
  return handle(req);
}
