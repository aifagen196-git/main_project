import crypto from "node:crypto";
import multer from "multer";
import { supabase } from "../../config/supabase.js";

// File attachments for chat messages (staff chat and support chat): a private
// bucket, 10 MB per file, downloads only through short-lived signed links.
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
 * Stores an uploaded file under the conversation's folder.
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
  const { error } = await supabase.storage.from(CHAT_BUCKET).upload(path, file.buffer, { contentType: type, upsert: false });
  if (error) return { error: "Could not store the file. Please try again." };
  return { attachment: { path, name, size: file.size, type } };
}

export const removeChatFiles = (paths) =>
  paths.length ? supabase.storage.from(CHAT_BUCKET).remove(paths).catch(() => {}) : Promise.resolve();

/** A 2-minute download link that saves under the file's own name. */
export async function chatFileLink(attachment) {
  const { data, error } = await supabase.storage
    .from(CHAT_BUCKET)
    .createSignedUrl(attachment.path, 120, { download: attachment.name });
  return error || !data?.signedUrl ? null : data.signedUrl;
}
