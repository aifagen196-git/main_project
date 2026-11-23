import express from "express";
import multer from "multer";
import crypto from "node:crypto";

import { supabase } from "../config/supabase.js";
import { staffDirectory, personOut } from "../services/staff/directory.js";

// Staff messaging (migration 0038): direct chats and groups between employees
// and admins, with file attachments. Mounted behind requireAuth +
// requireStaff, so req.user is staff with two-step sign-in.
//
// New messages reach open screens by polling GET /sync?after=<last id>
// every few seconds (no websockets: works behind any proxy and moves to a
// self-hosted server unchanged).
const router = express.Router();

const BUCKET = "chat-files";
const PAGE = 50;
const MAX_BODY = 4000;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

const isUuid = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const toId = (v) => (/^\d{1,18}$/.test(String(v ?? "")) ? Number(v) : 0);
const cleanBody = (v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, MAX_BODY) : "");
const cleanTitle = (v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 80) : "");
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });

const MESSAGE_FIELDS = "id, conversation_id, sender_id, body, attachment, created_at, edited_at, deleted_at";

// The attachment as the client sees it: no storage path.
function messageOut(m) {
  const a = m.attachment;
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    sender_id: m.sender_id,
    body: m.deleted_at ? null : m.body,
    attachment: a && !m.deleted_at ? { name: a.name, size: a.size, type: a.type } : null,
    created_at: m.created_at,
    edited_at: m.edited_at,
    deleted: Boolean(m.deleted_at),
  };
}

async function membership(conversationId, userId) {
  if (!isUuid(conversationId)) return null;
  const { data } = await supabase
    .from("chat_members")
    .select("role, last_read_id, chat_conversations!inner(id, kind, title, created_by)")
    .eq("conversation_id", conversationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!data) return null;
  return { role: data.role, lastReadId: data.last_read_id, conversation: data.chat_conversations };
}

async function memberIds(conversationId) {
  const { data } = await supabase.from("chat_members").select("user_id, role").eq("conversation_id", conversationId);
  return data || [];
}

async function postMessage(conversationId, senderId, fields) {
  const { data, error } = await supabase
    .from("chat_messages")
    .insert({ conversation_id: conversationId, sender_id: senderId, ...fields })
    .select(MESSAGE_FIELDS)
    .single();
  if (error) throw new Error(error.message);
  await supabase.from("chat_conversations").update({ last_message_at: data.created_at }).eq("id", conversationId);
  // The sender has read their own message.
  if (senderId) {
    await supabase
      .from("chat_members")
      .update({ last_read_id: data.id })
      .eq("conversation_id", conversationId)
      .eq("user_id", senderId);
  }
  return data;
}

// A note in the thread about a change ("Asha added Ravi"): no sender.
const systemNote = (conversationId, text) => postMessage(conversationId, null, { body: text.slice(0, MAX_BODY) });

// ---------------------------------------------------------------------------
// People and conversations
// ---------------------------------------------------------------------------

// GET /me — who you are, as the chat sees you.
router.get("/me", async (req, res) => {
  const dir = await staffDirectory();
  return res.json({ success: true, me: personOut(dir.get(req.user.id)) || { id: req.user.id, name: req.user.email }, ...req.staff });
});

// GET /people — active staff to start a chat with (not you).
router.get("/people", async (req, res) => {
  const dir = await staffDirectory();
  const people = [...dir.values()]
    .filter((p) => p.active && p.id !== req.user.id)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(personOut);
  return res.json({ success: true, people });
});

