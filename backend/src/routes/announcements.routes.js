import express from "express";
import { supabase } from "../config/supabase.js";
import { staffDirectory } from "../services/staff/directory.js";
import { needsTwoStep } from "../utils/twoStep.js";

// Announcements (migration 0043). Two routers:
//   reader  -> /api/announcements        (anyone signed in: what's meant for them)
//   manager -> /api/admin/announcements  (admins with the "announcements" section)
// Staff (admins and active employees) see "staff" and "everyone";
// customers see "customers" and "everyone".

const FIELDS = "id, title, body, audience, pinned, created_by, created_at, updated_at, expires_at";
const AUDIENCES = ["staff", "customers", "everyone"];
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const isUuid = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const nowIso = () => new Date().toISOString();

async function staffStatus(userId) {
  const [{ data: admin }, { data: emp }] = await Promise.all([
    supabase.from("admins").select("user_id").eq("user_id", userId).maybeSingle(),
    supabase.from("employees").select("status").eq("user_id", userId).maybeSingle(),
  ]);
  return { isAdmin: Boolean(admin), staff: Boolean(admin) || emp?.status === "active" };
}

async function authorNames(rows) {
  const dir = await staffDirectory();
  return (id) => (id ? dir.get(id)?.name || "AIFAGen" : "AIFAGen");
}

function clean(body, partial = false) {
  const out = {};
  const str = (v, max) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) : undefined);
  if (!partial || body.title !== undefined) out.title = str(body.title, 140) || "";
  if (!partial || body.body !== undefined) out.body = str(body.body, 5000) || "";
  if (!partial || body.audience !== undefined) out.audience = AUDIENCES.includes(body.audience) ? body.audience : null;
  if (body.pinned !== undefined) out.pinned = body.pinned === true;
  if (body.expires_at !== undefined) {
    const t = body.expires_at ? Date.parse(body.expires_at) : NaN;
    out.expires_at = Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return out;
}

// ------------------------------------------------------------------ reader
export const reader = express.Router();

class NeedsTwoStep extends Error {}

// Staff announcements are internal: like other staff tools they need
// two-step sign-in.
async function visibleFor(req) {
  const userId = req.user.id;
  const { staff, isAdmin } = await staffStatus(userId);
  if (staff && needsTwoStep(req, { isAdmin })) throw new NeedsTwoStep();
  const audiences = staff ? ["staff", "everyone"] : ["customers", "everyone"];
  const { data, error } = await supabase
    .from("announcements")
    .select(FIELDS)
    .in("audience", audiences)
    .or(`expires_at.is.null,expires_at.gt.${nowIso()}`)
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  const ids = (data || []).map((a) => a.id);
  const { data: reads } = ids.length
    ? await supabase.from("announcement_reads").select("announcement_id").eq("user_id", userId).in("announcement_id", ids)
    : { data: [] };
  const read = new Set((reads || []).map((r) => r.announcement_id));
  const name = await authorNames(data);
  return (data || []).map((a) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    audience: a.audience,
    pinned: a.pinned,
    author: name(a.created_by),
    created_at: a.created_at,
    updated_at: a.updated_at,
    expires_at: a.expires_at,
    read: read.has(a.id),
  }));
}

// GET / — announcements for me, pinned first, with read flags.
const twoStep = (res) =>
  res.status(403).json({ success: false, code: "MFA_REQUIRED", message: "Staff announcements need two-step sign-in." });

reader.get("/", async (req, res) => {
  try {
    const list = await visibleFor(req);
    return res.json({ success: true, announcements: list, unread: list.filter((a) => !a.read).length });
  } catch (e) {
    if (e instanceof NeedsTwoStep) return twoStep(res);
    console.error("announcements load failed", e.message);
    return fail(res, 500, "Could not load announcements.");
  }
});

// GET /unread — just the count, for badges.
reader.get("/unread", async (req, res) => {
  try {
    const list = await visibleFor(req);
    return res.json({ success: true, unread: list.filter((a) => !a.read).length });
  } catch (e) {
    if (e instanceof NeedsTwoStep) return twoStep(res);
    return fail(res, 500, "Could not check announcements.");
  }
});

