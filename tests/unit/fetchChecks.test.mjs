import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

register(new URL("../resolve-hook.mjs", import.meta.url), import.meta.url);

const { fetchChecks, parseCheckCursor } = await import("../../src/lib/fetchChecks.js");

const CURSOR_AT = "2026-03-01T12:00:00.000Z";
const CURSOR_BOUND = "2026-03-01T12:00:00.000000Z";
const CURSOR_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CURSOR = `${CURSOR_AT},${CURSOR_ID}`;

function uuid(n) {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function row(n) {
  return {
    id: uuid(n),
    created_at: new Date(Date.UTC(2026, 0, 1, 0, n, 0, 0)),
    student_text: `writing-${n}`,
    topic_text: null,
    mode: "practice",
    status: "ok",
    feedback: {}
  };
}

function rowsDesc(count) {
  return Array.from({ length: count }, (_, index) => row(count - index));
}

function rowsAsc(count) {
  return Array.from({ length: count }, (_, index) => row(index + 1));
}

function createFakeSql(rows) {
  const calls = [];
  const sql = async (strings, ...values) => {
    let text = "";
    strings.forEach((part, index) => {
      text += part;
      if (index < values.length) text += `$${index + 1}`;
    });
    calls.push({ text, values });
    return rows;
  };
  sql.calls = calls;
  return sql;
}

function flat(text) {
  return text.replace(/\s+/g, " ").trim();
}

function assertParameterized(text, raw) {
  assert.equal(text.includes(raw), false);
  assert.equal(/\bcount\s*\(/i.test(text), false);
}

test("parseCheckCursor accepts an ISO timestamp and uuid", () => {
  const parsed = parseCheckCursor(`  ${CURSOR_AT}, ${CURSOR_ID.toUpperCase()}  `);
  assert.equal(parsed.createdAt, CURSOR_BOUND);
  assert.equal(parsed.id, CURSOR_ID.toUpperCase());

  const offset = parseCheckCursor("2026-03-01T21:00:00.000+09:00,bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  assert.equal(offset.createdAt, CURSOR_BOUND);
  assert.equal(offset.id, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
});

test("parseCheckCursor rejects malformed cursors", () => {
  assert.equal(parseCheckCursor(null), null);
  assert.equal(parseCheckCursor(1), null);
  assert.equal(parseCheckCursor(""), null);
  assert.equal(parseCheckCursor(CURSOR_AT), null);
  assert.equal(parseCheckCursor(`,${CURSOR_ID}`), null);
  assert.equal(parseCheckCursor(`${CURSOR_AT},${CURSOR_ID},extra`), null);
  assert.equal(parseCheckCursor(`${CURSOR_AT},not-a-uuid`), null);
  assert.equal(parseCheckCursor(`2026-02-31T00:00:00.000Z,${CURSOR_ID}`), null);
  assert.equal(parseCheckCursor(`2026-03-01 12:00:00.000Z,${CURSOR_ID}`), null);
  assert.equal(parseCheckCursor(`2026-03-01T12:00:00,${CURSOR_ID}`), null);
  assert.equal(parseCheckCursor(`2026-03-01T12:00:00.1234567Z,${CURSOR_ID}`), null);
  assert.equal(
    parseCheckCursor(`${CURSOR_AT}, ${CURSOR_ID}; drop table checks`),
    null
  );
});

test("the first page reports older rows from the extra row and no newer page", async () => {
  const sql = createFakeSql(rowsDesc(21));
  const result = await fetchChecks({ sql });

  assert.equal(sql.calls.length, 1);
  const { text, values } = sql.calls[0];
  const query = flat(text);
  assert.match(query, /order by created_at desc, id desc limit \$1$/);
  assert.match(
    query,
    /to_char\(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS\.US"Z"'\) as cursor_created_at/
  );
  assert.equal(query.includes("(created_at, id)"), false);
  assert.equal(query.includes("where"), false);
  assertParameterized(text, CURSOR_ID);
  assert.deepEqual(values, [21]);
  assert.equal(result.hasOlder, true);
  assert.equal(result.hasNewer, false);
  assert.equal(result.checks.length, 20);
  assert.deepEqual(
    result.checks.map((check) => check.id),
    rowsDesc(21).slice(0, 20).map((entry) => entry.id)
  );
  assert.equal(result.checks[0].createdAt, rowsDesc(21)[0].created_at.toISOString());
  assert.equal(result.checks.at(-1).id, uuid(2));
});

test("the first page has no older link when the extra row is absent", async () => {
  const sql = createFakeSql(rowsDesc(4));
  const result = await fetchChecks({ sql });

  assert.equal(result.hasOlder, false);
  assert.equal(result.hasNewer, false);
  assert.equal(result.checks.length, 4);
  assert.deepEqual(sql.calls[0].values, [21]);
});

test("a before cursor loads the older page", async () => {
  const sql = createFakeSql(rowsDesc(21));
  const result = await fetchChecks({ before: CURSOR, sql });

  const query = flat(sql.calls[0].text);
  assert.match(
    query,
    /where \(created_at, id\) < \(\$1::text::timestamptz, \$2::uuid\) order by created_at desc, id desc limit \$3$/
  );
  assertParameterized(sql.calls[0].text, CURSOR_ID);
  assertParameterized(sql.calls[0].text, CURSOR_AT);
  assert.equal(sql.calls[0].values[0], CURSOR_BOUND);
  assert.equal(sql.calls[0].values[1], CURSOR_ID);
  assert.equal(sql.calls[0].values[2], 21);
  assert.equal(result.hasOlder, true);
  assert.equal(result.hasNewer, true);
  assert.equal(result.checks.length, 20);
  assert.equal(result.checks[0].id, uuid(21));
  assert.equal(result.checks.at(-1).id, uuid(2));

  const end = createFakeSql(rowsDesc(3));
  const lastPage = await fetchChecks({ before: CURSOR, sql: end });
  assert.equal(lastPage.hasOlder, false);
  assert.equal(lastPage.hasNewer, true);
  assert.equal(lastPage.checks.length, 3);
});

test("an after cursor reverses the ascending page and uses the extra row for hasNewer", async () => {
  const sql = createFakeSql(rowsAsc(21));
  const result = await fetchChecks({ after: CURSOR, sql });

  const query = flat(sql.calls[0].text);
  assert.match(
    query,
    /where \(created_at, id\) > \(\$1::text::timestamptz, \$2::uuid\) order by created_at asc, id asc limit \$3$/
  );
  assert.equal(sql.calls[0].values[0], CURSOR_BOUND);
  assert.equal(sql.calls[0].values[1], CURSOR_ID);
  assert.equal(result.hasNewer, true);
  assert.equal(result.hasOlder, true);
  assert.equal(result.checks.length, 20);
  assert.equal(result.checks[0].id, uuid(20));
  assert.equal(result.checks.at(-1).id, uuid(1));
  assertParameterized(sql.calls[0].text, "writing-1");
});

test("an after cursor with fewer than 21 rows has no newer page", async () => {
  const sql = createFakeSql(rowsAsc(4));
  const result = await fetchChecks({ after: CURSOR, sql });

  assert.equal(result.hasNewer, false);
  assert.equal(result.hasOlder, true);
  assert.deepEqual(
    result.checks.map((check) => check.id),
    [uuid(4), uuid(3), uuid(2), uuid(1)]
  );
});

test("the mode filter is combined with the cursor", async () => {
  const older = createFakeSql(rowsDesc(2));
  await fetchChecks({ filter: "test", before: CURSOR, sql: older });
  const olderQuery = flat(older.calls[0].text);
  assert.match(
    olderQuery,
    /where mode = \$1 and \(created_at, id\) < \(\$2::text::timestamptz, \$3::uuid\) order by created_at desc, id desc limit \$4$/
  );
  assert.equal(older.calls[0].values[0], "test");
  assert.equal(older.calls[0].values[1], CURSOR_BOUND);
  assert.equal(older.calls[0].values[2], CURSOR_ID);
  assert.equal(older.calls[0].values[3], 21);
  assert.equal(olderQuery.includes("test"), false);

  const newer = createFakeSql(rowsAsc(2));
  const result = await fetchChecks({ filter: "practice", after: CURSOR, sql: newer });
  const newerQuery = flat(newer.calls[0].text);
  assert.match(
    newerQuery,
    /where mode = \$1 and \(created_at, id\) > \(\$2::text::timestamptz, \$3::uuid\) order by created_at asc, id asc limit \$4$/
  );
  assert.equal(newer.calls[0].values[0], "practice");
  assert.equal(result.hasNewer, false);
  assert.equal(result.checks[0].id, uuid(2));
});

test("an invalid cursor falls back to the first page", async () => {
  const injected = `${CURSOR_AT},00000000-0000-4000-8000-000000000001' or true --`;
  const sql = createFakeSql(rowsDesc(2));
  const result = await fetchChecks({ before: injected, sql });

  const query = flat(sql.calls[0].text);
  assert.match(query, /order by created_at desc, id desc limit \$1$/);
  assert.equal(query.includes("(created_at, id)"), false);
  assert.equal(query.includes("or true"), false);
  assert.deepEqual(sql.calls[0].values, [21]);
  assert.equal(result.hasNewer, false);
  assert.equal(result.hasOlder, false);
  assert.equal(result.checks.length, 2);

  const both = createFakeSql(rowsDesc(1));
  const ambiguous = await fetchChecks({ before: CURSOR, after: CURSOR, sql: both });
  assert.equal(flat(both.calls[0].text).includes("(created_at, id)"), false);
  assert.deepEqual(both.calls[0].values, [21]);
  assert.equal(ambiguous.hasNewer, false);

  const arrayCursor = createFakeSql(rowsDesc(1));
  await fetchChecks({ before: [CURSOR], sql: arrayCursor });
  assert.equal(flat(arrayCursor.calls[0].text).includes("(created_at, id)"), false);
});

function microsOf(value) {
  if (value instanceof Date) return BigInt(value.getTime()) * 1000n;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/.exec(value);
  if (!match) throw new Error(`bad timestamp ${value}`);
  const millis = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  );
  const fraction = (match[7] ?? "").padEnd(6, "0").slice(0, 6);
  return BigInt(millis) * 1000n + BigInt(fraction);
}

function formatMicros(total) {
  const iso = new Date(Number(total / 1000n)).toISOString();
  const extra = Number(total % 1000n);
  const milliseconds = Number(iso.slice(-4, -1));
  return `${iso.slice(0, -4)}${String(milliseconds * 1000 + extra).padStart(6, "0")}Z`;
}

function compareTuples(leftMicros, leftId, rightMicros, rightId) {
  if (leftMicros !== rightMicros) return leftMicros < rightMicros ? -1 : 1;
  if (leftId !== rightId) return leftId < rightId ? -1 : 1;
  return 0;
}

function microRow(n, stamp) {
  return {
    id: uuid(n),
    created_at: new Date(stamp),
    cursor_created_at: stamp,
    student_text: `writing-${n}`,
    topic_text: null,
    mode: "practice",
    status: "ok",
    feedback: {}
  };
}

function createPagingSql(rows) {
  const calls = [];
  const sql = async (strings, ...values) => {
    let text = "";
    strings.forEach((part, index) => {
      text += part;
      if (index < values.length) text += `$${index + 1}`;
    });
    calls.push({ text, values });
    const query = flat(text);
    let page = rows.slice();
    if (query.includes("mode =")) {
      page = page.filter((row) => row.mode === values[0]);
    }
    const limit = values.at(-1);
    const newer = query.includes("(created_at, id) >");
    const older = query.includes("(created_at, id) <");
    if (newer || older) {
      const cursorAt = values.at(-3);
      const cursorId = values.at(-2);
      const cursorMicros = microsOf(cursorAt);
      page = page.filter((row) => {
        const order = compareTuples(microsOf(row.cursor_created_at), row.id, cursorMicros, cursorId);
        return newer ? order > 0 : order < 0;
      });
      page.sort((left, right) => {
        const order = compareTuples(
          microsOf(left.cursor_created_at),
          left.id,
          microsOf(right.cursor_created_at),
          right.id
        );
        return newer ? order : -order;
      });
    } else {
      page.sort(
        (left, right) =>
          -compareTuples(
            microsOf(left.cursor_created_at),
            left.id,
            microsOf(right.cursor_created_at),
            right.id
          )
      );
    }
    return page.slice(0, limit);
  };
  sql.calls = calls;
  return sql;
}

test("a cursor round-trips with microsecond precision", async () => {
  const stamp = "2026-11-30T03:38:23.730358Z";
  const parsed = parseCheckCursor(`${stamp},${CURSOR_ID}`);
  assert.equal(parsed.createdAt, stamp);
  assert.equal(typeof parsed.createdAt, "string");

  const offset = parseCheckCursor(`2026-11-30T12:38:23.730358+09:00,${CURSOR_ID}`);
  assert.equal(offset.createdAt, stamp);

  const row = microRow(7, stamp);
  row.id = CURSOR_ID;
  const listed = await fetchChecks({ sql: createFakeSql([row]) });
  assert.equal(listed.checks[0].createdAt, "2026-11-30T03:38:23.730Z");
  assert.equal(listed.checks[0].cursorCreatedAt, stamp);

  const cursor = `${listed.checks[0].cursorCreatedAt},${listed.checks[0].id}`;
  const again = createFakeSql([]);
  await fetchChecks({ after: cursor, sql: again });
  assert.equal(again.calls[0].values[0], stamp);
  assert.equal(again.calls[0].values[1], CURSOR_ID);
  assert.equal(again.calls[0].values[0] instanceof Date, false);
});

test("after from page 2 returns exactly page 1 when timestamps have microseconds", async () => {
  const anchor = BigInt(Date.parse("2026-11-30T03:38:23.730Z")) * 1000n + 358n;
  const rows = Array.from({ length: 45 }, (_, index) => microRow(45 - index, formatMicros(anchor - BigInt(index))));
  const sql = createPagingSql(rows);

  const page1 = await fetchChecks({ sql });
  assert.equal(page1.checks.length, 20);
  assert.equal(page1.hasNewer, false);
  assert.equal(page1.hasOlder, true);
  assert.equal(page1.checks[0].cursorCreatedAt.endsWith(".730358Z"), true);
  assert.notEqual(page1.checks[0].cursorCreatedAt, page1.checks[0].createdAt);

  const page2 = await fetchChecks({
    before: `${page1.checks.at(-1).cursorCreatedAt},${page1.checks.at(-1).id}`,
    sql
  });
  assert.equal(page2.checks[0].cursorCreatedAt, formatMicros(anchor - 20n));
  assert.equal(page2.checks[0].id, uuid(25));
  assert.equal(sql.calls.at(-1).values[0], page1.checks.at(-1).cursorCreatedAt);

  const back = await fetchChecks({
    after: `${page2.checks[0].cursorCreatedAt},${page2.checks[0].id}`,
    sql
  });
  assert.equal(sql.calls.at(-1).values[0], page2.checks[0].cursorCreatedAt);
  assert.deepEqual(
    back.checks.map((check) => check.id),
    page1.checks.map((check) => check.id)
  );
  assert.equal(back.checks.some((check) => check.id === page2.checks[0].id), false);
  assert.equal(back.hasNewer, false);
  assert.equal(back.checks.length, 20);
});

test("equal timestamps use id as the tie-break", async () => {
  const tied = "2026-11-30T03:38:23.730358Z";
  const tiedMicros = microsOf(tied);
  const rows = [
    ...Array.from({ length: 19 }, (_, index) => microRow(100 - index, formatMicros(tiedMicros + BigInt(19 - index)))),
    microRow(81, tied),
    microRow(80, tied),
    microRow(79, tied),
    ...Array.from({ length: 10 }, (_, index) => microRow(78 - index, formatMicros(tiedMicros - BigInt(index + 1))))
  ];
  const sql = createPagingSql(rows);

  const page1 = await fetchChecks({ sql });
  assert.deepEqual(
    page1.checks.map((check) => check.id),
    [...Array.from({ length: 19 }, (_, index) => uuid(100 - index)), uuid(81)]
  );
  assert.equal(page1.checks.at(-1).cursorCreatedAt, tied);

  const page2 = await fetchChecks({
    before: `${page1.checks.at(-1).cursorCreatedAt},${page1.checks.at(-1).id}`,
    sql
  });
  assert.equal(page2.checks[0].id, uuid(80));
  assert.equal(page2.checks[1].id, uuid(79));
  assert.equal(page2.checks[0].cursorCreatedAt, tied);
  assert.equal(page2.checks.some((check) => check.id === uuid(81)), false);

  const back = await fetchChecks({
    after: `${page2.checks[0].cursorCreatedAt},${page2.checks[0].id}`,
    sql
  });
  assert.deepEqual(
    back.checks.map((check) => check.id),
    page1.checks.map((check) => check.id)
  );
  assert.equal(back.checks.some((check) => check.id === uuid(80)), false);
});
