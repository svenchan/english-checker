-- One row per Asia/Tokyo calendar day. The app reserves a check with a single
-- INSERT ... ON CONFLICT DO UPDATE ... WHERE count < cap RETURNING.
-- Safe to run more than once. Does not change checks, teachers, or sessions.

create table if not exists public.daily_check_counts (
  day date primary key,
  count integer not null
);

comment on table public.daily_check_counts is
  'Groq checks reserved for one Asia/Tokyo day, shared by every user.';

comment on column public.daily_check_counts.day is
  'Calendar day in Asia/Tokyo.';

comment on column public.daily_check_counts.count is
  'Reserved checks for that day, including Groq calls that failed.';
