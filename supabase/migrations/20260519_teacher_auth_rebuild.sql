-- Legacy experiment tables from before the current auth schema.
-- teachers and sessions are created with IF NOT EXISTS and are never dropped,
-- so running this file again keeps existing accounts and sessions.

drop table if exists public.submissions;
drop table if exists public.classes;

create table if not exists public.teachers (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  password_hash text not null
);

create table if not exists public.sessions (
  id uuid primary key,
  teacher_id uuid not null references public.teachers (id) on delete cascade,
  expires_at timestamptz not null
);

create index if not exists idx_sessions_expires_at on public.sessions (expires_at);
