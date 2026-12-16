import crypto from "node:crypto";

// Encryption at rest for chat (staff messaging and customer support).
//
// Message text, attachment file names and the files themselves are sealed
// with AES-256-GCM before they reach the database or storage, using a key
// that only the API server has (CHAT_ENCRYPTION_KEY). Someone with database
// or storage access alone (the Supabase dashboard, a backup, the collectors'
// key) sees only ciphertext.
//
// Each value is bound to where it belongs (the conversation, or the file's
// storage path) as GCM "additional data", so a sealed message copied into
// another conversation won't open.
//
// Key rotation: put the new key in CHAT_ENCRYPTION_KEY and the old one(s) in
// CHAT_ENCRYPTION_KEYS_OLD (comma-separated). Old values keep opening; new
// ones use the new key. scripts/encryptChatHistory.mjs re-seals everything.
//
// Values written before encryption was switched on are plain text and are
// returned as they are, so turning it on needs no downtime.

const TEXT_PREFIX = "e1:";
const FILE_MAGIC = Buffer.from("AFE1"); // 4 bytes
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KID_BYTES = 4;

function parseKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (buf.length !== 32) throw new Error("CHAT_ENCRYPTION_KEY must be 32 bytes (base64 or 64 hex characters).");
  return buf;
}

const kidOf = (key) => crypto.createHash("sha256").update("aifagen-chat-kid").update(key).digest().subarray(0, KID_BYTES);

let cache = null;
function keys() {
  const sig = `${process.env.CHAT_ENCRYPTION_KEY || ""}|${process.env.CHAT_ENCRYPTION_KEYS_OLD || ""}`;
  if (cache?.sig === sig) return cache;
  const current = parseKey(process.env.CHAT_ENCRYPTION_KEY);
  const all = new Map();
  const add = (k) => k && all.set(kidOf(k).toString("hex"), k);
  add(current);
  for (const old of String(process.env.CHAT_ENCRYPTION_KEYS_OLD || "").split(",")) add(parseKey(old));
  cache = { sig, current, currentKid: current ? kidOf(current) : null, all };
  return cache;
}

/** True when new messages and files are being encrypted. */
export const encryptionEnabled = () => Boolean(keys().current);

/** Checks the configured keys once at start-up; returns a status line. */
export function encryptionStatus() {
  try {
    return encryptionEnabled()
      ? "Chat encryption: on"
      : "Chat encryption: OFF (set CHAT_ENCRYPTION_KEY; new chat messages are stored as plain text)";
  } catch (e) {
    return `Chat encryption: MISCONFIGURED (${e.message})`;
  }
}

