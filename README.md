# english-checker

English writing checker for Japanese junior high school. Students open the checker directly, submit a short piece of writing, and get grammar, spelling, and vocabulary feedback from Groq. A teacher can sign in and replay recent submissions.

The app is a Next.js 16 App Router project, deployed on Vercel. Node.js 20.9 or later is required. Checks, teacher accounts, sessions, and the per-browser rate limit are stored in Neon (Postgres, Singapore).

## How a check works

1. The home page sends `POST /api/check` with the text, an optional topic, and a mode (`practice` or `test`).
2. The server strips HTML, enforces a 400-character limit, and counts effective words and sentences. Loanwords such as `sushi` and mid-sentence capitalized words are left out of the word count. The word `I` always counts.
3. A test answer with no effective words is not saved and does not call Groq. A test answer of 1–14 effective words is checked like any other answer: it calls Groq, uses a guest daily slot, and uses the 60-second throttle. The row is status `ok`. `feedback.overallScore` is null and `feedback.unscored` is true, so the score label is 「短すぎるため採点なし」. The mistake list is still returned. Practice mode still scores short writing. A test answer of 15 or more effective words is scored as usual. Older rows with status `too_short` stay as they are (the UI still shows 未採点). No new `too_short` row is written.
4. Otherwise the guest cookie `wc_session_id` is limited to one model check every 60 seconds. Requests then pass through an in-memory queue with a cap of 8 in-flight checks. The cap is local to one server process and is not shared across Vercel instances. Before Groq is called, the server reserves one slot in `daily_check_counts` for the current Asia/Tokyo day. That count is shared by every user and every server. `DAILY_CHECK_CAP` is the limit, and an unset or invalid value uses 2000. A validation failure, or a test answer with no effective words, leaves the count unchanged. A test answer of 1–14 words takes a slot. A Groq call that fails still uses the slot. At the cap, `POST /api/check` returns HTTP 503 and only the daily-cap message.
5. Groq (`openai/gpt-oss-20b`, key `GROQ_API_KEY_11`) returns mistakes. If Groq refuses the call with HTTP 400 and error code `blocked_api_access`, the organisation spend limit is reached. The fallback model is not called, because that limit covers every API key. The server logs the fixed line `Groq spend limit reached; blocked_api_access`, saves an error row with no model and `used_fallback` false, and returns HTTP 503 with only 「現在チェックをご利用いただけません。先生にお知らせください。」 The server then flags a lowercase sentence start (`文のはじめは大文字にする。she → She`), a lowercase `i`, `i'm`, `i'll`, `i've`, or `i'd` (`私を表す"I"は大文字で書く。i'll → I'll`), and a missing `.` `?` `!` at the end of the writing (`文の最後には . か ? か ! をつける。kind → kind.`). It also removes a space before `,` `.` `?` or `!` (`コンマの前に空白はいらない。cats , → cats,`, `ピリオドの前に空白はいらない。cats . → cats.`, `? や ! の前に空白はいらない。really ? → really?`) and inserts a missing space after one when the next word is glued on (`コンマの後には空白を入れる。cats,dogs → cats, dogs`, `. や ? や ! の後には空白を入れる。cats.She → cats. She`). Both problems on one mark are a single mistake (`コンマの前の空白を消して、後に空白を入れる。cats ,dogs → cats, dogs`). A period between single letters (`U.S.`, `i.e.`) does not gain a space, but `Mr.Tanaka` and `U.S.army` do, and a run of spaced dots is one mistake. A word glued to a real sentence end is still capitalized (`cats.she`). A title such as `Mr.` or a single initial does not start a sentence, a sentence that starts with `i` is only the spelling mistake, and earlier sentences are not checked for a missing stop. A model spelling mistake keeps its span, and the server replaces the explanation with `つづりが間違っている。freind → friend`. The prompt still asks the model to flag that spacing, along with a missing mid-sentence `.` or `,`. An exact copy of a server spacing or sentence-start edit is dropped so the server message is the one shown. Grammar and vocabulary explanations stay the model's. The grammar check does not judge the topic.
6. The server scores the result from the mistake list, starting at 100 and clamping to 0–100. A mistake with a known code uses that code's weight: spelling, first-person `i`, sentence-start capitalization, a missing final stop, and punctuation spacing cost 5; grammar and vocabulary cost 10. A mistake with no code keeps the previous rule: spelling costs 5 and every other type costs 10. A test answer under 15 effective words skips that number: `overallScore` is stored as JSON null and `unscored` is true. Sums and averages must ignore that null. Do not treat it as 0. Practice answers are still scored.
7. The check is inserted into `checks` and returned as `{ submissionId, feedback }`. The row also stores how long the request took, including queue wait, the Groq model that answered, whether the fallback model was called, and that response's prompt and completion token counts when Groq sent `usage`. Those values are columns. They are not added to `feedback`, which the teacher replay shows.

