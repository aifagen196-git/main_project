import express from "express";
import { supabase } from "../config/supabase.js";
import { readTicket } from "../services/chat/crypto.js";
import { readChatFile } from "../services/chat/files.js";

// GET /api/chat-files?t=<ticket> — downloads a chat attachment (staff chat or
// support chat), decrypted. The ticket is the permission: the API only hands
// one out after checking the person may see that message (the …/file routes
// in chat, support and admin support), and it expires after 2 minutes.
// No sign-in header here, because the browser opens this in a new tab.
const router = express.Router();

const asciiName = (n) => n.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

router.get("/", async (req, res) => {
  const id = readTicket(req.query.t);
  if (!id) return res.status(410).type("text/plain").send("This download link has expired. Go back and open the file again.");

  const { data: msg } = await supabase
    .from("chat_messages")
    .select("id, conversation_id, attachment, deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (!msg?.attachment?.path || msg.deleted_at) return res.status(404).type("text/plain").send("File not found.");

  let file;
  try {
    file = await readChatFile(msg);
  } catch (e) {
    console.error("chat file open failed", e.message);
    return res.status(500).type("text/plain").send("This file can't be opened.");
  }
  if (!file) return res.status(404).type("text/plain").send("File not found.");

  // Always a download, never rendered by the browser on the API's origin.
  res.set({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${asciiName(file.name)}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "Content-Length": String(file.bytes.length),
    "Cache-Control": "no-store, private",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
  });
  return res.end(file.bytes);
});

export default router;