// GET /conversations — your chats, newest activity first, each with its last
// message, unread count and members. latest_id seeds /sync.
router.get("/conversations", async (req, res) => {
  const me = req.user.id;
  const { data: mine, error } = await supabase
    .from("chat_members")
    .select("role, last_read_id, chat_conversations!inner(id, kind, title, created_by, last_message_at)")
    .eq("user_id", me);
  if (error) return fail(res, 500, error.message);
  const convs = (mine || []).filter((m) => m.chat_conversations.kind !== "support");
  if (!convs.length) return res.json({ success: true, conversations: [], latest_id: await latestId(me) });

  const ids = convs.map((m) => m.chat_conversations.id);
  const minRead = Math.min(...convs.map((m) => Number(m.last_read_id) || 0));
  const [{ data: members }, { data: recent }, { data: unreadRows }, dir] = await Promise.all([
    supabase.from("chat_members").select("conversation_id, user_id, role").in("conversation_id", ids),
    supabase.from("chat_messages").select(MESSAGE_FIELDS).in("conversation_id", ids).order("id", { ascending: false }).limit(400),
    supabase
      .from("chat_messages")
      .select("conversation_id, id")
      .in("conversation_id", ids)
      .gt("id", minRead)
      .or(`sender_id.is.null,sender_id.neq.${me}`)
      .is("deleted_at", null)
      .limit(2000),
    staffDirectory(),
  ]);

  const last = new Map();
  for (const m of recent || []) if (!last.has(m.conversation_id)) last.set(m.conversation_id, m);
  // Chats quiet for longer than the window above: fetch their last message.
  await Promise.all(
    ids
      .filter((id) => !last.has(id))
      .map(async (id) => {
        const { data } = await supabase.from("chat_messages").select(MESSAGE_FIELDS).eq("conversation_id", id).order("id", { ascending: false }).limit(1);
        if (data?.[0]) last.set(id, data[0]);
      }),
  );

  const readOf = new Map(convs.map((m) => [m.chat_conversations.id, Number(m.last_read_id) || 0]));
  const unread = new Map();
  for (const r of unreadRows || []) {
    if (r.id > readOf.get(r.conversation_id)) unread.set(r.conversation_id, (unread.get(r.conversation_id) || 0) + 1);
  }
  const byConv = new Map();
  for (const m of members || []) {
    if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, []);
    byConv.get(m.conversation_id).push(m);
  }

  const conversations = convs
    .map((m) => {
      const c = m.chat_conversations;
      const list = byConv.get(c.id) || [];
      const others = list.filter((x) => x.user_id !== me);
      const other = c.kind === "direct" ? dir.get(others[0]?.user_id) : null;
      return {
        id: c.id,
        kind: c.kind,
        title: c.kind === "direct" ? other?.name || "Former member" : c.title,
        other: c.kind === "direct" ? personOut(other) : null,
        members: list.map((x) => ({ ...personOut(dir.get(x.user_id)), role: x.role })).filter((p) => p.id),
        my_role: m.role,
        last_message: last.has(c.id) ? messageOut(last.get(c.id)) : null,
        last_message_at: c.last_message_at,
        unread: unread.get(c.id) || 0,
      };
    })
    .sort((a, b) => (a.last_message_at < b.last_message_at ? 1 : -1));

  const latest = Math.max(0, ...[...last.values()].map((m) => m.id));
  return res.json({ success: true, conversations, latest_id: latest });
});

async function latestId(userId) {
  const { data: mine } = await supabase.from("chat_members").select("conversation_id").eq("user_id", userId);
  const ids = (mine || []).map((m) => m.conversation_id);
  if (!ids.length) {
    // Nothing yet: start syncing from the newest message anywhere, so a chat
    // someone opens with you later still arrives.
    const { data } = await supabase.from("chat_messages").select("id").order("id", { ascending: false }).limit(1);
    return data?.[0]?.id || 0;
  }
  const { data } = await supabase.from("chat_messages").select("id").in("conversation_id", ids).order("id", { ascending: false }).limit(1);
  return data?.[0]?.id || 0;
}

