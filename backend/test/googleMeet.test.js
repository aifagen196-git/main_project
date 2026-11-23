import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { buildAssertion, googleMeetConfigured } from "../src/services/meetings/google.js";

test("google: the token assertion is a valid RS256 JWT for the calendar user", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const jwt = buildAssertion({ email: "svc@proj.iam.gserviceaccount.com", privateKey: pem }, "meetings@example.com", 1000);
  const [h, c, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(c, "base64url"));
  assert.equal(claims.iss, "svc@proj.iam.gserviceaccount.com");
  assert.equal(claims.sub, "meetings@example.com");
  assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/calendar.events");
  assert.equal(claims.exp - claims.iat, 3600);
  const ok = crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url"));
  assert.ok(ok);
});

test("google: off without settings", () => {
  const before = { f: process.env.GOOGLE_SERVICE_ACCOUNT_FILE, u: process.env.GOOGLE_CALENDAR_USER };
  delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  delete process.env.GOOGLE_CALENDAR_USER;
  assert.equal(googleMeetConfigured(), false);
  if (before.f) process.env.GOOGLE_SERVICE_ACCOUNT_FILE = before.f;
  if (before.u) process.env.GOOGLE_CALENDAR_USER = before.u;
});
