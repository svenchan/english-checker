# Usage queries

Read-only SQL for a teacher or operator. The statements count checks, errors, and fallbacks, and they report latency, token totals, and an estimated Groq cost. Copy one statement into the Neon SQL Editor when you want the numbers.

Nothing on this page is installed into the database. The statements do not insert, update, or delete.

## Do not select student writing

`checks.student_text` is the writing a student submitted. `checks.topic_text` is the topic. These queries must never select `student_text` or `topic_text`. Do not run `select *` on `checks`. Every statement below names the columns it reads, and the result grids are counts and aggregates only.

The statements also leave `feedback` unread. That JSON holds the topic and the writing shown on the teacher replay page.

## Null metrics

`supabase/migrations/20261130_check_metrics.sql` added `duration_ms`, `model`, `used_fallback`, `prompt_tokens`, and `completion_tokens`. The columns are nullable and have no default. A row saved before that migration has NULL in all five. Older preview load-test rows are in that group when they were saved before the columns existed.

The queries still count those rows as checks. A NULL `used_fallback` is counted as `fallback_flag_missing`, not as a fallback. `sum` and `percentile_cont` skip NULL token counts and NULL durations. The duration and token queries report how many rows those aggregates skipped.

A row saved after the migration can still have NULL `model`, `prompt_tokens`, and `completion_tokens` when no model returned usage. Older `too_short` rows and `error` rows are the usual cases. A test answer of 1–14 effective words now has a model and token counts, because it calls Groq. Those rows do have `duration_ms` and a true or false `used_fallback`.

Content evaluations (the 内容 tab) are recorded on the same row, not a new row. `supabase/migrations/20261211_content_eval_metrics.sql` added `content_duration_ms`, `content_model`, `content_used_fallback`, `content_prompt_tokens`, and `content_completion_tokens`, also nullable with no default. A successful content evaluation fills all five. A content evaluation that failed, or returned an unusable shape, fills `content_duration_ms` and `content_used_fallback` only, with the model and token columns NULL. Rows evaluated before that migration stay NULL in all five.

## How to run them in Neon

Use the Preview branch, or a read-only role. The SQL Editor's usual role can change data. These statements only read, and the Preview branch keeps them off the class database.

1. Open the English Checker project in the Neon console.
2. Open **SQL Editor**.
3. Choose the branch in the editor before you run anything.
   - Preview and load-test data lives on `preview-load-test-20261130`. See [Preview test database](preview-test-database.md).
   - The class database is a different branch. Open that branch only when you need class numbers, and use a role that can select and cannot write.
4. Read the branch name shown in the editor. Paste one statement and run it.

The statements name `Asia/Tokyo` themselves. The editor's session time zone does not change which day a check falls on.

If the editor reports that a column or `daily_check_counts` does not exist, that branch does not have the 30 November 2026 metrics and daily-cap migrations yet.

Run this first. It only names the database and the role, so you can see where the editor is connected:

```sql
-- Connection check. Does not read checks.
select current_database() as database_name, current_user as role_name;
```

## Day and cap

A check's day is `created_at` converted to `Asia/Tokyo`. Japan has no daylight saving, so that zone is UTC+9. A check at 00:30 in Japan belongs to that Japan date, which is still the previous date in UTC. The app reserves the daily cap with the same calendar day.

`daily_check_counts` has one row per Asia/Tokyo day. `count` is how many Groq calls were reserved, including calls that failed. Grammar checks and content-evaluation calls share that count, and the daily cap is that total. `content_eval_count` is the subset of `count` that were content evaluations. A content evaluation does not insert a new `checks` row; it stores its own metrics in the `content_*` columns on the same row. The digest compares `count - content_eval_count` with the saved checks. Older test rows with status `too_short` did not take a slot. A test answer of 1–14 effective words is now status `ok`: it calls Groq and takes a slot. A test answer with no effective words, validation failures, and the per-browser rate limit do not take a slot. The reserved count and the number of `checks` rows for the same day can differ.

Those short test answers store `feedback.unscored` true and `feedback.overallScore` null. Status stays `ok`. These queries do not read `feedback`. A query that averages `(feedback->>'overallScore')::numeric` already skips nulls in `avg` and `sum`. Do not `coalesce` that null to 0, or an unscored answer counts as a zero. Older `too_short` rows are unchanged and are not rewritten.

The cap is the environment variable `DAILY_CHECK_CAP`. It is not a column. An unset or invalid value uses 2000. The last query uses 2000. Change that number when the deployment uses another cap.

