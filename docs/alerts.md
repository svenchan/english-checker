# Operational alerts

An alert opens one GitHub issue on this repository. The check response is unchanged. Students still see the same messages, and the alert work runs after that response is sent.

A separate daily digest, described below, reads yesterday's counts and opens one issue only when something looks wrong. It does not run during a check.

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
| `CRON_SECRET` | Bearer secret for `GET` or `POST /api/alerts/test` and for `GET /api/alerts/digest`. Unset means those endpoints return 503. Vercel sends this bearer when it runs the digest cron. |
| `VERCEL_ENV` | Set by Vercel. It is the environment name in the issue title. It is not a secret. |
| `FORCE_GROQ_FALLBACK` | Test-only. Set to `1` on a Preview deployment to skip the primary Groq model. Ignored when `VERCEL_ENV` is `production`. Remove it after testing. |

`CRON_SECRET` is a random string you choose. It is not the GitHub token. Use a different value for each.

## Forcing the fallback on Preview

`FORCE_GROQ_FALLBACK` is a Preview-only, test-only switch. Set it to `1` on a Preview deployment to skip the primary Groq model and call the fallback `openai/gpt-oss-120b` on the same API key. The saved check has `used_fallback` true.

The switch is ignored when `VERCEL_ENV` is `production`. Do not set it on Production. Remove `FORCE_GROQ_FALLBACK` after testing.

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

## Daily digest

Once a day, the server reads yesterday's check counts and opens one GitHub issue when something looks wrong. A healthy day opens no issue and writes no `alert_events` row.

The digest does not run inside a student check. It does not change prompts, scoring, models, the daily cap, or the messages a student sees. It uses the same GitHub token, the same `alert` label, the same 5 second timeout, and the same `alert_events` table as the alerts above. There is no new table.

### When it runs

`vercel.json` schedules `GET /api/alerts/digest` at `0 23 * * *`. That is 23:00 UTC, which is 08:00 in Japan (Asia/Tokyo, UTC+9, no daylight saving). The default day is yesterday's Japan calendar date, so the 08:00 run covers the Japan day that has already finished.

Vercel Cron runs only on Production deployments. A Preview deployment does not run this schedule. To try it on a preview, call the route yourself with the curl commands below.

The Hobby plan accepts a cron that runs once a day. This schedule is one fixed minute and one fixed hour, so it runs once a day. A schedule that runs more often is not valid on Hobby.

The request must send `Authorization: Bearer` with `CRON_SECRET`, compared in constant time, the same way as `/api/alerts/test`. If `CRON_SECRET` is unset, the route returns HTTP 503. A missing or wrong bearer returns HTTP 401. Vercel adds that bearer to the production cron request when `CRON_SECRET` is set.

### What it reads

The queries are read-only. They never select `student_text`, `topic_text`, or `feedback`, and they do not use `select *`. The day is `created_at` converted to `Asia/Tokyo`, the same day as [Usage queries](usage-queries.md).

For that day the digest counts:

- checks in total, and split into `practice` and `test`
- rows with status `error`
- rows with status `too_short` (`too_short` is not an error)
- rows with `used_fallback` true
- rows with metrics: any of `duration_ms`, `model`, `used_fallback`, `prompt_tokens`, or `completion_tokens` is not null
- the median, the maximum, and the 95th percentile of `duration_ms` (the percentile is `percentile_cont`, rounded to 0.1 ms; a day with no durations leaves these empty)
- the sums of `prompt_tokens` and `completion_tokens`
- an estimated cost
- `daily_check_counts.count` for that day, next to the effective cap. `count` is every Groq reservation: grammar checks and content evaluations
- `daily_check_counts.content_eval_count`, how many of those reservations were content evaluations. A missing column is treated as 0 and logged once

The estimated cost uses the same rates as the usage queries: **$0.075 per 1,000,000 input tokens** and **$0.30 per 1,000,000 output tokens**. The issue labels it `estimate`. It is not a Groq invoice. Tokens from the fallback model are priced at these same rates.

The cap is `DAILY_CHECK_CAP`. An unset or invalid value uses 2000, the same rule as a check. A missing `daily_check_counts` row means the reserved count is 0. If that table is missing (Postgres `42P01`), the reserved count is unknown, the cap conditions are not applied, and the other conditions still are.

### When it posts

The thresholds are constants in one place. The digest posts when any one of them is true.

| Condition | Threshold |
|---|---|
| `errors` | The error count is 1 or more |
| `fallback` | The fallback count is 1 or more |
| `slow_check` | Any `duration_ms` is 20000 or greater |
| `cap_80` | The reserved count is at least 80% of the effective cap, including exactly 80%. For a cap of 2000, that is 1600. For a cap of 10, that is 8. The comparison is the same integer rule as the per-check `cap_80` alert. |
| `reservation_gap` | Grammar reservations exceed the saved checks by more than 5 and by more than 10% of the saved checks. Grammar reservations are `count - content_eval_count`. Saved checks are every `checks` row for that day, including `too_short`. |

