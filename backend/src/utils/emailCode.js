import crypto from "node:crypto";

// Six-digit email verification codes. The code itself is never stored: the
// account's app_metadata.email_code keeps a salted hash, when it expires, when
// it was sent and how many wrong tries it has had. app_metadata can only be
// changed with the service key, so users can't touch it.

export const CODE_TTL_MS = 15 * 60 * 1000; // a code works for 15 minutes
export const RESEND_GAP_MS = 30 * 1000; // a new code at most every 30 seconds
export const MAX_TRIES = 5; // wrong tries before the code stops working

export function newCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashCode(userId, code) {
  return crypto.createHash("sha256").update(`${userId}:${code}`).digest("hex");
}

// What to store for a freshly sent code.
export function codeRecord(userId, code, now = Date.now()) {
  return {
    hash: hashCode(userId, code),
    expires_at: new Date(now + CODE_TTL_MS).toISOString(),
    sent_at: new Date(now).toISOString(),
    tries: 0,
  };
}

// Seconds to wait before another code may be sent (0 = send now).
export function waitBeforeResend(record, now = Date.now()) {
  if (!record?.sent_at) return 0;
  const left = Date.parse(record.sent_at) + RESEND_GAP_MS - now;
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

// "ok" | "none" (no code sent) | "expired" | "locked" (too many tries) | "wrong"
export function checkCode(record, userId, code, now = Date.now()) {
  if (!record?.hash) return "none";
  if (Date.parse(record.expires_at) < now) return "expired";
  if ((record.tries || 0) >= MAX_TRIES) return "locked";
  const given = Buffer.from(hashCode(userId, String(code)), "hex");
  const want = Buffer.from(record.hash, "hex");
  return given.length === want.length && crypto.timingSafeEqual(given, want) ? "ok" : "wrong";
}
