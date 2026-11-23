import express from "express";
import { supabase } from "../config/supabase.js";
import { staffDirectory } from "../services/staff/directory.js";
import { readOneFile, storeChatFile, removeChatFiles, chatFileLink } from "../services/chat/files.js";
import {
  supportConversationById,
  postSupportMessage,
  supportNote,
  supportMessages,
  messagesForStaff,
  cleanBody,
  toId,
  isUuid,
  CONVERSATION_FIELDS,
  MESSAGE_FIELDS,
} from "../services/chat/support.js";

// The support inbox in the admin console: every customer's help chat.
// Mounted at /api/admin/support, behind requireAdmin and the "support"
// section (adminPermissions.js). One shared inbox: staff_read_id is the
// team's read marker, so a reply or "mark read" by any admin clears it.
const router = express.Router();

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const CUSTOMER_FIELDS = "id, email, full_name, plan, subscription_status, created_at";

async function audit(req, action, targetId, detail) {
  const { error } = await supabase.from("admin_audit_log").insert({
    actor_id: req.user?.id || null,
    actor_email: req.user?.email || null,
    action,
    target_type: "support",
    target_id: targetId != null ? String(targetId) : null,
    detail: detail || {},
  });
  if (error) console.error("Audit log write failed", error.message);
}

async function customersById(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const { data } = await supabase.from("profiles").select(CUSTOMER_FIELDS).in("id", unique);
  const map = new Map((data || []).map((p) => [p.id, p]));
  // A customer whose profile is gone still gets a label.
  for (const id of unique) if (!map.has(id)) map.set(id, { id, email: null, full_name: "Deleted account" });
  return map;
}

// Unread = customer messages above the team's read marker, per conversation.
async function unreadCounts(convs) {
  const out = new Map();
  const pending = convs.filter((c) => c.last_message_at);
  if (!pending.length) return out;
  const minRead = Math.min(...pending.map((c) => Number(c.staff_read_id) || 0));
  const { data } = await supabase
    .from("chat_messages")
    .select("id, conversation_id, sender_id")
    .in("conversation_id", pending.map((c) => c.id))
    .gt("id", minRead)
    .is("deleted_at", null)
    .limit(5000);
  const byId = new Map(convs.map((c) => [c.id, c]));
  for (const m of data || []) {
    const c = byId.get(m.conversation_id);
    if (c && m.sender_id === c.customer_id && m.id > (Number(c.staff_read_id) || 0)) {
      out.set(c.id, (out.get(c.id) || 0) + 1);
    }
  }
  return out;
}

async function lastMessages(ids) {
  const out = new Map();
  if (!ids.length) return out;
  // Newest first; the first one seen per conversation is its last message.
  const { data } = await supabase
    .from("chat_messages")
    .select(MESSAGE_FIELDS)
    .in("conversation_id", ids)
    .order("id", { ascending: false })
    .limit(Math.min(ids.length * 5, 1000));
  for (const m of data || []) if (!out.has(m.conversation_id)) out.set(m.conversation_id, m);
  return out;
}

async function latestSupportId() {
  const { data } = await supabase
    .from("chat_messages")
    .select("id, chat_conversations!inner(kind)")
    .eq("chat_conversations.kind", "support")
    .order("id", { ascending: false })
    .limit(1);
  return data?.[0]?.id || 0;
}

