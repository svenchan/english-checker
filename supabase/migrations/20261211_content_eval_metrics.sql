-- Non-personal metrics for content evaluations (the 内容 tab). Nullable, with
-- no defaults, so rows evaluated before this migration stay null. Safe to run
-- more than once. These columns are not copied into feedback, which the
-- teacher replay UI shows.

alter table public.checks
  add column if not exists content_duration_ms integer;

alter table public.checks
  add column if not exists content_model text;

alter table public.checks
  add column if not exists content_used_fallback boolean;

alter table public.checks
  add column if not exists content_prompt_tokens integer;

alter table public.checks
  add column if not exists content_completion_tokens integer;

comment on column public.checks.content_duration_ms is
  'Milliseconds from the content-evaluation request start through save.';

comment on column public.checks.content_model is
  'Groq model id that returned the content evaluation. Null when no model answered.';

comment on column public.checks.content_used_fallback is
  'True when the fallback Groq model was called for the content evaluation.';

comment on column public.checks.content_prompt_tokens is
  'prompt_tokens from the content-evaluation Groq response usage, when Groq sent it.';

comment on column public.checks.content_completion_tokens is
  'completion_tokens from the content-evaluation Groq response usage, when Groq sent it.';