`reservation_gap` is a possible failure pattern: grammar slots were reserved and the matching rows were not saved. Content evaluations are inside `count` and also in `content_eval_count`, and they do not insert a `checks` row, so they are subtracted before the comparison. One hundred saved checks and fifty content evaluations (`count` 150, `content_eval_count` 50) do not post. A real gap still does: one hundred saved checks, fifty content evaluations, and `count` 161 leaves eleven grammar reservations unaccounted for. An excess of exactly 5, or exactly 10%, does not post. When no checks were saved, the ratio is not zero, so a grammar reservation count above 5 posts and a count of 5 does not. Before the `content_eval_count` column exists, the digest treats it as 0, so content evaluations still widen the gap until that migration is applied. `cap_80` still uses the full `count`, because the daily cap is the total of both kinds of call.

`too_short` does not take a daily slot, so it does not by itself trip a condition. New test answers under 15 effective words are status `ok`, not `too_short`. They call Groq and take a slot, the same as any other check, and they are not an error. Their `feedback.overallScore` is null. The digest does not read `feedback` and does not sum or average scores, so a null score does not change the counts.

A healthy day returns HTTP 200 `{ "posted": false, "reason": "healthy", "day": "2026-11-29", "conditions": [], "stats": { } }`. The `stats` object is the counts above. There is no GitHub request and no `alert_events` insert. A missing `ALERT_GITHUB_TOKEN` is not logged on a healthy day, because nothing is sent.

### One issue per day

The dedup key is `digest` and the day is the stats day (the day the numbers describe, not the morning the cron runs). The insert is `on conflict do nothing`. An issue is opened only when the insert returns a row. A second run for the same day returns `duplicate` and does not open another issue.

`?force=1` is for testing. It posts even when the day is healthy, and the dedup key is `digest:` plus a unique id, so the test does not use up that day's `digest` slot. The issue body includes `force: true`.

If GitHub does not accept the issue, the row stays. That day is not tried again. This is the same rule as the other alerts. The route still returns HTTP 200, with `posted` false and `reason` `github_error`. The failure is caught. It is not thrown.

### What the digest issue may contain

The title looks like `[digest] 2026-11-29 (production)`. The name in parentheses is `VERCEL_ENV` when it is `production`, `preview`, or `development`.

The body is an allowlist: the kind, the stats day, the Japan time the digest ran, the environment, `force` when the call was forced, the conditions that tripped, and the counts listed above. The cost line is followed by `cost_basis: estimate`.

The body must not contain student writing, topic text, feedback, names, student or class identifiers, IP addresses, request bodies, raw Groq errors, or any secret. The queries do not select those columns. A value that is not a count or a duration is dropped rather than copied.

The issue is labelled `alert`. If creating the label fails, the issue is still created.

### Failures that skip the issue

These match the other alerts. Nothing here is written to the student response, because the digest is not part of that response.

- `ALERT_GITHUB_TOKEN` unset: one info line, `ALERT_GITHUB_TOKEN is unset; skipping alert`, and no `alert_events` row.
- `alert_events` missing (Postgres `42P01`): one fixed error line, and no throw.
- `checks` missing (Postgres `42P01`): the digest is skipped. There is nothing to count.
- Each GitHub request times out after 5 seconds.
- Logs are a fixed message and, when present, a Postgres or HTTP status code. They do not include the token, the cron secret, the database URL, or the writing.

The JSON from the route uses `posted`, `reason`, `day`, `conditions`, `stats`, and, when an issue was opened, `issue_number`. It does not include the bearer secret or the GitHub token.

| Response | Body |
|---|---|
| Issue opened | HTTP 200, `{"posted":true,"day":"2026-11-29","conditions":["errors"],"issue_number":123}` |
| Nothing looked wrong | HTTP 200, `{"posted":false,"reason":"healthy","day":"2026-11-29",...}` |
| Already sent for that day | HTTP 200, `{"posted":false,"reason":"duplicate","day":"2026-11-29"}` |
| Token unset | HTTP 200, `{"posted":false,"reason":"missing_token",...}` |
| Database not configured | HTTP 200, `{"posted":false,"reason":"no_database","day":"2026-11-29"}` |
| Table missing | HTTP 200, `{"posted":false,"reason":"missing_table",...}` |
| GitHub did not accept the issue | HTTP 200, `{"posted":false,"reason":"github_error",...}` |
| `day` is not a real `YYYY-MM-DD` | HTTP 400, `{"posted":false,"reason":"invalid_day"}`. The bad value is not echoed. |
| Wrong or missing bearer | HTTP 401, `{"posted":false,"reason":"unauthorized"}` |
| `CRON_SECRET` unset | HTTP 503, `{"posted":false,"reason":"missing_cron_secret"}` |

`issue_number` in the example is illustrative. `stats` on a real response is counts only.

### Trigger a digest

Call the host yourself. Replace the placeholders. Do not put a real secret in a committed file. The cron itself runs only in production, so a preview test is this curl, not the schedule.

Yesterday, Japan time:

```bash
curl -sS \
  "https://<host>/api/alerts/digest" \
  -H "Authorization: Bearer <CRON_SECRET>"
```

A chosen day, posted even when the counts are healthy:

```bash
curl -sS \
  "https://<host>/api/alerts/digest?day=2026-11-29&force=1" \
  -H "Authorization: Bearer <CRON_SECRET>"
```

A second call without `force=1` on a day that already posted returns `duplicate`. `force=1` can be repeated. Confirm the issue body has no student writing.
