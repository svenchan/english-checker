import test from "node:test";
import assert from "node:assert/strict";
import { TEST_MODE } from "../../src/config/testMode.js";
import { MAX_CHAR_COUNT } from "../../src/features/writing-checker/constants.js";
import { countEffectiveWords } from "../../src/lib/wordCount.js";
import {
  createTestSession,
  isValidTestSession,
  normalizeDraft,
  submittedSession,
  testAnswerBand,
  timeAttackExpiryPlan,
  withDraft
} from "../../src/features/writing-checker/lib/testSession.js";

function words(count) {
  const tokens = ["I"];
  for (let index = 1; index < count; index += 1) tokens.push("word");
  return `${tokens.join(" ")}.`;
}

test("createTestSession defaults to a paused timer with a topic", () => {
  const now = Date.now();
  const session = createTestSession({ startedAt: now, id: "fixed" });
  assert.equal(session.id, "fixed");
  assert.equal(session.startedAt, now);
  assert.equal(session.started, false);
  assert.equal(session.endsAt, null);
  assert.equal(session.submitted, false);
  assert.equal(session.draft, "");
  assert.equal(session.inFlight, false);
  assert.ok(typeof session.topic === "string" && session.topic.length > 0);
});

test("createTestSession respects overrides and can start immediately", () => {
  const now = Date.now();
  const session = createTestSession({
    topic: "Custom topic",
    submitted: true,
    started: true,
    startedAt: now,
    id: "custom"
  });
  assert.equal(session.topic, "Custom topic");
  assert.equal(session.submitted, true);
  assert.equal(session.started, true);
  assert.equal(session.startedAt, now);
  assert.equal(session.endsAt, now + TEST_MODE.durationMs);
  assert.equal(session.id, "custom");
});

test("isValidTestSession validates structure", () => {
  const session = createTestSession();
  assert.ok(isValidTestSession(session));
  assert.equal(isValidTestSession({}), false);
  assert.equal(
    isValidTestSession({ ...session, topic: "", submitted: "nope" }),
    false
  );
  assert.equal(isValidTestSession({ ...session, started: "nope" }), false);
  assert.equal(
    isValidTestSession({ ...session, started: true, endsAt: "soon" }),
    false
  );
  assert.equal(isValidTestSession({ ...session, draft: 12 }), false);
  assert.equal(isValidTestSession({ ...session, inFlight: "yes" }), false);
  const legacy = { ...session };
  delete legacy.draft;
  delete legacy.inFlight;
  assert.equal(isValidTestSession(legacy), true);
});

test("normalizeDraft caps the stored draft at 400 characters", () => {
  assert.equal(normalizeDraft(undefined), "");
  assert.equal(normalizeDraft(null), "");
  assert.equal(normalizeDraft("ok"), "ok");
  const long = "a".repeat(MAX_CHAR_COUNT + 25);
  assert.equal(normalizeDraft(long).length, MAX_CHAR_COUNT);
});

test("an expired empty draft resets and does not submit", () => {
  const now = 1_000_000;
  for (const draft of ["", "   ", "..."]) {
    const session = createTestSession({
      id: "empty",
      started: true,
      startedAt: now - TEST_MODE.durationMs,
      endsAt: now - 1,
      draft
    });
    assert.equal(countEffectiveWords(draft), 0);
    assert.equal(timeAttackExpiryPlan(session, now), "reset");
    assert.equal(testAnswerBand(countEffectiveWords(draft)), "reset");
  }
});

test("an expired draft of 1-14 words submits once and is unscored", () => {
  const now = 1_000_000;
  for (const count of [1, 14]) {
    const draft = words(count);
    const session = createTestSession({
      id: `short-${count}`,
      started: true,
      startedAt: now - TEST_MODE.durationMs,
      endsAt: now,
      draft
    });
    assert.equal(countEffectiveWords(draft), count);
    assert.equal(timeAttackExpiryPlan(session, now), "submit");
    assert.equal(testAnswerBand(count), "unscored");
    assert.equal(timeAttackExpiryPlan({ ...session, inFlight: true }, now), "skip-in-flight");
  }
});

test("an expired draft of 15 or more words submits once and is scored", () => {
  const now = 1_000_000;
  const draft = words(15);
  const session = createTestSession({
    id: "long",
    started: true,
    startedAt: now - TEST_MODE.durationMs,
    endsAt: now - 5,
    draft
  });
  assert.equal(countEffectiveWords(draft), 15);
  assert.equal(timeAttackExpiryPlan(session, now), "submit");
  assert.equal(testAnswerBand(15), "scored");
});

test("a running session is restored and not submitted", () => {
  const now = 1_000_000;
  const session = createTestSession({
    id: "running",
    started: true,
    startedAt: now,
    endsAt: now + 1,
    draft: words(20)
  });
  assert.equal(timeAttackExpiryPlan(session, now), "restore");
  assert.equal(timeAttackExpiryPlan({ ...session, endsAt: null }, now), "restore");
});

test("an in-flight session is not submitted again", () => {
  const now = 1_000_000;
  const session = createTestSession({
    id: "flying",
    started: true,
    startedAt: now - TEST_MODE.durationMs,
    endsAt: now - 1,
    draft: words(15),
    inFlight: true
  });
  assert.equal(timeAttackExpiryPlan(session, now), "skip-in-flight");
  assert.equal(timeAttackExpiryPlan({ ...session, draft: "" }, now), "skip-in-flight");
});

test("starting, submitting, and leaving clear the draft", () => {
  const fresh = createTestSession({ id: "new" });
  assert.equal(fresh.started, false);
  assert.equal(fresh.draft, "");
  assert.equal(fresh.inFlight, false);

  const writing = withDraft(
    createTestSession({ id: "live", started: true, draft: words(3), inFlight: true }),
    words(4)
  );
  assert.equal(countEffectiveWords(writing.draft), 4);

  const submitted = submittedSession(writing);
  assert.equal(submitted.submitted, true);
  assert.equal(submitted.draft, "");
  assert.equal(submitted.inFlight, false);
  assert.equal(timeAttackExpiryPlan(submitted, Date.now()), "none");

  const exited = createTestSession({ id: "again" });
  assert.equal(exited.started, false);
  assert.equal(exited.draft, "");
  assert.equal(timeAttackExpiryPlan(exited, Date.now()), "none");
});