function seal(plain, aad) {
  const { current, currentKid } = keys();
  const iv = crypto.randomBytes(IV_BYTES);
  const c = crypto.createCipheriv("aes-256-gcm", current, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { kid: currentKid, iv, tag: c.getAuthTag(), ct };
}

function open(kid, iv, tag, ct, aad) {
  const key = keys().all.get(kid.toString("hex"));
  if (!key) throw new Error("No key for this value.");
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

const textAad = (scope) => `chat-text:${scope}`;
const fileAad = (path) => `chat-file:${path}`;

export const isSealedText = (v) => typeof v === "string" && v.startsWith(TEXT_PREFIX);

/**
 * Seals text for a conversation. Without a key, returns it unchanged. Always
 * seals, even text that looks sealed: someone typing "e1:..." must not skip it.
 */
export function sealText(text, conversationId) {
  if (text == null || !encryptionEnabled()) return text;
  const { kid, iv, tag, ct } = seal(Buffer.from(String(text), "utf8"), textAad(conversationId));
  return TEXT_PREFIX + Buffer.concat([kid, iv, tag, ct]).toString("base64url");
}

/** Shown in place of a message the server can't open (wrong or missing key). */
export const UNREADABLE = "[This message can't be shown: encryption key missing on the server.]";

/** Opens text sealed by sealText. Plain (older) text comes back as it is. */
export function openText(value, conversationId) {
  if (!isSealedText(value)) return value;
  try {
    const raw = Buffer.from(value.slice(TEXT_PREFIX.length), "base64url");
    const kid = raw.subarray(0, KID_BYTES);
    const iv = raw.subarray(KID_BYTES, KID_BYTES + IV_BYTES);
    const tag = raw.subarray(KID_BYTES + IV_BYTES, KID_BYTES + IV_BYTES + TAG_BYTES);
    const ct = raw.subarray(KID_BYTES + IV_BYTES + TAG_BYTES);
    return open(kid, iv, tag, ct, textAad(conversationId)).toString("utf8");
  } catch {
    return UNREADABLE;
  }
}

export const isSealedFile = (buf) => Buffer.isBuffer(buf) && buf.length > 4 && buf.subarray(0, 4).equals(FILE_MAGIC);

/** Seals file bytes stored at `path`. Without a key, returns them unchanged. */
export function sealFile(buffer, path) {
  if (!encryptionEnabled()) return buffer;
  const { kid, iv, tag, ct } = seal(buffer, fileAad(path));
  return Buffer.concat([FILE_MAGIC, kid, iv, tag, ct]);
}

/** Opens file bytes. Plain (older) files come back as they are; throws if it can't open. */
export function openFile(buffer, path) {
  if (!isSealedFile(buffer)) return buffer;
  let o = FILE_MAGIC.length;
  const kid = buffer.subarray(o, (o += KID_BYTES));
  const iv = buffer.subarray(o, (o += IV_BYTES));
  const tag = buffer.subarray(o, (o += TAG_BYTES));
  return open(kid, iv, tag, buffer.subarray(o), fileAad(path));
}

// ---------------------------------------------------------------------------
// Download links: files are decrypted by the API, so a download goes through
// it. The link carries a short-lived signed ticket instead of the user's
// sign-in token (a new tab can't send headers). The ticket rides in the query
// string, which the request log leaves out.
// ---------------------------------------------------------------------------

const TICKET_SECONDS = 120;
let fallbackSecret = null;
function ticketKey() {
  const { current } = keys();
  if (current) return crypto.createHmac("sha256", current).update("aifagen-chat-ticket").digest();
  // No encryption key: a per-process secret (tickets last 2 minutes anyway).
  fallbackSecret ||= crypto.randomBytes(32);
  return fallbackSecret;
}

/** A ticket for one message's file, valid for 2 minutes. */
export function fileTicket(messageId, now = Date.now()) {
  const exp = Math.floor(now / 1000) + TICKET_SECONDS;
  const payload = `${messageId}.${exp}`;
  const sig = crypto.createHmac("sha256", ticketKey()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

/** The message id the ticket is for, or 0 if it's forged or expired. */
export function readTicket(ticket, now = Date.now()) {
  const m = /^(\d{1,18})\.(\d{1,12})\.([\w-]{43})$/.exec(String(ticket || ""));
  if (!m) return 0;
  const [, id, exp, sig] = m;
  if (Number(exp) < Math.floor(now / 1000)) return 0;
  const want = crypto.createHmac("sha256", ticketKey()).update(`${id}.${exp}`).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return 0;
  return Number(id);
}

/**
 * A short signed token for `purpose` carrying `value` (letters, digits, - and :),
 * valid for `seconds`. Used where a request can't carry the sign-in header,
 * e.g. the "hang up" a closing page sends with navigator.sendBeacon.
 */
export function signToken(purpose, value, seconds) {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const payload = `${value}.${exp}`;
  const sig = crypto.createHmac("sha256", ticketKey()).update(`${purpose}|${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

/** The value inside a token from signToken, or null if forged or expired. */
export function readToken(purpose, token) {
  const m = /^([\w:-]{1,200})\.(\d{1,12})\.([\w-]{43})$/.exec(String(token || ""));
  if (!m || Number(m[2]) < Math.floor(Date.now() / 1000)) return null;
  const want = crypto.createHmac("sha256", ticketKey()).update(`${purpose}|${m[1]}.${m[2]}`).digest();
  const got = Buffer.from(m[3], "base64url");
  return got.length === want.length && crypto.timingSafeEqual(got, want) ? m[1] : null;
}
