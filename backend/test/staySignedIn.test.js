import test from "node:test";
import assert from "node:assert/strict";
import { isOutage } from "../src/utils/authOutage.js";
import { needsTwoStep, twoStepMode } from "../src/utils/twoStep.js";

test("a busy or unreachable sign-in service is an outage, not a sign-out", () => {
  for (const e of [
    { status: 504, name: "AuthRetryableFetchError", message: "{}" },
    { status: 0, name: "AuthRetryableFetchError", message: "fetch failed" },
    { status: 500, code: "unexpected_failure" },
    { status: 429, code: "over_request_rate_limit" },
    { status: 408, code: "request_timeout" },
  ]) assert.equal(isOutage(e), true, JSON.stringify(e));
  for (const e of [
    null,
    { status: 400, code: "refresh_token_not_found", message: "Invalid Refresh Token: Refresh Token Not Found" },
    { status: 403, code: "bad_jwt", message: "invalid JWT: token is expired" },
    { status: 403, code: "session_not_found" },
    { status: 400, code: "invalid_credentials" },
  ]) assert.equal(isOutage(e), false, JSON.stringify(e));
});

test("two-step setting: on by default, and a typo never turns it off", () => {
  const req = (aal) => ({ get: () => `Bearer x.${Buffer.from(JSON.stringify({ aal })).toString("base64url")}.y` });
  const before = process.env.STAFF_TWO_STEP;
  const need = (v, isAdmin, aal = "aal1") => {
    process.env.STAFF_TWO_STEP = v;
    return needsTwoStep(req(aal), { isAdmin });
  };
  for (const v of ["", "all", "of", "false", "no"]) {
    process.env.STAFF_TWO_STEP = v;
    assert.equal(twoStepMode(), "all");
    assert.equal(need(v, false), true);
  }
  assert.equal(need("admins", true), true);
  assert.equal(need("admins", false), false);
  assert.equal(need(" OFF ", true), false);
  assert.equal(need("all", true, "aal2"), false);
  if (before === undefined) delete process.env.STAFF_TWO_STEP;
  else process.env.STAFF_TWO_STEP = before;
});
