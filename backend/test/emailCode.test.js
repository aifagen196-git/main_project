import { test } from "node:test";
import assert from "node:assert/strict";

import { checkCode, codeRecord, newCode, waitBeforeResend, CODE_TTL_MS, MAX_TRIES } from "../src/utils/emailCode.js";

const uid = "11111111-1111-1111-1111-111111111111";
const now = Date.parse("2026-11-21T10:00:00Z");

test("email code: six digits, zero-padded", () => {
  for (let i = 0; i < 200; i++) assert.match(newCode(), /^\d{6}$/);
});

test("email code: the right code passes, others fail", () => {
  const rec = codeRecord(uid, "012345", now);
  assert.equal(rec.hash.includes("012345"), false);
  assert.equal(checkCode(rec, uid, "012345", now + 1000), "ok");
  assert.equal(checkCode(rec, uid, "012346", now + 1000), "wrong");
  assert.equal(checkCode(rec, "another-user", "012345", now + 1000), "wrong");
});

test("email code: expires, locks after too many tries, missing", () => {
  const rec = codeRecord(uid, "123456", now);
  assert.equal(checkCode(rec, uid, "123456", now + CODE_TTL_MS + 1), "expired");
  assert.equal(checkCode({ ...rec, tries: MAX_TRIES }, uid, "123456", now), "locked");
  assert.equal(checkCode(null, uid, "123456", now), "none");
});

test("email code: 30 seconds between sends", () => {
  const rec = codeRecord(uid, "123456", now);
  assert.equal(waitBeforeResend(rec, now + 1000), 29);
  assert.equal(waitBeforeResend(rec, now + 30_000), 0);
  assert.equal(waitBeforeResend(undefined, now), 0);
});
