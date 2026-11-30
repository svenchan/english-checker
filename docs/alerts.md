# Operational alerts

An alert opens one GitHub issue on this repository. The check response is unchanged. Students still see the same messages, and the alert work runs after that response is sent.

Nothing in this document is a real token or a real secret. The curl examples use placeholders.

## When an alert is sent

The server evaluates these conditions after a check is saved. `too_short` is not an error. A check can match more than one condition. Each condition is its own alert type.

| Alert type | Condition |
|---|---|
| `check_error` | The saved status is `error` |
| `fallback_used` | `used_fallback` is true |
| `slow_check` | `duration_ms` is 20000 or greater |
| `cap_80` | Today's reserved count is at least 80% of the effective daily cap, including exactly 80% |
| `cap_100` | Today's reserved count has reached the effective daily cap |
| `groq_blocked` | Groq returned HTTP 400 with error code `blocked_api_access` |

The effective cap is `DAILY_CHECK_CAP`. An unset or invalid value uses 2000, the same rule as the check itself. The count is the value just reserved in `daily_check_counts` for the current Asia/Tokyo day. The check that takes the last slot is the one that sends `cap_100`. A later request that is refused because the cap is full does not save a check and does not send another cap alert.

`cap_80` compares integers: the count has reached 80% when `count / cap` is at least `0.8`. For a cap of 2000, that is 1600. For a cap of 10, that is 8.

## One issue per type per day

`public.alert_events` has a primary key of `(alert_key, day)`. `day` is the Asia/Tokyo calendar date. The server inserts a row with `on conflict do nothing`. It opens an issue only when that insert returns a row.

A second check with the same alert type on the same day does not open another issue. The next Asia/Tokyo day can open one again.

If GitHub does not accept the issue, the row stays. That type is not tried again until the next day. This keeps the limit at one issue even when the request times out after GitHub has already created it.

## What an issue may contain

The repository is public. The issue title and body are an allowlist:

- the alert type
- the Asia/Tokyo timestamp
- the environment (`VERCEL_ENV`: `production`, `preview`, or `development`)
- the reserved count and the cap
- the duration in milliseconds
- the model id
- a short error code: `blocked_api_access`, `rate_limited`, `check_failed`, or `exception`

The title looks like `[alert] check_error on 2026-11-30 (preview)`.

The issue is labelled `alert`. The server creates that label when it is missing. If creating the label fails, the issue is still created.

The body must not contain student writing, topic text, feedback, names, student or class identifiers, IP addresses, request bodies, raw Groq error bodies, or any secret or environment value. The student-facing response is also unchanged. A spend-limit block is still only 「現在チェックをご利用いただけません。先生にお知らせください。」

## The alert must not affect a student

Alert work is scheduled with `after()` from `next/server`, so it does not block the check response. It is wrapped so a failure is logged and not thrown back to the student. Each GitHub request has a timeout of 5 seconds. Logs include a fixed message and, when present, a Postgres or HTTP status code. They do not include the token, the cron secret, the database URL, or the writing.

If `ALERT_GITHUB_TOKEN` is unset, that attempt logs one info line, `ALERT_GITHUB_TOKEN is unset; skipping alert`, and does not write `alert_events`. Several matching conditions on the same check still produce that single line.

If `alert_events` is missing (Postgres `42P01`), the server logs a fixed line and does not throw. The check response is unchanged.

## Environment variables

Set these on the server. Do not commit them.

| Variable | Purpose |
|---|---|
| `ALERT_GITHUB_TOKEN` | Fine-grained GitHub token with Issues access to this repository only. Unset means alerts are skipped. |
| `ALERT_GITHUB_REPO` | `owner/repo` for the issue. Unset uses `svenchan/english-checker`. |
| `CRON_SECRET` | Bearer secret for `GET` or `POST /api/alerts/test`. Unset means that endpoint returns 503. |
| `VERCEL_ENV` | Set by Vercel. It is the environment name in the issue title. It is not a secret. |

`CRON_SECRET` is a random string you choose. It is not the GitHub token. Use a different value for each.

## Create the fine-grained token

Create the token on the GitHub account that can open issues on this repository.

1. Open GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
2. Name it something like `english-checker-alerts`. Set an expiry. When it expires, replace the Vercel value. The name is not the secret.
3. Repository access: **Only select repositories**. Choose `svenchan/english-checker` and no other repository.
4. Repository permissions: set **Issues** to **Read and write**.
5. Leave every other permission at **No access**. GitHub adds **Metadata: Read** on every fine-grained token and does not let you remove it. Do not grant Contents, Pull requests, Administration, Secrets, or account permissions.
6. Generate the token and copy it once into `ALERT_GITHUB_TOKEN`. Do not paste it into the repository, an issue, a log, or a chat.

## Preview environment variables

Add the token and the cron secret to the Vercel project for the preview of this branch only.

1. Open the Vercel project → Settings → Environment Variables.
2. Add `ALERT_GITHUB_TOKEN`. Choose the Preview environment only. Set the Git branch to this pull request's branch. Do not choose Production, Development, or all preview branches.
3. Add `CRON_SECRET` the same way, with its own random value, on that same branch.
4. Redeploy that branch's preview. A variable is applied on the next deployment.

Do not put the values in this repository.

## Run the migration on the Neon Preview branch

The migration file is `supabase/migrations/20261130_alert_events.sql`. It creates `public.alert_events` if the table is not already there. It does not change `checks`, `teachers`, `sessions`, or `daily_check_counts`.

Run it on the preview branch `preview-load-test-20261130`. See [Preview test database](preview-test-database.md). Do not run it against the class database for a preview test.

1. Open the English Checker project in the Neon console.
2. Open **SQL Editor**.
3. Select the branch `preview-load-test-20261130` before running anything.
4. Paste the migration file and run it.

The same file is applied by `node scripts/apply-neon-schema.mjs`, which runs every migration in order and is safe to run again. Point `DATABASE_URL` at the preview branch's connection string before you run the script. Do not point it at the class database.

## Trigger a test alert

Call the preview host. Replace both placeholders. `<CRON_SECRET>` is the Preview value for this branch. Do not use a real value in a committed file.

```bash
curl -sS -X POST \
  "https://<preview-host>/api/alerts/test" \
  -H "Authorization: Bearer <CRON_SECRET>"
```

A second call on the same Asia/Tokyo day returns `duplicate` and does not open another issue. `force=1` uses a unique key so you can send the test again:

```bash
curl -sS -X POST \
  "https://<preview-host>/api/alerts/test?force=1" \
  -H "Authorization: Bearer <CRON_SECRET>"
```

`GET` with the same header and query works as well.

The JSON is only these fields:

| Response | Body |
|---|---|
| Issue opened | `{"created":true,"issue_number":123}` |
| Already sent today | `{"created":false,"skipped_reason":"duplicate"}` |
| Token unset | `{"created":false,"skipped_reason":"missing_token"}` |
| Database not configured | `{"created":false,"skipped_reason":"no_database"}` |
| Table missing | `{"created":false,"skipped_reason":"missing_table"}` |
| GitHub did not accept the issue | `{"created":false,"skipped_reason":"github_error"}` |
| Wrong or missing bearer | HTTP 401, `{"created":false,"skipped_reason":"unauthorized"}` |
| `CRON_SECRET` unset | HTTP 503, `{"created":false,"skipped_reason":"missing_cron_secret"}` |

`issue_number` in the example is illustrative. The body never includes the bearer secret, the GitHub token, or the writing.
