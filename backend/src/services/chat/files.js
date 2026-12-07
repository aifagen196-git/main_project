import crypto from "node:crypto";
import multer from "multer";
import { supabase } from "../../config/supabase.js";
import { sealFile, openFile, sealText, openText, fileTicket, encryptionEnabled } from "./crypto.js";

// File attachments for chat messages (staff chat and support chat): a private
// bucket, 10 MB per file. With CHAT_ENCRYPTION_KEY set, the bytes and the
// file name are encrypted before they're stored (crypto.js), and downloads go
// through the API (routes/chatFiles.routes.js), which decrypts them.
export const CHAT_BUCKET = "chat-files";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

// Files people can't open safely or that are just executables.
export const BLOCKED_EXT = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|js|jar|apk|dll|sh|html?|svg|xhtml)$/i;

export const safeName = (n) =>
  String(n || "file")
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-120) || "file";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

/** Express middleware: reads one multipart "file" field into req.file. */
export function readOneFile(req, res, next) {
  upload.single("file")(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        success: false,
        message: err.code === "LIMIT_FILE_SIZE" ? "Files can be up to 10 MB." : "Could not read the file.",
      });
    }
    return next();
  });
}

/**
 * Stores an uploaded file under the conversation's folder, encrypted.
 * Returns { attachment } or { error } (a message for the user).
 * `allowed` (optional RegExp) limits the file name to known-safe types.
 */
export async function storeChatFile(conversationId, file, allowed) {
  if (!file?.size) return { error: "Choose a file to send." };
  const name = safeName(file.originalname);
  if (BLOCKED_EXT.test(name)) return { error: "That type of file can't be sent. Zip it first if you need to share it." };
  if (allowed && !allowed.test(name)) return { error: "Send a picture, PDF, Word, Excel or text file." };

  const path = `${conversationId}/${crypto.randomUUID()}`;
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.mimetype || "") ? file.mimetype : "application/octet-stream";
  const enc = encryptionEnabled();
  const bytes = sealFile(file.buffer, path);
  // Storage sees only an opaque blob when encrypted.
  const { error } = await supabase.storage
    .from(CHAT_BUCKET)
    .upload(path, bytes, { contentType: enc ? "application/octet-stream" : type, upsert: false });
  if (error) return { error: "Could not store the file. Please try again." };
  return { attachment: { path, name: sealText(name, conversationId), size: file.size, type, ...(enc ? { enc: 1 } : {}) } };
}

export const removeChatFiles = (paths) =>
  paths.length ? supabase.storage.from(CHAT_BUCKET).remove(paths).catch(() => {}) : Promise.resolve();

/** The attachment as clients see it: real name, no storage path. */
export function attachmentOut(m) {
  const a = m.attachment;
  if (!a || m.deleted_at) return null;
  return { name: openText(a.name, m.conversation_id), size: a.size, type: a.type };
}

/** Reads and decrypts a stored attachment. Returns { bytes, name, type } or null. */
export async function readChatFile(m) {
  const a = m.attachment;
  if (!a?.path) return null;
  const { data, error } = await supabase.storage.from(CHAT_BUCKET).download(a.path);
  if (error || !data) return null;
  const bytes = openFile(Buffer.from(await data.arrayBuffer()), a.path);
  return { bytes, name: openText(a.name, m.conversation_id), type: a.type };
}

/**
 * A 2-minute download link for a message's file, served by the API itself
 * (it decrypts). Absolute, because the portals run on other origins.
 */
export function chatFileLink(req, messageId) {
  const base =
    process.env.API_PUBLIC_URL?.replace(/\/+$/, "") ||
    `${String(req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim()}://${req.get("host")}`;
  return `${base}/api/chat-files?t=${encodeURIComponent(fileTicket(messageId))}`;
}