// GET /conversations?status=open|closed|all&q=<name or email>
router.get("/conversations", async (req, res) => {
  const status = ["open", "closed", "all"].includes(req.query.status) ? req.query.status : "open";
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";

  let query = supabase
    .from("chat_conversations")
    .select(CONVERSATION_FIELDS)
    .eq("kind", "support")
    .order("last_message_at", { ascending: false })
    .limit(200);
  if (status !== "all") query = query.eq("status", status);
  if (q) {
    const term = q.replace(/[%_,()]/g, " ");
    const { data: matches } = await supabase
      .from("profiles")
      .select("id")
      .or(`email.ilike.%${term}%,full_name.ilike.%${term}%`)
      .limit(200);
    const ids = (matches || []).map((m) => m.id);
    if (!ids.length) return res.json({ success: true, conversations: [], unread_total: 0, latest_id: await latestSupportId() });
    query = query.in("customer_id", ids);
  }
  const { data: convs, error } = await query;
  if (error) return fail(res, 500, error.message);

  const list = convs || [];
  const [customers, unread, last, dir, latestId, { count: openUnreadTotal }] = await Promise.all([
    customersById(list.map((c) => c.customer_id)),
    unreadCounts(list),
    lastMessages(list.map((c) => c.id)),
    staffDirectory(),
    latestSupportId(),
    supabase.from("chat_conversations").select("id", { count: "exact", head: true }).eq("kind", "support").eq("status", "open"),
  ]);

  const conversations = await Promise.all(
    list.map(async (c) => {
      const m = last.get(c.id);
      const [lastOut] = m ? await messagesForStaff([m], customers) : [null];
      return {
        id: c.id,
        status: c.status,
        customer: customers.get(c.customer_id),
        assigned_to: c.assigned_to ? { id: c.assigned_to, name: dir.get(c.assigned_to)?.name || "Former staff" } : null,
        unread: unread.get(c.id) || 0,
        last_message: lastOut,
        last_message_at: c.last_message_at,
        created_at: c.created_at,
      };
    }),
  );
  return res.json({
    success: true,
    conversations,
    unread_total: [...unread.values()].reduce((a, b) => a + b, 0),
    open_count: openUnreadTotal || 0,
    latest_id: latestId,
  });
});

// GET /unread — conversations waiting on the team (nav badge).
router.get("/unread", async (req, res) => {
  const { data } = await supabase
    .from("chat_conversations")
    .select(CONVERSATION_FIELDS)
    .eq("kind", "support")
    .eq("status", "open")
    .order("last_message_at", { ascending: false })
    .limit(200);
  const unread = await unreadCounts(data || []);
  return res.json({ success: true, waiting: unread.size });
});

async function loadConv(req, res) {
  const conv = await supportConversationById(req.params.id);
  if (!conv) fail(res, 404, "Conversation not found.");
  return conv;
}

// GET /conversations/:id/messages?before=<id>
router.get("/conversations/:id/messages", async (req, res) => {
  const conv = await loadConv(req, res);
  if (!conv) return undefined;
  const rows = await supportMessages(conv.id, toId(req.query.before));
  const customers = await customersById([conv.customer_id]);
  const dir = await staffDirectory();
  return res.json({
    success: true,
    conversation: {
      id: conv.id,
      status: conv.status,
      customer: customers.get(conv.customer_id),
      assigned_to: conv.assigned_to ? { id: conv.assigned_to, name: dir.get(conv.assigned_to)?.name || "Former staff" } : null,
      staff_read_id: conv.staff_read_id,
    },
    messages: await messagesForStaff(rows, customers),
    has_more: rows.length === 50,
  });
});

// GET /sync?after=<id> — new messages in any support conversation.
router.get("/sync", async (req, res) => {
  const { data, error } = await supabase
    .from("chat_messages")
    .select(`${MESSAGE_FIELDS}, chat_conversations!inner(kind, customer_id)`)
    .eq("chat_conversations.kind", "support")
    .gt("id", toId(req.query.after))
    .order("id")
    .limit(200);
  if (error) return fail(res, 500, error.message);
  const rows = data || [];
  const customers = await customersById(rows.map((m) => m.chat_conversations.customer_id));
  return res.json({ success: true, messages: await messagesForStaff(rows, customers) });
});

// POST /conversations/:id/messages { body }
router.post("/conversations/:id/messages", async (req, res) => {
  const conv = await loadConv(req, res);
  if (!conv) return undefined;
  const body = cleanBody(req.body?.body);
  if (!body) return fail(res, 400, "Type a message.");
  try {
    const msg = await postSupportMessage(conv, req.user.id, { body }, { fromCustomer: false });
    const [out] = await messagesForStaff([msg]);
    return res.status(201).json({ success: true, message: out });
  } catch (e) {
    return fail(res, 500, e.message);
  }
});

// POST /conversations/:id/files (multipart: file, body?)
router.post("/conversations/:id/files", readOneFile, async (req, res) => {
  const conv = await loadConv(req, res);
  if (!conv) return undefined;
  const stored = await storeChatFile(conv.id, req.file);
  if (stored.error) return fail(res, 400, stored.error);
  try {
    const msg = await postSupportMessage(
      conv,
      req.user.id,
      { body: cleanBody(req.body?.body) || null, attachment: stored.attachment },
      { fromCustomer: false },
    );
    const [out] = await messagesForStaff([msg]);
    return res.status(201).json({ success: true, message: out });
  } catch (e) {
    await removeChatFiles([stored.attachment.path]);
    return fail(res, 500, e.message);
  }
});