// POST /read { ids: [...] } — mark announcements read (only ones I can see).
reader.post("/read", async (req, res) => {
  const wanted = new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).filter(isUuid).slice(0, 100));
  if (!wanted.size) return res.json({ success: true });
  let list;
  try {
    list = await visibleFor(req);
  } catch (e) {
    if (e instanceof NeedsTwoStep) return twoStep(res);
    return fail(res, 500, "Could not update announcements.");
  }
  const mine = list.filter((a) => wanted.has(a.id) && !a.read);
  if (mine.length) {
    await supabase
      .from("announcement_reads")
      .upsert(mine.map((a) => ({ announcement_id: a.id, user_id: req.user.id })), { onConflict: "announcement_id,user_id", ignoreDuplicates: true });
  }
  return res.json({ success: true, marked: mine.length });
});

// ------------------------------------------------------------------ manager
export const manager = express.Router();

async function audit(req, action, id, detail) {
  const { error } = await supabase.from("admin_audit_log").insert({
    actor_id: req.user?.id || null,
    actor_email: req.user?.email || null,
    action,
    target_type: "announcement",
    target_id: id ? String(id) : null,
    detail: detail || {},
  });
  if (error) console.error("Audit log write failed", error.message);
}

// GET / — every announcement (incl. expired), with how many have read each.
manager.get("/", async (req, res) => {
  const { data, error } = await supabase.from("announcements").select(FIELDS).order("created_at", { ascending: false }).limit(200);
  if (error) return fail(res, 500, error.message);
  const ids = (data || []).map((a) => a.id);
  const counts = new Map();
  if (ids.length) {
    const { data: reads } = await supabase.from("announcement_reads").select("announcement_id").in("announcement_id", ids).limit(50000);
    for (const r of reads || []) counts.set(r.announcement_id, (counts.get(r.announcement_id) || 0) + 1);
  }
  const name = await authorNames(data);
  return res.json({
    success: true,
    announcements: (data || []).map((a) => ({ ...a, author: name(a.created_by), reads: counts.get(a.id) || 0 })),
  });
});

// POST / { title, body, audience, pinned?, expires_at? }
manager.post("/", async (req, res) => {
  const f = clean(req.body || {});
  if (!f.title) return fail(res, 400, "Give the announcement a title.");
  if (!f.body) return fail(res, 400, "Write the announcement.");
  if (!f.audience) return fail(res, 400, "Choose who should see it.");
  const { data, error } = await supabase
    .from("announcements")
    .insert({ ...f, created_by: req.user.id })
    .select(FIELDS)
    .single();
  if (error) return fail(res, 500, error.message);
  // The author has read their own announcement.
  await supabase.from("announcement_reads").insert({ announcement_id: data.id, user_id: req.user.id });
  await audit(req, "announcement.create", data.id, { title: data.title, audience: data.audience });
  return res.status(201).json({ success: true, announcement: data });
});

// PATCH /:id — edit, pin/unpin, change audience or expiry.
manager.patch("/:id", async (req, res) => {
  if (!isUuid(req.params.id)) return fail(res, 404, "Announcement not found.");
  const f = clean(req.body || {}, true);
  if (f.title === "") return fail(res, 400, "Give the announcement a title.");
  if (f.body === "") return fail(res, 400, "Write the announcement.");
  if (f.audience === null) return fail(res, 400, "Choose who should see it.");
  if (!Object.keys(f).length) return fail(res, 400, "Nothing to change.");
  const { data, error } = await supabase
    .from("announcements")
    .update({ ...f, updated_at: nowIso() })
    .eq("id", req.params.id)
    .select(FIELDS)
    .maybeSingle();
  if (error) return fail(res, 500, error.message);
  if (!data) return fail(res, 404, "Announcement not found.");
  await audit(req, "announcement.update", data.id, { changed: Object.keys(f) });
  return res.json({ success: true, announcement: data });
});

// DELETE /:id
manager.delete("/:id", async (req, res) => {
  if (!isUuid(req.params.id)) return fail(res, 404, "Announcement not found.");
  const { data, error } = await supabase.from("announcements").delete().eq("id", req.params.id).select("id, title").maybeSingle();
  if (error) return fail(res, 500, error.message);
  if (!data) return fail(res, 404, "Announcement not found.");
  await audit(req, "announcement.delete", data.id, { title: data.title });
  return res.json({ success: true });
});
