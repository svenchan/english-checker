-- Non-personal metrics for each check. Nullable, with no defaults, so rows
-- saved before this migration stay null. Safe to run more than once.
-- These columns are not copied into feedback, which the teacher replay UI shows.

alter table public.checks
  add column if not exists duration_ms integer;

alter table public.checks
  add column if not exists model text;

alter table public.checks
  add column if not exists used_fallback boolean;

alter table public.checks
  add column if not exists prompt_tokens integer;

alter table public.checks
  add column if not exists completion_tokens integer;

comment on column public.checks.duration_ms is
  'Milliseconds from request start through save, including queue wait.';

comment on column public.checks.model is
  'Groq model id that returned feedback. Null when no model answered.';

comment on column public.checks.used_fallback is
  'True when the fallback Groq model was called.';

comment on column public.checks.prompt_tokens is
  'prompt_tokens from the answering Groq response usage, when Groq sent it.';

comment on column public.checks.completion_tokens is
  'completion_tokens from the answering Groq response usage, when Groq sent it.';