// POST /direct { user_id } — open (or create) your one-to-one chat with someone.
router.post("/direct", async (req, res) => {
  const me = req.user.id;
  const other = req.body?.user_id;
  if (!isUuid(other) || other === me) return fail(res, 400, "Choose someone to message.");
  const dir = await staffDirectory();
  if (!dir.get(other)?.active) return fail(res, 404, "That person isn't on the team.");

  const key = [me, other].sort().join(":");
  let { data: conv } = await supabase.from("chat_conversations").select("id").eq("direct_key", key).maybeSingle();
  if (!conv) {
    const created = await supabase
      .from("chat_conversations")
      .insert({ kind: "direct", direct_key: key, created_by: me })
      .select("id")
      .single();
    if (created.error) {
      // Both people opened the chat at the same moment: use theirs.
      ({ data: conv } = await supabase.from("chat_conversations").select("id").eq("direct_key", key).maybeSingle());
      if (!conv) return fail(res, 500, created.error.message);
    } else {
      conv = created.data;
      const { error } = await supabase.from("chat_members").insert([
        { conversation_id: conv.id, user_id: me, role: "member" },
        { conversation_id: conv.id, user_id: other, role: "member" },
      ]);
      if (error) return fail(res, 500, error.message);
    }
  }
  return res.json({ success: true, conversation_id: conv.id });
});

// POST /groups { title, member_ids } — you become the group's owner.
router.post("/groups", async (req, res) => {
  const me = req.user.id;
  const title = cleanTitle(req.body?.title);
  if (!title) return fail(res, 400, "Give the group a name.");
  const dir = await staffDirectory();
  const ids = [...new Set((Array.isArray(req.body?.member_ids) ? req.body.member_ids : []).filter(isUuid))]
    .filter((id) => id !== me && dir.get(id)?.active)
    .slice(0, 200);
  if (!ids.length) return fail(res, 400, "Add at least one person to the group.");

  const { data: conv, error } = await supabase
    .from("chat_conversations")
    .insert({ kind: "group", title, created_by: me })
    .select("id")
    .single();
  if (error) return fail(res, 500, error.message);
  const rows = [{ conversation_id: conv.id, user_id: me, role: "owner" }, ...ids.map((id) => ({ conversation_id: conv.id, user_id: id, role: "member" }))];
  const { error: mErr } = await supabase.from("chat_members").insert(rows);
  if (mErr) return fail(res, 500, mErr.message);
  await systemNote(conv.id, `${dir.get(me)?.name || "Someone"} created the group "${title}".`);
  return res.status(201).json({ success: true, conversation_id: conv.id });
});

// Group owners and admins manage a group.
const canManage = (m, req) => m.conversation.kind === "group" && (m.role === "owner" || req.staff.isAdmin);

// PATCH /conversations/:id { title } — rename a group.
router.patch("/conversations/:id", async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  if (!canManage(m, req)) return fail(res, 403, "Only the group's owner or an admin can rename it.");
  const title = cleanTitle(req.body?.title);
  if (!title) return fail(res, 400, "Give the group a name.");
  const { error } = await supabase.from("chat_conversations").update({ title }).eq("id", req.params.id);
  if (error) return fail(res, 500, error.message);
  const dir = await staffDirectory();
  await systemNote(req.params.id, `${dir.get(req.user.id)?.name || "Someone"} renamed the group to "${title}".`);
  return res.json({ success: true });
});

// POST /conversations/:id/members { user_ids } — add people to a group.
router.post("/conversations/:id/members", async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  if (!canManage(m, req)) return fail(res, 403, "Only the group's owner or an admin can add people.");
  const dir = await staffDirectory();
  const current = new Set((await memberIds(req.params.id)).map((x) => x.user_id));
  const ids = [...new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).filter(isUuid))]
    .filter((id) => !current.has(id) && dir.get(id)?.active)
    .slice(0, 200);
  if (!ids.length) return fail(res, 400, "Choose people who aren't in the group yet.");
  const { error } = await supabase.from("chat_members").insert(ids.map((id) => ({ conversation_id: req.params.id, user_id: id })));
  if (error) return fail(res, 500, error.message);
  const names = ids.map((id) => dir.get(id)?.name).join(", ");
  await systemNote(req.params.id, `${dir.get(req.user.id)?.name || "Someone"} added ${names}.`);
  return res.json({ success: true, added: ids.length });
});