Practice mode keeps the topic optional. Test mode assigns a topic, runs a 5-minute timer in the browser, and submits automatically when time runs out. The draft is kept on the `test_session_v1` object in `sessionStorage` for that tab only, capped at 400 characters. It is not written to `localStorage`, and practice text is not stored. Reloading while the timer is running restores the draft and does not submit. When the timer is already over, a draft with no effective words returns to the start screen and is not saved; a draft with at least one effective word is submitted once. A submit that is already in flight is not started again on reload. The draft is cleared after a successful submit, after 最初の画面に戻る, and after 新しく書く.

## Content feedback

After a grammar check, the student can open the 「内容」 tab. The tab stays visible and disabled until that check exists, the topic is non-empty, and the writing has at least 25 effective words. A test submission saved as `too_short` stays disabled and still uses the 15-word reason. A newer short test answer is status `ok`, so the tab uses the 25-word reason. Time Attack can open it only after submitting. Opening the tab sends `POST /api/content-eval` once. The server asks the same Groq model (`openai/gpt-oss-20b`, fallback `openai/gpt-oss-120b`, key `GROQ_API_KEY_11`, `reasoning_effort` low, JSON object, `max_tokens` 1500) to judge only the content against the topic, then reads the content scores (`scores` with `topic`, `understandability`, `structure`, and `connections`, each a whole number from 1 to 8) and merges them onto `checks.feedback.contentEvaluation`. The tab shows one qualitative eight-step progress bar for each area, stacked topic, understandability, structure, connections, instead of a single overall score, and labels each area as とてもよい, よい, もう少し, or これから. Under each area a small arrow opens a hidden feedback field showing the server's Japanese description for that area's achieved level (scores 1–2, 3–4, 5–6 and 7–8 each share one description); clicking the arrow again collapses it. The field is reserved for future personalised feedback. The server also returns and stores that description per area as `feedback` next to `scores`. A response without all four scores, or with a score outside 1–8, is rejected. Opening the tab again reads that JSON and does not call Groq. The call counts toward the shared daily cap and does not use the 60-second grammar slot. `daily_check_counts.count` is the cap total for grammar checks and content evaluations. The same reservation also increments `content_eval_count` when that column exists, so the daily digest can subtract content evaluations before it compares reservations with saved checks. A failed Groq call still keeps the slot, the same way a grammar check does. A saved content evaluation also records `content_duration_ms`, `content_model`, `content_used_fallback`, `content_prompt_tokens`, and `content_completion_tokens` on the same `checks` row, so the usage and cost queries include content tokens; a failed evaluation records only `content_duration_ms` and `content_used_fallback`. If the column is not there yet, the reservation still increments `count` and logs the missing column once. A call with no saved check id is limited to one every 15 seconds for that guest cookie. `checks` has no session id, so a saved check is accepted only when the id, the text, and the topic all match. Teacher replay shows a stored content evaluation, or the older PREP cards when a past row has only `topicFeedback`. Old PREP-era content evaluations still render in their original format. It does not call Groq. No new environment variable is required. The `content_eval_count` column is an additive migration; the app runs before it is applied.

## Pages and endpoints

| Path | Purpose |
|---|---|
| `/` | Student checker (practice and test) |
| `/login` | Teacher sign-in. A successful form post sets the session cookie and redirects to `/teacher` |
| `/teacher` | Checks 20 per page, filtered with `?mode=all\|practice\|test`. `?before=` shows the older page and `?after=` shows the newer page |

