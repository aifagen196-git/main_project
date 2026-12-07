import { supabase } from "../../config/supabase.js";
import { staffDirectory } from "../staff/directory.js";
import { sealText, openText } from "./crypto.js";
import { attachmentOut } from "./files.js";

// Customer support chat (migration 0039): one conversation per customer with
// the admin team, stored in the chat tables with kind = 'support'. Used by
// routes/support.routes.js (customers) and routes/adminSupport.routes.js
// (the admin inbox). Text and files are encrypted at rest like staff chat
// (crypto.js): sealed when written here, opened in messagesFor*().

export const MAX_BODY = 4000;
export const PAGE = 50;
export const MESSAGE_FIELDS = "id, conversation_id, sender_id, body, attachment, created_at, edited_at, deleted_at";
export const CONVERSATION_FIELDS =
  "id, customer_id, status, assigned_to, customer_read_id, staff_read_id, created_at, last_message_at";

// Customers may attach pictures and documents only.
export const CUSTOMER_FILE_TYPES = /\.(png|jpe?g|gif|webp|heic|pdf|txt|csv|docx?|xlsx?|rtf|odt)$/i;

export const cleanBody = (v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, MAX_BODY) : "");
export const toId = (v) => (/^\d{1,18}$/.test(String(v ?? "")) ? Number(v) : 0);
export const isUuid = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "Support";

export async function supportConversation(customerId) {
  const { data, error } = await supabase
    .from("chat_conversations")
    .select(CONVERSATION_FIELDS)
    .eq("kind", "support")
    .eq("customer_id", customerId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function supportConversationById(id) {
  if (!isUuid(id)) return null;
  const { data } = await supabase
    .from("chat_conversations")
    .select(CONVERSATION_FIELDS)
    .eq("kind", "support")
    .eq("id", id)
    .maybeSingle();
  return data;
}

/** The customer's conversation, created on their first message. */
export async function ensureSupportConversation(customerId) {
  const existing = await supportConversation(customerId);
  if (existing) return existing;
  const { data, error } = await supabase
    .from("chat_conversations")
    .insert({ kind: "support", customer_id: customerId, created_by: customerId, status: "open" })
    .select(CONVERSATION_FIELDS)
    .single();
  if (!error) return data;
  // Two first messages at once: the other request created it.
  if (/duplicate key/i.test(error.message)) return supportConversation(customerId);
  throw new Error(error.message);
}

/**
 * Adds a message. A customer writing reopens a closed conversation; anyone
 * writing has read everything up to their own message.
 */
export async function postSupportMessage(conv, senderId, fields, { fromCustomer }) {
  const { data, error } = await supabase
    .from("chat_messages")
    .insert({ conversation_id: conv.id, sender_id: senderId, ...fields, body: sealText(fields.body ?? null, conv.id) })
    .select(MESSAGE_FIELDS)
    .single();
  if (error) throw new Error(error.message);
  const patch = { last_message_at: data.created_at };
  if (fromCustomer) {
    patch.customer_read_id = data.id;
    patch.status = "open";
  } else if (senderId) {
    patch.staff_read_id = Math.max(Number(conv.staff_read_id) || 0, data.id);
    patch.status = "open";
  }
  await supabase.from("chat_conversations").update(patch).eq("id", conv.id);
  return data;
}

/** A note in the thread ("Conversation closed"): no sender. */
export async function supportNote(conv, text) {
  const { data } = await supabase
    .from("chat_messages")
    .insert({ conversation_id: conv.id, sender_id: null, body: sealText(text.slice(0, MAX_BODY), conv.id) })
    .select(MESSAGE_FIELDS)
    .single();
  return data;
}

/** Up to PAGE messages, oldest first; `before` pages back. */
export async function supportMessages(conversationId, before) {
  let q = supabase
    .from("chat_messages")
    .select(MESSAGE_FIELDS)
    .eq("conversation_id", conversationId)
    .order("id", { ascending: false })
    .limit(PAGE);
  if (before) q = q.lt("id", before);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data || []).reverse();
}

/** What the customer sees: support staff appear by first name only. */
export async function messagesForCustomer(rows, customerId) {
  const dir = rows.some((m) => m.sender_id && m.sender_id !== customerId) ? await staffDirectory() : null;
  return rows.map((m) => ({
    id: m.id,
    from: m.sender_id === customerId ? "you" : m.sender_id ? "support" : "system",
    agent: m.sender_id && m.sender_id !== customerId ? firstName(dir?.get(m.sender_id)?.name) : null,
    body: m.deleted_at ? null : openText(m.body, m.conversation_id),
    attachment: attachmentOut(m),
    created_at: m.created_at,
    deleted: Boolean(m.deleted_at),
  }));
}

/** What the support team sees. */
export async function messagesForStaff(rows, customersById = new Map()) {
  const dir = await staffDirectory();
  return rows.map((m) => {
    const customer = customersById.get(m.sender_id);
    const staff = dir.get(m.sender_id);
    return {
      id: m.id,
      conversation_id: m.conversation_id,
      sender_id: m.sender_id,
      from: !m.sender_id ? "system" : customer ? "customer" : "staff",
      sender_name: customer ? customer.full_name || customer.email : staff?.name || (m.sender_id ? "Former staff" : null),
      body: m.deleted_at ? null : openText(m.body, m.conversation_id),
      attachment: attachmentOut(m),
      created_at: m.created_at,
      deleted: Boolean(m.deleted_at),
    };
  });
}

/** Customers may send at most this many messages in 10 minutes. */
export const CUSTOMER_BURST = 20;
export async function customerSentRecently(conversationId, customerId) {
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count } = await supabase
    .from("chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conversationId)
    .eq("sender_id", customerId)
    .gte("created_at", since);
  return count || 0;
}
