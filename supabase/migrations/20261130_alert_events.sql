-- One operational alert per alert_key per Asia/Tokyo day.
-- The app inserts with ON CONFLICT DO NOTHING and opens a GitHub issue
-- only when that insert returns a row. Safe to run more than once.
-- Does not change checks, teachers, sessions, or daily_check_counts.

create table if not exists public.alert_events (
  alert_key text not null,
  day date not null,
  created_at timestamptz not null default now(),
  issue_number integer null,
  primary key (alert_key, day)
);

comment on table public.alert_events is
  'Dedup record for operational alerts. One row per alert type per Asia/Tokyo day.';

comment on column public.alert_events.alert_key is
  'Alert type, such as check_error or cap_80. A forced test uses a unique key.';

comment on column public.alert_events.day is
  'Calendar day in Asia/Tokyo.';

comment on column public.alert_events.created_at is
  'When this alert slot was claimed.';

comment on column public.alert_events.issue_number is
  'GitHub issue number when creation succeeded. Null when it did not.';