`/teacher` requires a valid `teacher_session` cookie when `DATABASE_URL` is set. Anyone else is redirected to `/login`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/check` | Run a check and save it |
| `POST` | `/api/content-eval` | Judge content against the topic and store it on that check |
| `GET` | `/api/auth/me` | `{ loggedIn: true \| false }` |
| `POST` | `/api/auth/login` | Verify the teacher password and set the session cookie (7 days). Form posts redirect to `/teacher`; JSON posts return `{ success: true }` for the header menu |
| `POST` | `/api/auth/logout` | Delete the session and redirect to `/` |
| `GET`, `POST` | `/api/alerts/test` | Open a test alert. Requires `Authorization: Bearer` with `CRON_SECRET`. See [Operational alerts](docs/alerts.md) |
| `GET` | `/api/alerts/digest` | Daily digest of yesterday's counts. Vercel Cron calls it at 23:00 UTC. Same bearer. See [Operational alerts](docs/alerts.md) |

## Development

```bash
npm install
npm run dev
```

- `npm run dev` — Next.js dev server
- `npm run lint` — ESLint CLI (`eslint .`, Next.js Core Web Vitals)
- `npm run build` — lint, then production build
- `npm start` — production server
- `npm test` — unit tests with Node's built-in test runner
- `npm run test:e2e` — Playwright end-to-end tests (see below)

Preview and load tests use a separate database. See [Preview test database](docs/preview-test-database.md).

### End-to-end tests

Playwright covers the main learner and teacher flows — practice check, time attack, and teacher sign-in/replay — against a production build. It uses only synthetic writing, never real student text, and never calls the real Groq API or the class Neon database.

The suite needs a throwaway Postgres database and a built app:

```bash
export E2E_DATABASE_URL="postgres://postgres:postgres@localhost:5432/postgres"
npm run build                 # production build (required before next start)
npx playwright install chromium
npm run test:e2e
```

`E2E_DATABASE_URL` points at a database you can throw away (for example a local `docker run -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16`). It is deliberately a different variable from `DATABASE_URL`, so the suite can never touch the class/production Neon database even when `.env.local` is present. `tests/e2e/global-setup.mjs` applies the schema and seeds a `teacher` / `e2e-password` account before the tests run.

The tests start two local servers through `playwright.config.mjs`: a mock Groq endpoint (so the checker returns deterministic feedback) and `next start` with `GROQ_BASE_URL` pointing at that mock. CI runs the same suite in the `End-to-end tests` job.

Daily check counts, latency, token totals, and an estimated Groq cost are SQL queries in [Usage queries](docs/usage-queries.md). Run them on the Preview branch or with a read-only role. They do not select student writing.

Operational alerts open a GitHub issue when a check errors, the fallback model is used, a check takes 20 seconds or longer, the daily cap reaches 80% or 100%, or Groq returns `blocked_api_access`. A daily digest posts one issue for the previous Japan day when those counts, or a gap between reserved slots and saved checks, look wrong. See [Operational alerts](docs/alerts.md).

### Environment

Put these in `.env.local`:

- `GROQ_API_KEY_11` — Groq API key used for every check
- `DATABASE_URL` — Neon connection string
- `DAILY_CHECK_CAP` — optional positive integer. Maximum Groq checks for one Asia/Tokyo day, shared by every user. Unset or invalid uses 2000.
- `ALERT_GITHUB_TOKEN`, `ALERT_GITHUB_REPO`, and `CRON_SECRET` — optional. Used only for operational alerts. See [Operational alerts](docs/alerts.md).

Without `DATABASE_URL`, the checker can still return feedback, but saves fail and `/teacher` shows that the database is not configured. The rate limit fails open if its table is missing. The daily cap also allows the check when `DATABASE_URL` is unset or `daily_check_counts` is not there yet. If that table exists and reserving a slot fails for any other reason, the check is refused with the daily-cap message. The app connects only when a query runs, and keeps a pool of one connection. Use Neon’s pooled connection string.

Apply the schema, then create a teacher. Set `USERNAME` and `PASSWORD` in `scripts/create-teacher.js`, run it once, and clear the plaintext password from the file afterward.

```bash
node scripts/apply-neon-schema.mjs
node scripts/create-teacher.js
```

The script applies the SQL files in `supabase/migrations` in order: `checks`, then `teachers` and `sessions`, then `check_rate_limits`, then nullable per-check metrics columns, then `daily_check_counts`, then `alert_events`, then `content_eval_count` on `daily_check_counts`, then nullable content-evaluation metrics columns. It is safe to run again. It does not drop `teachers` or `sessions`, so an existing teacher account and its sessions stay in place. Existing check rows keep null metrics. Existing daily counts get `content_eval_count` 0 and are not backfilled.

## Data and privacy

Students use the checker with no account. The app stores anonymous writing, AI feedback, mode, status, and timestamps. It also stores non-personal check metrics: duration, a model id, a fallback flag, and token counts. It does not store names, student IDs, or other identifying fields. The guest cookie is only a rate-limit key.

Operational alerts, described in [Operational alerts](docs/alerts.md), may record the alert type, time, environment, counts, durations, a model id, the cap, and a short error code. The daily digest records the same kind of counts for one day. They do not include the writing, the topic, the feedback, or any secret.

Vercel Web Analytics is loaded in the root layout with `<Analytics />` from `@vercel/analytics/next`. It reads page views and route names only. It does not receive the writing, the topic, or the feedback.

Submitted text is sent to Groq in the United States for grammar analysis. Zero Data Retention is enabled: Groq processes the text in memory and does not store prompts or responses.

A submission can incidentally contain a name if a student writes a self-introduction. That text is not collected in a structured way, is not linked to a person, and is not retained by the AI provider.

Under Japan's Act on the Protection of Personal Information (APPI), the app does not handle personal information, because it does not collect data that identifies a specific individual. Anonymous transit of free text to a third-party API with zero retention is not personal-data processing under APPI guidelines.

Teacher usernames and password hashes are stored separately so a teacher can review those anonymous submissions.
