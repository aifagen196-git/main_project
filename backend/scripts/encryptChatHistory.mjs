// Encrypts chat history written before CHAT_ENCRYPTION_KEY was set: message
// text, attachment names and the stored files (staff chat and support chat).
// Safe to run more than once: anything already encrypted is skipped.
//
//   node scripts/encryptChatHistory.mjs            # dry run: counts only
//   node scripts/encryptChatHistory.mjs --apply    # encrypt
//   node scripts/encryptChatHistory.mjs --apply --rotate
//       # after a key change: re-encrypt everything with the new key
//       # (CHAT_ENCRYPTION_KEY = new, CHAT_ENCRYPTION_KEYS_OLD = old)
//
// Needs the same .env as the API (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// CHAT_ENCRYPTION_KEY). Keep a database backup before the first --apply.
import "dotenv/config";
import { supabase } from "../src/config/supabase.js";
import {
  encryptionEnabled,
  isSealedText,
  isSealedFile,
  sealText,
  openText,
  sealFile,
  openFile,
  UNREADABLE,
} from "../src/services/chat/crypto.js";

const APPLY = process.argv.includes("--apply");
const ROTATE = process.argv.includes("--rotate");
const BUCKET = "chat-files";

if (!encryptionEnabled()) {
  console.error("CHAT_ENCRYPTION_KEY is not set. Nothing to do.");
  process.exit(1);
}

// sealText leaves already-sealed text alone, so for --rotate open it first.
const sealFresh = (plain, convId) => (isSealedText(plain) ? plain : sealText(plain, convId));

const stats = { rows: 0, bodies: 0, names: 0, files: 0, missingFiles: 0, failed: 0 };
let after = 0;

for (;;) {
  const { data, error } = await supabase
    .from("chat_messages")
    .select("id, conversation_id, body, attachment, deleted_at")
    .gt("id", after)
    .order("id")
    .limit(200);
  if (error) throw new Error(error.message);
  if (!data.length) break;

  for (const m of data) {
    after = m.id;
    stats.rows += 1;
    const patch = {};
    try {
      // Text
      if (m.body != null && (ROTATE || !isSealedText(m.body))) {
        const plain = openText(m.body, m.conversation_id);
        if (plain === UNREADABLE) throw new Error("text can't be opened with the configured keys");
        patch.body = sealFresh(plain, m.conversation_id);
        stats.bodies += 1;
      }
      // Attachment name + file
      const a = m.attachment;
      if (a?.path) {
        const next = { ...a };
        if (ROTATE || !isSealedText(a.name)) {
          const plainName = openText(a.name, m.conversation_id);
          if (plainName === UNREADABLE) throw new Error("file name can't be opened with the configured keys");
          next.name = sealFresh(plainName, m.conversation_id);
          stats.names += 1;
        }
        if (ROTATE || !a.enc) {
          const { data: blob, error: dErr } = await supabase.storage.from(BUCKET).download(a.path);
          if (dErr || !blob) {
            stats.missingFiles += 1;
          } else {
            const stored = Buffer.from(await blob.arrayBuffer());
            if (ROTATE || !isSealedFile(stored)) {
              const sealed = sealFile(openFile(stored, a.path), a.path);
              if (APPLY) {
                const { error: uErr } = await supabase.storage
                  .from(BUCKET)
                  .upload(a.path, sealed, { contentType: "application/octet-stream", upsert: true });
                if (uErr) throw new Error(`file upload: ${uErr.message}`);
              }
              stats.files += 1;
            }
            next.enc = 1;
          }
        }
        if (JSON.stringify(next) !== JSON.stringify(a)) patch.attachment = next;
      }
      if (APPLY && Object.keys(patch).length) {
        const { error: wErr } = await supabase.from("chat_messages").update(patch).eq("id", m.id);
        if (wErr) throw new Error(wErr.message);
      }
    } catch (e) {
      stats.failed += 1;
      console.error(`message ${m.id}: ${e.message}`);
    }
  }
}

console.log(`${APPLY ? "Encrypted" : "Would encrypt"}${ROTATE ? " (re-key)" : ""}:`, stats);
if (!APPLY) console.log("Dry run. Add --apply to write.");
