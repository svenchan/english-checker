-- How many of daily_check_counts.count were content-evaluation reservations.
-- count stays the total of grammar checks and content evaluations, including
-- calls that failed. Existing rows get 0; they are not backfilled.
-- Safe to run more than once. Does not change checks, teachers, or sessions.

alter table public.daily_check_counts
  add column if not exists content_eval_count integer not null default 0;

comment on column public.daily_check_counts.content_eval_count is
  'Content-evaluation reservations included in count for that Asia/Tokyo day, including calls that failed.';