// DELETE /conversations/:id/members/:userId — remove someone (owner/admin),
// or leave (your own id). The last person out deletes the group.
router.delete("/conversations/:id/members/:userId", async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  if (m.conversation.kind !== "group") return fail(res, 400, "You can only leave group chats.");
  const target = req.params.userId;
  const leaving = target === req.user.id;
  if (!leaving && !canManage(m, req)) return fail(res, 403, "Only the group's owner or an admin can remove people.");

  const members = await memberIds(req.params.id);
  if (!members.some((x) => x.user_id === target)) return fail(res, 404, "That person isn't in the group.");
  const { error } = await supabase.from("chat_members").delete().eq("conversation_id", req.params.id).eq("user_id", target);
  if (error) return fail(res, 500, error.message);

  const rest = members.filter((x) => x.user_id !== target);
  if (!rest.length) {
    await deleteConversationFiles(req.params.id);
    await supabase.from("chat_conversations").delete().eq("id", req.params.id);
    return res.json({ success: true, deleted: true });
  }
  // A group always keeps an owner.
  if (!rest.some((x) => x.role === "owner")) {
    await supabase.from("chat_members").update({ role: "owner" }).eq("conversation_id", req.params.id).eq("user_id", rest[0].user_id);
  }
  const dir = await staffDirectory();
  const who = dir.get(target)?.name || "Someone";
  await systemNote(req.params.id, leaving ? `${who} left the group.` : `${dir.get(req.user.id)?.name || "Someone"} removed ${who}.`);
  return res.json({ success: true });
});

async function deleteConversationFiles(conversationId) {
  const { data } = await supabase.from("chat_messages").select("attachment").eq("conversation_id", conversationId).not("attachment", "is", null);
  const paths = (data || []).map((r) => r.attachment?.path).filter(Boolean);
  for (let i = 0; i < paths.length; i += 100) {
    await supabase.storage.from(BUCKET).remove(paths.slice(i, i + 100)).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

// GET /conversations/:id/messages?before=<id> — a page of messages, oldest first.
router.get("/conversations/:id/messages", async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  let q = supabase.from("chat_messages").select(MESSAGE_FIELDS).eq("conversation_id", req.params.id).order("id", { ascending: false }).limit(PAGE);
  const before = toId(req.query.before);
  if (before) q = q.lt("id", before);
  const { data, error } = await q;
  if (error) return fail(res, 500, error.message);
  const rows = (data || []).reverse();
  return res.json({ success: true, messages: rows.map(messageOut), more: (data || []).length === PAGE, last_read_id: m.lastReadId });
});

// POST /conversations/:id/messages { body }
router.post("/conversations/:id/messages", async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  const body = cleanBody(req.body?.body);
  if (!body) return fail(res, 400, "Type a message.");
  try {
    const msg = await postMessage(req.params.id, req.user.id, { body });
    return res.status(201).json({ success: true, message: messageOut(msg) });
  } catch (e) {
    return fail(res, 500, e.message);
  }
});

// Files people can't open safely or that are just executables.
const BLOCKED_EXT = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|js|jar|apk|dll|sh|html?|svg|xhtml)$/i;
const safeName = (n) =>
  String(n || "file")
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-120) || "file";

// POST /conversations/:id/files (multipart: file, body?) — a message with a file.
router.post("/conversations/:id/files", (req, res, next) => {
  upload.single("file")(req, res, (err) => {
    if (err) return fail(res, 400, err.code === "LIMIT_FILE_SIZE" ? "Files can be up to 10 MB." : "Could not read the file.");
    return next();
  });
}, async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  const file = req.file;
  if (!file?.size) return fail(res, 400, "Choose a file to send.");
  const name = safeName(file.originalname);
  if (BLOCKED_EXT.test(name)) return fail(res, 400, "That type of file can't be sent. Zip it first if you need to share it.");

  const path = `${req.params.id}/${crypto.randomUUID()}`;
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.mimetype || "") ? file.mimetype : "application/octet-stream";
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, file.buffer, { contentType: type, upsert: false });
  if (upErr) return fail(res, 500, "Could not store the file. Please try again.");
  try {
    const msg = await postMessage(req.params.id, req.user.id, {
      body: cleanBody(req.body?.body) || null,
      attachment: { path, name, size: file.size, type },
    });
    return res.status(201).json({ success: true, message: messageOut(msg) });
  } catch (e) {
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    return fail(res, 500, e.message);
  }
});

