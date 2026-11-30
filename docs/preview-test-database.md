# Preview test database

A Preview-only test database is kept for future preview and load testing.

Its Neon branch name is `preview-load-test-20261130`, in the existing English Checker Neon project.

Vercel Preview deployments already use this branch through a Preview-only `DATABASE_URL`. Never point the Preview `DATABASE_URL` at the class or production database, and never point the Production `DATABASE_URL` at this test branch.

This branch already holds the 80 load-test submissions from 30 November 2026 (two waves of 40). Leave those rows in place unless someone later decides to clear them.

Future load tests should be sent only to a Vercel preview URL, never to the live site https://eisaku.app/.

To read counts, errors, latency, and estimated cost, open this branch in the Neon SQL Editor and run the statements in [Usage queries](usage-queries.md). Those queries are read-only and do not select `student_text` or `topic_text`. The Preview branch is the right place to run them. Use a read-only role if you open the class database instead.
