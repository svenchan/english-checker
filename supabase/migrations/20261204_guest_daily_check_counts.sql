-- One row per guest session per local day. The day ends at reset_at, which is
-- the next midnight in the timezone locked on the first check of that period.
-- Grammar checks (/api/check) reserve a slot. Content evaluation does not.
-- Safe to run more than once. Does not change checks, teachers, sessions,
-- check_rate_limits, or daily_check_counts.
--
-- The primary key (session_id, reset_at) is the lookup for the open period
-- (session_id, then reset_at still in the future). A second index would copy it.

create table if not exists public.guest_daily_check_counts (
  session_id text not null,
  reset_at timestamptz not null,
  time_zone text not null,
  local_day date not null,
  count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (session_id, reset_at)
);

comment on table public.guest_daily_check_counts is
  'Grammar checks reserved for one guest wc_session_id until the next local midnight.';

comment on column public.guest_daily_check_counts.session_id is
  'Value of the httpOnly wc_session_id cookie. Not an IP address.';

comment on column public.guest_daily_check_counts.reset_at is
  'The instant the local day ends. The row timezone stays locked until this instant.';

comment on column public.guest_daily_check_counts.time_zone is
  'IANA timezone locked for this period.';

comment on column public.guest_daily_check_counts.local_day is
  'Calendar date of this period in time_zone.';

comment on column public.guest_daily_check_counts.count is
  'Reserved grammar checks in this period, including Groq calls that failed.';