async function supportMessage(id) {
  const n = toId(id);
  if (!n) return null;
  const { data } = await supabase
    .from("chat_messages")
    .select(`${MESSAGE_FIELDS}, chat_conversations!inner(kind)`)
    .eq("id", n)
    .eq("chat_conversations.kind", "support")
    .maybeSingle();
  return data;
}

// GET /messages/:id/file
router.get("/messages/:id/file", async (req, res) => {
  const msg = await supportMessage(req.params.id);
  if (!msg?.attachment?.path || msg.deleted_at) return fail(res, 404, "File not found.");
  const url = await chatFileLink(msg.attachment);
  if (!url) return fail(res, 500, "Could not open the file.");
  return res.json({ success: true, url, name: msg.attachment.name });
});

// DELETE /messages/:id — hide a message (e.g. a customer pasted a card number).
router.delete("/messages/:id", async (req, res) => {
  const msg = await supportMessage(req.params.id);
  if (!msg || msg.deleted_at) return fail(res, 404, "Message not found.");
  const { error } = await supabase
    .from("chat_messages")
    .update({ deleted_at: new Date().toISOString(), body: null, attachment: null })
    .eq("id", msg.id);
  if (error) return fail(res, 500, error.message);
  if (msg.attachment?.path) await removeChatFiles([msg.attachment.path]);
  await audit(req, "support.delete_message", msg.conversation_id, { message_id: msg.id });
  return res.json({ success: true });
});

// POST /conversations/:id/read { last_id } — the team has seen up to last_id.
router.post("/conversations/:id/read", async (req, res) => {
  const conv = await loadConv(req, res);
  if (!conv) return undefined;
  const wanted = toId(req.body?.last_id);
  // Never past the conversation's real last message.
  const { data: last } = await supabase
    .from("chat_messages")
    .select("id")
    .eq("conversation_id", conv.id)
    .order("id", { ascending: false })
    .limit(1);
  const lastId = Math.min(wanted, last?.[0]?.id || 0);
  if (lastId > (Number(conv.staff_read_id) || 0)) {
    await supabase.from("chat_conversations").update({ staff_read_id: lastId }).eq("id", conv.id);
  }
  return res.json({ success: true });
});

// PATCH /conversations/:id { status?: "open"|"closed", assigned_to?: uuid|null|"me" }
router.patch("/conversations/:id", async (req, res) => {
  const conv = await loadConv(req, res);
  if (!conv) return undefined;
  const patch = {};
  if (req.body?.status !== undefined) {
    if (!["open", "closed"].includes(req.body.status)) return fail(res, 400, "Unknown status.");
    patch.status = req.body.status;
  }
  if (req.body?.assigned_to !== undefined) {
    const v = req.body.assigned_to === "me" ? req.user.id : req.body.assigned_to;
    if (v === null) patch.assigned_to = null;
    else {
      const dir = await staffDirectory();
      if (!isUuid(v) || !dir.get(v)?.isAdmin) return fail(res, 400, "Assign it to an admin.");
      patch.assigned_to = v;
    }
  }
  if (!Object.keys(patch).length) return fail(res, 400, "Nothing to change.");
  const { error } = await supabase.from("chat_conversations").update(patch).eq("id", conv.id);
  if (error) return fail(res, 500, error.message);

  if (patch.status && patch.status !== conv.status) {
    await supportNote(conv, patch.status === "closed" ? "Conversation marked as resolved." : "Conversation reopened.");
  }
  await audit(req, "support.update", conv.id, { before: { status: conv.status, assigned_to: conv.assigned_to }, after: patch });
  return res.json({ success: true });
});

// GET /admins — who a conversation can be assigned to.
router.get("/admins", async (req, res) => {
  const dir = await staffDirectory();
  const admins = [...dir.values()].filter((p) => p.isAdmin).map((p) => ({ id: p.id, name: p.name }));
  admins.sort((a, b) => a.name.localeCompare(b.name));
  return res.json({ success: true, admins, me: req.user.id });
});

export default router;
