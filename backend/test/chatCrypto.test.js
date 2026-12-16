import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  sealText,
  openText,
  sealFile,
  openFile,
  isSealedText,
  isSealedFile,
  fileTicket,
  readTicket,
  encryptionEnabled,
  UNREADABLE,
} from "../src/services/chat/crypto.js";
import { describeDevice, deviceUserAgent } from "../src/services/auth/sessions.js";

const KEY_A = crypto.randomBytes(32).toString("base64");
const KEY_B = crypto.randomBytes(32).toString("hex");
const CONV = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function withKeys(current, old, fn) {
  const prev = [process.env.CHAT_ENCRYPTION_KEY, process.env.CHAT_ENCRYPTION_KEYS_OLD];
  process.env.CHAT_ENCRYPTION_KEY = current ?? "";
  process.env.CHAT_ENCRYPTION_KEYS_OLD = old ?? "";
  try {
    return fn();
  } finally {
    [process.env.CHAT_ENCRYPTION_KEY, process.env.CHAT_ENCRYPTION_KEYS_OLD] = prev.map((v) => v ?? "");
  }
}

test("text round-trips and is not readable at rest", () =>
  withKeys(KEY_A, "", () => {
    const msg = "Client salary offer: ₹18,00,000 — keep this private 🙂";
    const sealed = sealText(msg, CONV);
    assert.ok(isSealedText(sealed));
    assert.ok(!sealed.includes("salary"));
    assert.equal(openText(sealed, CONV), msg);
    // Same text twice gives different ciphertext (random IV).
    assert.notEqual(sealText(msg, CONV), sealed);
  }));

test("sealed text is bound to its conversation", () =>
  withKeys(KEY_A, "", () => {
    const sealed = sealText("hello", CONV);
    assert.equal(openText(sealed, OTHER), UNREADABLE);
  }));

test("tampering is detected", () =>
  withKeys(KEY_A, "", () => {
    const sealed = sealText("pay 100", CONV);
    const flipped = sealed.slice(0, -2) + (sealed.at(-2) === "A" ? "B" : "A") + sealed.at(-1);
    assert.equal(openText(flipped, CONV), UNREADABLE);
  }));

test("plain (older) text passes through; no key = no encryption", () => {
  withKeys(KEY_A, "", () => assert.equal(openText("old message", CONV), "old message"));
  withKeys("", "", () => {
    assert.equal(encryptionEnabled(), false);
    assert.equal(sealText("x", CONV), "x");
  });
});

test("key rotation: old values still open with the old key listed", () => {
  const sealed = withKeys(KEY_A, "", () => sealText("secret", CONV));
  withKeys(KEY_B, KEY_A, () => assert.equal(openText(sealed, CONV), "secret"));
  withKeys(KEY_B, "", () => assert.equal(openText(sealed, CONV), UNREADABLE));
});

test("max-length message fits the database limit when sealed", () =>
  withKeys(KEY_A, "", () => {
    const worst = "😀".repeat(2000); // 4000 JS chars, 8000 UTF-8 bytes
    assert.ok(sealText(worst, CONV).length <= 24000);
  }));

test("files round-trip, bound to their path", () =>
  withKeys(KEY_A, "", () => {
    const bytes = crypto.randomBytes(5000);
    const sealed = sealFile(bytes, `${CONV}/a`);
    assert.ok(isSealedFile(sealed));
    assert.ok(openFile(sealed, `${CONV}/a`).equals(bytes));
    assert.throws(() => openFile(sealed, `${CONV}/b`));
    // Unencrypted (older) file comes back unchanged.
    assert.ok(openFile(bytes, `${CONV}/a`).equals(bytes));
  }));

test("download tickets: valid, expire, can't be forged", () =>
  withKeys(KEY_A, "", () => {
    const now = Date.now();
    const t = fileTicket(42, now);
    assert.equal(readTicket(t, now), 42);
    assert.equal(readTicket(t, now + 121_000), 0);
    assert.equal(readTicket(t.replace(/^42\./, "43."), now), 0);
    assert.equal(readTicket("junk", now), 0);
  }));

test("device labels", () => {
  assert.equal(
    describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36").label,
    "Chrome on Windows",
  );
  const iphoneUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const iphone = describeDevice(iphoneUa);
  assert.deepEqual(iphone, { label: "Safari on iPhone", kind: "phone" });
  assert.equal(describeDevice("node").label, "Unknown device");
  // What the API sends Supabase: no browser look-alike, device survives the round trip.
  const sent = deviceUserAgent(iphoneUa);
  assert.ok(!/Mozilla/.test(sent));
  assert.deepEqual(describeDevice(sent), { label: "Safari on iPhone", kind: "phone" });
  assert.equal(describeDevice("").label, "Unknown device");
});

test("text typed to look encrypted is still encrypted", () => {
  withKeys(KEY_A, "", () => {
    const typed = "e1:hello";
    const sealed = sealText(typed, CONV);
    assert.notEqual(sealed, typed);
    assert.equal(openText(sealed, CONV), typed);
  });
});
