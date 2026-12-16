import express from "express";
import { supabase } from "../config/supabase.js";
import { staffDirectory } from "../services/staff/directory.js";
import { sealText, openText, signToken, readToken } from "../services/chat/crypto.js";

// Voice and video calls between staff (migration 0043). Mounted behind
// requireAuth + requireStaff (two-step sign-in), like Messages.
//
// The browsers talk to each other directly (WebRTC: audio/video encrypted
// end to end with DTLS-SRTP). This API only:
//   - rings the other members of a chat and tracks who joined,
//   - passes the connection messages (offer / answer / ICE candidates)
//     between them, encrypted at rest and deleted when the call ends,
//   - leaves a note in the chat ("Voice call · 3:12", "Missed video call").
// Group calls connect everyone to everyone (mesh), so they're capped.
// Screens poll: GET /incoming every few seconds, GET /:id/poll during a call.
const router = express.Router();

const RING_SECONDS = 45; // unanswered after this -> missed
const STALE_SECONDS = 25; // a joined person not polling for this long has left
export const MAX_PARTICIPANTS = 4;

const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const isUuid = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const toId = (v) => (/^\d{1,18}$/.test(String(v ?? "")) ? Number(v) : 0);
const nowIso = () => new Date().toISOString();
const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

// ICE servers for the browsers. STUN finds each side's public address; a TURN
// relay is needed only on strict networks (set TURN_URLS etc. to add one).
function iceServers() {
  const list = [{ urls: (process.env.STUN_URLS || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302").split(",").map((s) => s.trim()).filter(Boolean) }];
  if (process.env.TURN_URLS) {
    list.push({
      urls: process.env.TURN_URLS.split(",").map((s) => s.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME || "",
      credential: process.env.TURN_CREDENTIAL || "",
    });
  }
  return list;
}

const fmtDuration = (ms) => {
  const s = Math.max(1, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};

// A note in the chat (no sender), encrypted like every message.
async function chatNote(conversationId, text) {
  const { data } = await supabase
    .from("chat_messages")
    .insert({ conversation_id: conversationId, sender_id: null, body: sealText(text, conversationId) })
    .select("created_at")
    .single();
  if (data) await supabase.from("chat_conversations").update({ last_message_at: data.created_at }).eq("id", conversationId);
}

async function loadCall(id) {
  if (!isUuid(id)) return null;
  const { data } = await supabase.from("calls").select("*").eq("id", id).maybeSingle();
  return data;
}

const participantsOf = async (callId) =>
  (await supabase.from("call_participants").select("user_id, state, joined_at, left_at, last_seen").eq("call_id", callId)).data || [];

/**
 * Ends a call once (whoever gets here first writes the note), marks people
 * still ringing as missed, and deletes its connection messages.
 */
async function endCall(call, reason) {
  const { data: won } = await supabase
    .from("calls")
    .update({ status: "ended", ended_at: nowIso(), ended_reason: reason })
    .eq("id", call.id)
    .neq("status", "ended")
    .select("*")
    .maybeSingle();
  if (!won) return;
  await supabase.from("call_participants").update({ state: "missed" }).eq("call_id", call.id).eq("state", "ringing");
  await supabase.from("call_participants").update({ state: "left", left_at: nowIso() }).eq("call_id", call.id).eq("state", "joined");
  await supabase.from("call_signals").delete().eq("call_id", call.id);
  const kind = call.media === "video" ? "video call" : "voice call";
  const label = kind[0].toUpperCase() + kind.slice(1);
  await chatNote(
    call.conversation_id,
    won.answered_at ? `${label} · ${fmtDuration(Date.parse(won.ended_at) - Date.parse(won.answered_at))}` : `Missed ${kind}`,
  ).catch(() => {});
}

/**
 * Housekeeping on every read: people ringing too long -> missed, joined
 * people who stopped polling -> left, and end the call when it's over.
 * Returns the fresh { call, participants }.
 */
async function settle(call) {
  if (call.status === "ended") return { call, participants: await participantsOf(call.id) };
  await Promise.all([
    supabase.from("call_participants").update({ state: "missed" }).eq("call_id", call.id).eq("state", "ringing").lt("last_seen", ago(RING_SECONDS)),
    supabase
      .from("call_participants")
      .update({ state: "left", left_at: nowIso() })
      .eq("call_id", call.id)
      .eq("state", "joined")
      .lt("last_seen", ago(STALE_SECONDS)),
  ]);
  const people = await participantsOf(call.id);
  const joined = people.filter((p) => p.state === "joined").length;
  const ringing = people.filter((p) => p.state === "ringing").length;
  // Over when nobody is in it, or fewer than two are and nobody is still
  // ringing who could join.
  if (joined === 0 || (joined < 2 && ringing === 0)) {
    await endCall(call, call.answered_at ? "hangup" : "missed");
    return { call: (await loadCall(call.id)) || call, participants: await participantsOf(call.id) };
  }
  return { call, participants: people };
}

async function callOut(call, people, me, knownConv) {
  const [dir, conv] = await Promise.all([
    staffDirectory(),
    knownConv ||
      supabase.from("chat_conversations").select("id, kind, title").eq("id", call.conversation_id).maybeSingle().then((r) => r.data),
  ]);
  const caller = dir.get(call.started_by);
  return {
    id: call.id,
    conversation_id: call.conversation_id,
    conversation_title: conv?.kind === "group" ? conv.title : null,
    media: call.media,
    status: call.status,
    started_by: call.started_by,
    caller_name: caller?.name || "Someone",
    created_at: call.created_at,
    answered_at: call.answered_at,
    ended_at: call.ended_at,
    me: people.find((p) => p.user_id === me)?.state || null,
    participants: people.map((p) => ({ id: p.user_id, name: dir.get(p.user_id)?.name || "Former member", state: p.state })),
  };
}

const myRow = (people, me) => people.find((p) => p.user_id === me);

// GET /config — ICE servers and limits for the browser.
router.get("/config", (req, res) =>
  res.json({ success: true, iceServers: iceServers(), ringSeconds: RING_SECONDS, maxParticipants: MAX_PARTICIPANTS }),
);

// POST / { conversation_id, media } — start a call in a chat you're in (or
// join the one already going there).
router.post("/", async (req, res) => {
  const me = req.user.id;
  const convId = req.body?.conversation_id;
  const media = req.body?.media === "video" ? "video" : "audio";
  if (!isUuid(convId)) return fail(res, 400, "Choose a chat to call.");
  const { data: mem } = await supabase
    .from("chat_members")
    .select("user_id, chat_conversations!inner(kind)")
    .eq("conversation_id", convId)
    .eq("user_id", me)
    .maybeSingle();
  if (!mem || mem.chat_conversations.kind === "support") return fail(res, 404, "Chat not found.");

  // A call already going in this chat: join it instead of starting another.
  const { data: open } = await supabase
    .from("calls")
    .select("*")
    .eq("conversation_id", convId)
    .neq("status", "ended")
    .order("created_at", { ascending: false })
    .limit(1);
  if (open?.[0]) {
    const s = await settle(open[0]);
    if (s.call.status !== "ended") return res.json({ success: true, existing: true, call: await callOut(s.call, s.participants, me), leave_url: leaveUrl(req, s.call.id, me) });
  }

  const dir = await staffDirectory();
  const { data: members } = await supabase.from("chat_members").select("user_id").eq("conversation_id", convId);
  const others = (members || []).map((m) => m.user_id).filter((id) => id !== me && dir.get(id)?.active);
  if (!others.length) return fail(res, 400, "There's nobody in this chat to call.");
  if (others.length + 1 > MAX_PARTICIPANTS) {
    return fail(res, 400, `Group calls can have up to ${MAX_PARTICIPANTS} people. Use Meetings for bigger calls.`, "TOO_MANY");
  }

  const { data: call, error } = await supabase
    .from("calls")
    .insert({ conversation_id: convId, started_by: me, media })
    .select("*")
    .single();
  if (error) return fail(res, 500, error.message);
  const t = nowIso();
  await supabase.from("call_participants").insert([
    { call_id: call.id, user_id: me, state: "joined", joined_at: t, last_seen: t },
    ...others.map((id) => ({ call_id: call.id, user_id: id, state: "ringing", last_seen: t })),
  ]);
  return res.status(201).json({ success: true, call: await callOut(call, await participantsOf(call.id), me), leave_url: leaveUrl(req, call.id, me) });
});

// GET /incoming — calls ringing for me right now.
router.get("/incoming", async (req, res) => {
  const { data: rows } = await supabase
    .from("call_participants")
    .select("call_id, calls!inner(*)")
    .eq("user_id", req.user.id)
    .eq("state", "ringing")
    .neq("calls.status", "ended")
    .gte("calls.created_at", ago(RING_SECONDS + 5))
    .limit(5);
  const out = [];
  for (const r of rows || []) {
    const s = await settle(r.calls);
    if (s.call.status !== "ended" && myRow(s.participants, req.user.id)?.state === "ringing") {
      out.push(await callOut(s.call, s.participants, req.user.id));
    }
  }
  return res.json({ success: true, calls: out });
});

// The call with its chat, its people, and whether I'm still in the chat, all
// in one round trip: a call makes several of these requests while connecting.
  // Still in the chat too: someone removed from a group can't join its call,
  // and one already in it drops out within seconds (they stop being polled).
async function mineFull(req, res) {
  const id = req.params.id;
  if (!isUuid(id)) return fail(res, 404, "Call not found."), null;
  const [{ data: row }, people] = await Promise.all([
    supabase
      .from("calls")
      .select("*, conv:chat_conversations!inner(id, kind, title, chat_members!inner(user_id))")
      .eq("id", id)
      .eq("conv.chat_members.user_id", req.user.id)
      .maybeSingle(),
    participantsOf(id),
  ]);
  if (!row || !myRow(people, req.user.id)) return fail(res, 404, "Call not found."), null;
  const { conv, ...call } = row;
  return { call, conv, people };
}
const mine = async (req, res) => (await mineFull(req, res))?.call || null;

// Housekeeping (settle) is several queries; once every few seconds is plenty.
const SETTLE_EVERY_MS = 4000;
const settledAt = new Map();
function dueForSettle(callId) {
  const now = Date.now();
  if (now - (settledAt.get(callId) || 0) < SETTLE_EVERY_MS) return false;
  if (settledAt.size > 500) settledAt.clear();
  settledAt.set(callId, now);
  return true;
}

// POST /:id/join — answer (or rejoin). Returns who's already in, so the
// newcomer can send each of them an offer.
router.post("/:id/join", async (req, res) => {
  const call = await mine(req, res);
  if (!call) return undefined;
  if (call.status === "ended") return fail(res, 410, "This call has ended.", "ENDED");
  const t = nowIso();
  await Promise.all([
    supabase.from("call_participants").update({ state: "joined", joined_at: t, last_seen: t, left_at: null }).eq("call_id", call.id).eq("user_id", req.user.id),
    call.status === "ringing" ? supabase.from("calls").update({ status: "active", answered_at: t }).eq("id", call.id).eq("status", "ringing") : null,
  ]);
  const [fresh, people] = await Promise.all([loadCall(call.id), participantsOf(call.id)]);
  return res.json({
    success: true,
    call: await callOut(fresh, people, req.user.id),
    peers: people.filter((p) => p.state === "joined" && p.user_id !== req.user.id).map((p) => p.user_id),
    leave_url: leaveUrl(req, call.id, req.user.id),
  });
});

// POST /:id/decline — don't answer.
router.post("/:id/decline", async (req, res) => {
  const call = await mine(req, res);
  if (!call) return undefined;
  await supabase.from("call_participants").update({ state: "declined" }).eq("call_id", call.id).eq("user_id", req.user.id).eq("state", "ringing");
  await settle(call);
  return res.json({ success: true });
});

async function leave(call, userId) {
  const t = nowIso();
  await supabase.from("call_participants").update({ state: "left", left_at: t }).eq("call_id", call.id).eq("user_id", userId).in("state", ["joined", "ringing"]);
  // The caller hanging up before anyone answered cancels it for everyone.
  if (call.status === "ringing" && call.started_by === userId) await endCall(call, "cancelled");
  else await settle(call);
  // Tell the others at once rather than waiting for them to notice.
  const people = await participantsOf(call.id);
  const bye = people.filter((p) => p.user_id !== userId && p.state === "joined");
  if (bye.length) {
    await supabase.from("call_signals").insert(
      bye.map((p) => ({ call_id: call.id, from_user: userId, to_user: p.user_id, kind: "bye", payload: sealText("{}", call.id) })),
    );
  }
}

// POST /:id/leave — hang up. The call ends when fewer than two are left.
router.post("/:id/leave", async (req, res) => {
  const call = await mine(req, res);
  if (!call) return undefined;
  await leave(call, req.user.id);
  return res.json({ success: true });
});

// A link that hangs up without the sign-in header, for a page that's closing
// or reloading (navigator.sendBeacon can't add headers). Valid 12 hours.
function leaveUrl(req, callId, userId) {
  const base =
    process.env.API_PUBLIC_URL?.replace(/\/+$/, "") ||
    `${String(req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim()}://${req.get("host")}`;
  return `${base}/api/call-leave?t=${encodeURIComponent(signToken("call-leave", `${callId}:${userId}`, 12 * 3600))}`;
}

/** POST /api/call-leave?t=… (mounted without sign-in in app.js). */
export async function beaconLeave(req, res) {
  const v = readToken("call-leave", req.query.t);
  const [callId, userId] = (v || "").split(/:(?=[0-9a-f-]{36}$)/);
  const call = v ? await loadCall(callId) : null;
  if (call && call.status !== "ended") await leave(call, userId).catch(() => {});
  return res.status(204).end();
}

// POST /:id/signals { signals: [{ to, kind, payload }] } — connection messages.
router.post("/:id/signals", async (req, res) => {
  const found = await mineFull(req, res);
  if (!found) return undefined;
  const { call, people } = found;
  if (call.status === "ended") return fail(res, 410, "This call has ended.", "ENDED");
  if (myRow(people, req.user.id)?.state !== "joined") return fail(res, 409, "Join the call first.");
  const allowed = new Set(people.filter((p) => p.user_id !== req.user.id).map((p) => p.user_id));
  const list = (Array.isArray(req.body?.signals) ? req.body.signals : []).slice(0, 60);
  const rows = [];
  for (const s of list) {
    if (!allowed.has(s?.to) || !["offer", "answer", "ice"].includes(s?.kind)) continue;
    const json = JSON.stringify(s.payload ?? null);
    if (json.length > 40000) continue;
    rows.push({ call_id: call.id, from_user: req.user.id, to_user: s.to, kind: s.kind, payload: sealText(json, call.id) });
  }
  if (!rows.length) return fail(res, 400, "Nothing to send.");
  const { error } = await supabase.from("call_signals").insert(rows);
  if (error) return fail(res, 500, error.message);
  return res.json({ success: true, sent: rows.length });
});

// GET /:id/poll?after=<signal id> — my connection messages, the call's state
// and who's in it. Also keeps me marked as present.
router.get("/:id/poll", async (req, res) => {
  const me = req.user.id;
  const found = await mineFull(req, res);
  if (!found) return undefined;
  const { call, conv, people } = found;
  // The messages are read alongside the housekeeping, not after it: every
  // round trip saved here makes a call connect sooner.
  const [s, { data: sig }] = await Promise.all([
    (async () => {
      if (call.status !== "ended") {
        await supabase.from("call_participants").update({ last_seen: nowIso() }).eq("call_id", call.id).eq("user_id", me).eq("state", "joined");
        if (dueForSettle(call.id)) return settle(call);
      }
      return { call, participants: people };
    })(),
    supabase
      .from("call_signals")
      .select("id, from_user, kind, payload")
      .eq("call_id", call.id)
      .eq("to_user", me)
      .gt("id", toId(req.query.after))
      .order("id")
      .limit(200),
  ]);
  const signals = (sig || []).map((x) => {
    let payload = null;
    try {
      payload = JSON.parse(openText(x.payload, call.id));
    } catch {
      payload = null;
    }
    return { id: x.id, from: x.from_user, kind: x.kind, payload };
  });
  return res.json({ success: true, call: await callOut(s.call, s.participants, me, conv), signals });
});

export default router;