`mode` is `practice` or `test`. `status` is `ok`, `too_short`, or `error`.

In the error, fallback, duration, and cost queries, the last row has a null day. That cell is blank in the results grid. The row is every day in the table combined. When `checks` is empty, that total is the only row and its counts are zero. Median and p95 are null on that row. The per-day mode query and the by-model query have no total row, so an empty table returns no rows from those two statements.

## Checks per JST day

Counts by Asia/Tokyo day, mode, and status. Rows with NULL metrics are included.

```sql
-- Read-only. Does not select student_text or topic_text.
select
  (created_at at time zone 'Asia/Tokyo')::date as day_jst,
  mode,
  status,
  count(*) as checks
from public.checks
group by day_jst, mode, status
order by day_jst desc, mode, status;
```

## Error count

`status = 'error'` only. `too_short` is a separate status and is not an error.

```sql
-- Read-only. Does not select student_text or topic_text.
-- The row with a null day is the total for every day.
select
  (created_at at time zone 'Asia/Tokyo')::date as day_jst,
  count(*) filter (where status = 'error') as errors,
  count(*) as checks
from public.checks
group by rollup ((created_at at time zone 'Asia/Tokyo')::date)
order by day_jst desc nulls last;
```

## Fallback count

`used_fallback` is true when the fallback model was called, including a check that then failed. False means the flag was stored and the fallback model was not called. That includes a primary-model success, a `too_short` check, and an error that stopped before the fallback. NULL means the flag was never stored. Those rows are `fallback_flag_missing`, not `fallback_checks`.

```sql
-- Read-only. Does not select student_text or topic_text.
-- The row with a null day is the total for every day.
select
  (created_at at time zone 'Asia/Tokyo')::date as day_jst,
  count(*) filter (where used_fallback is true) as fallback_checks,
  count(*) filter (where used_fallback is false) as fallback_false,
  count(*) filter (where used_fallback is null) as fallback_flag_missing
from public.checks
group by rollup ((created_at at time zone 'Asia/Tokyo')::date)
order by day_jst desc nulls last;
```

## Median and p95 duration

`duration_ms` is milliseconds from the start of the request through save, including queue wait. The median and the 95th percentile are continuous percentiles (`percentile_cont`). NULL durations are left out. A day whose durations are all NULL has a NULL median and a NULL p95, and `duration_missing` tells you why.

```sql
-- Read-only. Does not select student_text or topic_text.
-- The row with a null day is the total for every day.
select
  (created_at at time zone 'Asia/Tokyo')::date as day_jst,
  count(duration_ms) as checks_with_duration,
  count(*) filter (where duration_ms is null) as duration_missing,
  round(
    (percentile_cont(0.5) within group (order by duration_ms))::numeric,
    1
  ) as median_duration_ms,
  round(
    (percentile_cont(0.95) within group (order by duration_ms))::numeric,
    1
  ) as p95_duration_ms
from public.checks
group by rollup ((created_at at time zone 'Asia/Tokyo')::date)
order by day_jst desc nulls last;
```

## Token totals and estimated cost

`prompt_tokens` is grammar-check input and `completion_tokens` is grammar-check output. `content_prompt_tokens` and `content_completion_tokens` are the same pair for content evaluations, stored on the same row. `sum` skips NULL, so a missing count adds nothing. `checks_without_token_counts` is rows where both grammar counts are NULL. Unrecorded usage is absent from the estimate.

`estimated_cost_usd` is an estimate. It prices every stored token at the `openai/gpt-oss-20b` list rates: **$0.075 per 1,000,000 input tokens** and **$0.30 per 1,000,000 output tokens**. Tokens from any other model, including the fallback `openai/gpt-oss-120b`, are priced at those same rates in this estimate. This is not a Groq invoice. `cost_basis` repeats that label on every result row.