async function ownMessage(req) {
  const id = toId(req.params.messageId);
  if (!id) return null;
  const { data } = await supabase.from("chat_messages").select(MESSAGE_FIELDS).eq("id", id).maybeSingle();
  return data;
}

// GET /messages/:messageId/file — a 2-minute download link for a member.
router.get("/messages/:messageId/file", async (req, res) => {
  const msg = await ownMessage(req);
  if (!msg?.attachment?.path || msg.deleted_at) return fail(res, 404, "File not found.");
  if (!(await membership(msg.conversation_id, req.user.id))) return fail(res, 404, "File not found.");
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(msg.attachment.path, 120, { download: msg.attachment.name });
  if (error || !data?.signedUrl) return fail(res, 500, "Could not open the file.");
  return res.json({ success: true, url: data.signedUrl, name: msg.attachment.name });
});

// PATCH /messages/:messageId { body } — fix your own message (within 1 hour).
router.patch("/messages/:messageId", async (req, res) => {
  const msg = await ownMessage(req);
  if (!msg || msg.sender_id !== req.user.id || msg.deleted_at) return fail(res, 404, "Message not found.");
  if (Date.now() - Date.parse(msg.created_at) > 60 * 60 * 1000) return fail(res, 400, "Messages can be edited for 1 hour.");
  const body = cleanBody(req.body?.body);
  if (!body && !msg.attachment) return fail(res, 400, "Type a message.");
  const { data, error } = await supabase
    .from("chat_messages")
    .update({ body: body || null, edited_at: new Date().toISOString() })
    .eq("id", msg.id)
    .select(MESSAGE_FIELDS)
    .single();
  if (error) return fail(res, 500, error.message);
  return res.json({ success: true, message: messageOut(data) });
});

// DELETE /messages/:messageId — delete your own message (admins: any).
router.delete("/messages/:messageId", async (req, res) => {
  const msg = await ownMessage(req);
  if (!msg || msg.deleted_at) return fail(res, 404, "Message not found.");
  const mine = msg.sender_id === req.user.id;
  if (!mine && !(req.staff.isAdmin && (await membership(msg.conversation_id, req.user.id)))) {
    return fail(res, 403, "You can only delete your own messages.");
  }
  if (msg.attachment?.path) await supabase.storage.from(BUCKET).remove([msg.attachment.path]).catch(() => {});
  const { error } = await supabase
    .from("chat_messages")
    .update({ body: null, attachment: null, deleted_at: new Date().toISOString() })
    .eq("id", msg.id);
  if (error) return fail(res, 500, error.message);
  return res.json({ success: true });
});

// POST /conversations/:id/read { last_id } — mark messages up to last_id read.
router.post("/conversations/:id/read", async (req, res) => {
  const m = await membership(req.params.id, req.user.id);
  if (!m) return fail(res, 404, "Chat not found.");
  const lastId = toId(req.body?.last_id);
  if (lastId > (Number(m.lastReadId) || 0)) {
    await supabase.from("chat_members").update({ last_read_id: lastId }).eq("conversation_id", req.params.id).eq("user_id", req.user.id);
  }
  return res.json({ success: true });
});

// GET /sync?after=<id> — messages newer than `after` in any of your chats
// (new, edited or deleted ones show up via their id only when new; the open
// chat re-reads its page for edits). Poll every few seconds.
router.get("/sync", async (req, res) => {
  const after = toId(req.query.after);
  const { data: mine } = await supabase.from("chat_members").select("conversation_id").eq("user_id", req.user.id);
  const ids = (mine || []).map((x) => x.conversation_id);
  if (!ids.length) return res.json({ success: true, messages: [], latest_id: after });
  const { data, error } = await supabase
    .from("chat_messages")
    .select(MESSAGE_FIELDS)
    .in("conversation_id", ids)
    .gt("id", after)
    .order("id", { ascending: true })
    .limit(200);
  if (error) return fail(res, 500, error.message);
  const rows = data || [];
  return res.json({ success: true, messages: rows.map(messageOut), latest_id: rows.length ? rows[rows.length - 1].id : after });
});

export default router;
