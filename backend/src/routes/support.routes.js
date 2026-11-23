import express from "express";
import { supabase } from "../config/supabase.js";
import { heavyRateLimiter } from "../middleware/rateLimiter.js";
import { readOneFile, storeChatFile, removeChatFiles, chatFileLink } from "../services/chat/files.js";
import {
  supportConversation,
  ensureSupportConversation,
  postSupportMessage,
  supportMessages,
  messagesForCustomer,
  customerSentRecently,
  cleanBody,
  toId,
  CUSTOMER_BURST,
  CUSTOMER_FILE_TYPES,
  MESSAGE_FIELDS,
} from "../services/chat/support.js";

// Help chat for signed-in customers: one conversation with the AIFAGen
// support team (admins answer from the admin console, adminSupport.routes.js).
// Mounted after requireAuth + requireVerified. Open screens poll /sync.
const router = express.Router();

const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });

async function unreadFor(conv) {
  if (!conv) return 0;
  const { count } = await supabase
    .from("chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conv.id)
    .gt("id", conv.customer_read_id || 0)
    .neq("sender_id", conv.customer_id)
    .not("sender_id", "is", null)
    .is("deleted_at", null);
  return count || 0;
}

const convOut = (c) => (c ? { id: c.id, status: c.status } : null);

// GET / — the conversation (null before the first message), its latest
// messages and the unread count.
router.get("/", async (req, res) => {
  try {
    const conv = await supportConversation(req.user.id);
    if (!conv) return res.json({ success: true, conversation: null, messages: [], unread: 0, latest_id: 0 });
    const rows = await supportMessages(conv.id);
    return res.json({
      success: true,
      conversation: convOut(conv),
      messages: await messagesForCustomer(rows, req.user.id),
      unread: await unreadFor(conv),
      latest_id: rows.length ? rows[rows.length - 1].id : 0,
      has_more: rows.length === 50,
    });
  } catch (e) {
    console.error("support load failed", e.message);
    return fail(res, 500, "Could not load your messages.");
  }
});

// GET /unread — for the Help button's badge.
router.get("/unread", async (req, res) => {
  try {
    return res.json({ success: true, unread: await unreadFor(await supportConversation(req.user.id)) });
  } catch {
    return fail(res, 500, "Could not check messages.");
  }
});

// GET /messages?before=<id> — older messages.
router.get("/messages", async (req, res) => {
  const conv = await supportConversation(req.user.id).catch(() => null);
  if (!conv) return res.json({ success: true, messages: [] });
  const rows = await supportMessages(conv.id, toId(req.query.before));
  return res.json({ success: true, messages: await messagesForCustomer(rows, req.user.id), has_more: rows.length === 50 });
});

// GET /sync?after=<id> — messages newer than the last one on screen.
router.get("/sync", async (req, res) => {
  const conv = await supportConversation(req.user.id).catch(() => null);
  if (!conv) return res.json({ success: true, messages: [], conversation: null });
  const { data, error } = await supabase
    .from("chat_messages")
    .select(MESSAGE_FIELDS)
    .eq("conversation_id", conv.id)
    .gt("id", toId(req.query.after))
    .order("id")
    .limit(100);
  if (error) return fail(res, 500, "Could not load new messages.");
  return res.json({ success: true, conversation: convOut(conv), messages: await messagesForCustomer(data || [], req.user.id) });
});

async function checkBurst(conv, userId, res) {
  if ((await customerSentRecently(conv.id, userId)) >= CUSTOMER_BURST) {
    fail(res, 429, "You've sent a lot of messages in a short time. Please wait a few minutes; we'll reply as soon as we can.");
    return false;
  }
  return true;
}

// POST /messages { body }
router.post("/messages", async (req, res) => {
  const body = cleanBody(req.body?.body);
  if (!body) return fail(res, 400, "Type a message.");
  try {
    const conv = await ensureSupportConversation(req.user.id);
    if (!(await checkBurst(conv, req.user.id, res))) return undefined;
    const msg = await postSupportMessage(conv, req.user.id, { body }, { fromCustomer: true });
    const [out] = await messagesForCustomer([msg], req.user.id);
    return res.status(201).json({ success: true, conversation: { id: conv.id, status: "open" }, message: out });
  } catch (e) {
    console.error("support send failed", e.message);
    return fail(res, 500, "Your message wasn't sent. Please try again.");
  }
});

// POST /files (multipart: file, body?) — pictures and documents, up to 10 MB.
router.post("/files", heavyRateLimiter, readOneFile, async (req, res) => {
  try {
    const conv = await ensureSupportConversation(req.user.id);
    if (!(await checkBurst(conv, req.user.id, res))) return undefined;
    const stored = await storeChatFile(conv.id, req.file, CUSTOMER_FILE_TYPES);
    if (stored.error) return fail(res, 400, stored.error);
    try {
      const msg = await postSupportMessage(
        conv,
        req.user.id,
        { body: cleanBody(req.body?.body) || null, attachment: stored.attachment },
        { fromCustomer: true },
      );
      const [out] = await messagesForCustomer([msg], req.user.id);
      return res.status(201).json({ success: true, conversation: { id: conv.id, status: "open" }, message: out });
    } catch (e) {
      await removeChatFiles([stored.attachment.path]);
      throw e;
    }
  } catch (e) {
    console.error("support file failed", e.message);
    return fail(res, 500, "Your file wasn't sent. Please try again.");
  }
});

// GET /messages/:id/file — a 2-minute download link, own conversation only.
router.get("/messages/:id/file", async (req, res) => {
  const conv = await supportConversation(req.user.id).catch(() => null);
  const id = toId(req.params.id);
  if (!conv || !id) return fail(res, 404, "File not found.");
  const { data: msg } = await supabase
    .from("chat_messages")
    .select("attachment, deleted_at")
    .eq("id", id)
    .eq("conversation_id", conv.id)
    .maybeSingle();
  if (!msg?.attachment?.path || msg.deleted_at) return fail(res, 404, "File not found.");
  const url = await chatFileLink(msg.attachment);
  if (!url) return fail(res, 500, "Could not open the file.");
  return res.json({ success: true, url, name: msg.attachment.name });
});

// POST /read { last_id } — the customer has seen everything up to last_id.
router.post("/read", async (req, res) => {
  const conv = await supportConversation(req.user.id).catch(() => null);
  const lastId = toId(req.body?.last_id);
  if (!conv || !lastId) return res.json({ success: true });
  if (lastId > (Number(conv.customer_read_id) || 0)) {
    await supabase.from("chat_conversations").update({ customer_read_id: lastId }).eq("id", conv.id);
  }
  return res.json({ success: true });
});

export default router;