```sql
-- Read-only. Does not select student_text or topic_text.
-- estimated_cost_usd is an estimate at openai/gpt-oss-20b list prices, not a Groq invoice.
-- Input is $0.075 per 1,000,000 prompt tokens. Output is $0.30 per 1,000,000 completion tokens.
-- The row with a null day is the total for every day.
select
  (created_at at time zone 'Asia/Tokyo')::date as day_jst,
  count(*) as checks,
  count(*) filter (
    where prompt_tokens is null and completion_tokens is null
  ) as checks_without_token_counts,
  coalesce(sum(prompt_tokens), 0) as prompt_tokens,
  coalesce(sum(completion_tokens), 0) as completion_tokens,
  coalesce(sum(content_prompt_tokens), 0) as content_prompt_tokens,
  coalesce(sum(content_completion_tokens), 0) as content_completion_tokens,
  round(
    (
      coalesce(sum(prompt_tokens), 0)::numeric * 0.075
      + coalesce(sum(completion_tokens), 0)::numeric * 0.30
      + coalesce(sum(content_prompt_tokens), 0)::numeric * 0.075
      + coalesce(sum(content_completion_tokens), 0)::numeric * 0.30
    ) / 1000000,
    6
  ) as estimated_cost_usd,
  'estimate at gpt-oss-20b prices'::text as cost_basis
from public.checks
group by rollup ((created_at at time zone 'Asia/Tokyo')::date)
order by day_jst desc nulls last;
```

The same totals split by the model id that was stored. A NULL model means no model answered, or the row was saved before the metrics columns existed. This query reports grammar checks only; content evaluations use the `content_model` and `content_*_tokens` columns below.

```sql
-- Read-only. Does not select student_text or topic_text.
select
  model,
  count(*) as checks,
  count(*) filter (
    where prompt_tokens is null and completion_tokens is null
  ) as checks_without_token_counts,
  coalesce(sum(prompt_tokens), 0) as prompt_tokens,
  coalesce(sum(completion_tokens), 0) as completion_tokens
from public.checks
group by model
order by prompt_tokens desc, model nulls last;
```

Content evaluations store their model and token counts in separate columns, so the same breakdown for the 内容 tab is:

```sql
-- Read-only. Does not select student_text or topic_text.
select
  content_model as model,
  count(*) filter (where content_model is not null) as content_evaluations,
  coalesce(sum(content_prompt_tokens), 0) as content_prompt_tokens,
  coalesce(sum(content_completion_tokens), 0) as content_completion_tokens
from public.checks
where content_model is not null
group by content_model
order by content_prompt_tokens desc, content_model nulls last;
```

## Today's count against the cap

Today is the Asia/Tokyo calendar date at the moment you run the statement. `reserved_checks` comes from `daily_check_counts`. It is 0 when today has no row yet. `remaining` is never negative. `cap_reached` is true when the reserved count is at or above the cap.

Change `2000` to the deployment's `DAILY_CHECK_CAP` when that variable is set to another positive integer.

```sql
-- Read-only. Does not select student_text or topic_text.
-- daily_cap is DAILY_CHECK_CAP. Unset or invalid uses 2000. Change the number to match the deployment.
with params as (
  select 2000::integer as daily_cap
)
select
  (current_timestamp at time zone 'Asia/Tokyo')::date as day_jst,
  coalesce(daily_check_counts.count, 0) as reserved_checks,
  params.daily_cap,
  greatest(params.daily_cap - coalesce(daily_check_counts.count, 0), 0) as remaining,
  coalesce(daily_check_counts.count, 0) >= params.daily_cap as cap_reached
from params
left join public.daily_check_counts
  on daily_check_counts.day = (current_timestamp at time zone 'Asia/Tokyo')::date;
```

## Per-guest daily limit

`guest_daily_check_counts` is a separate table from `daily_check_counts`. It counts grammar checks for one guest, keyed only by the `wc_session_id` cookie. It does not store an IP address, and it does not count content evaluation (`/api/content-eval`).

One row is one guest and one local day. `reset_at` is the next local midnight. `time_zone` is the IANA zone locked on the first check of that period, so a later timezone change does not start a new day early. After `reset_at`, the next check adopts the timezone from that request. `count` includes grammar checks whose Groq call failed. Validation failures, writing under 15 words in test mode, and the 60-second throttle do not take a row.

The cap is the environment variable `GUEST_DAILY_CHECK_CAP`. It is not a column. An unset or invalid value uses 20. The shared cap `DAILY_CHECK_CAP` is unchanged.

The migration is `supabase/migrations/20261204_guest_daily_check_counts.sql`. Until that table exists, a grammar check is still allowed and the server logs that the table is missing. Applying the migration is what turns the per-guest limit on. Do not apply it to the class database until that limit should be on. These statements do not apply it.

```sql
-- Read-only. Does not select student_text, topic_text, or session_id.
select
  count(*) as open_periods,
  coalesce(sum(count), 0) as reserved_grammar_checks
from public.guest_daily_check_counts
where reset_at > current_timestamp;
```
