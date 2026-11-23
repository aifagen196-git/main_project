import express from "express";
import { supabase } from "../config/supabase.js";
import { staffDirectory } from "../services/staff/directory.js";
import {
  googleMeetConfigured,
  createGoogleMeeting,
  updateGoogleMeeting,
  cancelGoogleMeeting,
} from "../services/meetings/google.js";

// Staff meetings (migration 0040). Mounted behind requireAuth + requireStaff,
// so the caller is an admin or active employee with two-step sign-in; used by
// the admin console and the employee portal.
//
// Anyone on staff can schedule a meeting with other staff. The organizer and
// admins can change or cancel it. With Google set up (services/meetings/
// google.js) a Meet link is created and Google emails the invitations;
// otherwise the organizer pastes a link.
const router = express.Router();

const FIELDS = "id, title, description, starts_at, ends_at, join_url, provider, google_event_id, organizer_id, status, created_at, updated_at";
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const isUuid = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const DAY = 864e5;

function cleanUrl(v) {
  const s = text(v, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Validates the editable fields; returns { values } or { error }. */
async function readInput(body, { partial, currentStart }) {
  const v = {};
  if (!partial || body.title !== undefined) {
    v.title = text(body.title, 120);
    if (!v.title) return { error: "Give the meeting a title." };
  }
  if (!partial || body.description !== undefined) v.description = text(body.description, 2000) || null;

  if (!partial || body.starts_at !== undefined || body.duration_min !== undefined) {
    const start = Date.parse(body.starts_at);
    const minutes = Number(body.duration_min);
    if (!Number.isFinite(start)) return { error: "Pick a start date and time." };
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480) return { error: "Meetings can last 5 minutes to 8 hours." };
    // Editing a meeting that already started keeps its time without complaint.
    const unchanged = currentStart && start === Date.parse(currentStart);
    if (!unchanged && start < Date.now() - 60 * 60 * 1000) return { error: "That time has already passed." };
    if (start > Date.now() + 366 * DAY) return { error: "Schedule meetings up to a year ahead." };
    v.starts_at = new Date(start).toISOString();
    v.ends_at = new Date(start + minutes * 60000).toISOString();
  }

  if (!partial || body.join_url !== undefined) {
    const url = cleanUrl(body.join_url);
    if (url === undefined) return { error: "The meeting link must be a full https:// address." };
    v.join_url = url;
  }

  if (!partial || body.attendee_ids !== undefined) {
    const ids = Array.isArray(body.attendee_ids) ? [...new Set(body.attendee_ids.filter(isUuid))] : [];
    if (ids.length > 50) return { error: "Invite up to 50 people." };
    const dir = await staffDirectory();
    const bad = ids.filter((id) => !dir.get(id)?.active);
    if (bad.length) return { error: "Only active staff can be invited." };
    v.attendee_ids = ids;
  }
  return { values: v };
}

async function attendeesOf(ids) {
  if (!ids.length) return new Map();
  const { data } = await supabase.from("meeting_attendees").select("meeting_id, user_id, response").in("meeting_id", ids);
  const map = new Map();
  for (const a of data || []) {
    if (!map.has(a.meeting_id)) map.set(a.meeting_id, []);
    map.get(a.meeting_id).push(a);
  }
  return map;
}

function meetingOut(m, attendees, dir, req) {
  const me = req.user.id;
  const mine = attendees.find((a) => a.user_id === me);
  const involved = m.organizer_id === me || Boolean(mine);
  const name = (id) => dir.get(id)?.name || "Former staff";
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    starts_at: m.starts_at,
    ends_at: m.ends_at,
    // The link only goes to the people in the meeting (and admins).
    join_url: involved || req.staff.isAdmin ? m.join_url : null,
    provider: m.provider,
    status: m.status,
    organizer: m.organizer_id ? { id: m.organizer_id, name: name(m.organizer_id) } : null,
    attendees: attendees
      .map((a) => ({ id: a.user_id, name: name(a.user_id), response: a.response }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    my_response: mine?.response || null,
    is_organizer: m.organizer_id === me,
    can_edit: m.status === "scheduled" && (m.organizer_id === me || req.staff.isAdmin),
  };
}

async function emailsFor(ids) {
  const dir = await staffDirectory();
  return ids.map((id) => dir.get(id)?.email).filter(Boolean);
}

// GET /config — whether Google Meet links can be created.
router.get("/config", (req, res) => res.json({ success: true, google_meet: googleMeetConfigured() }));

// GET /?from=<iso>&to=<iso>&scope=mine|all — meetings in a range (default:
// yesterday to 60 days ahead). scope=all (admins only) includes everyone's.
router.get("/", async (req, res) => {
  const from = Date.parse(req.query.from) || Date.now() - DAY;
  const to = Date.parse(req.query.to) || Date.now() + 60 * DAY;
  if (to - from > 400 * DAY) return fail(res, 400, "Pick a shorter range.");
  const all = req.query.scope === "all" && req.staff.isAdmin;

  let ids = null;
  if (!all) {
    const [{ data: att }, { data: org }] = await Promise.all([
      supabase.from("meeting_attendees").select("meeting_id").eq("user_id", req.user.id),
      supabase.from("meetings").select("id").eq("organizer_id", req.user.id),
    ]);
    ids = [...new Set([...(att || []).map((a) => a.meeting_id), ...(org || []).map((m) => m.id)])];
    if (!ids.length) return res.json({ success: true, meetings: [], google_meet: googleMeetConfigured() });
  }
  let q = supabase
    .from("meetings")
    .select(FIELDS)
    .gte("ends_at", new Date(from).toISOString())
    .lte("starts_at", new Date(to).toISOString())
    .order("starts_at")
    .limit(500);
  if (ids) q = q.in("id", ids.slice(0, 1000));
  const { data, error } = await q;
  if (error) return fail(res, 500, error.message);

  const [att, dir] = await Promise.all([attendeesOf((data || []).map((m) => m.id)), staffDirectory()]);
  return res.json({
    success: true,
    meetings: (data || []).map((m) => meetingOut(m, att.get(m.id) || [], dir, req)),
    google_meet: googleMeetConfigured(),
  });
});

async function loadMeeting(req, res) {
  if (!isUuid(req.params.id)) {
    fail(res, 404, "Meeting not found.");
    return null;
  }
  const { data } = await supabase.from("meetings").select(FIELDS).eq("id", req.params.id).maybeSingle();
  if (!data) {
    fail(res, 404, "Meeting not found.");
    return null;
  }
  const att = (await attendeesOf([data.id])).get(data.id) || [];
  const involved = data.organizer_id === req.user.id || att.some((a) => a.user_id === req.user.id);
  if (!involved && !req.staff.isAdmin) {
    fail(res, 404, "Meeting not found.");
    return null;
  }
  return { meeting: data, attendees: att };
}

// POST / { title, description?, starts_at, duration_min, attendee_ids, join_url?, google_meet? }
router.post("/", async (req, res) => {
  const { values, error } = await readInput(req.body || {}, { partial: false });
  if (error) return fail(res, 400, error);
  const attendeeIds = values.attendee_ids.filter((id) => id !== req.user.id);
  if (!attendeeIds.length) return fail(res, 400, "Invite at least one person.");

  const wantsGoogle = Boolean(req.body?.google_meet) && googleMeetConfigured();
  if (!wantsGoogle && !values.join_url) {
    return fail(res, 400, googleMeetConfigured() ? "Add a meeting link, or tick “Create a Google Meet link”." : "Add a meeting link (Google Meet, Zoom, Teams…).");
  }

  const row = {
    title: values.title,
    description: values.description,
    starts_at: values.starts_at,
    ends_at: values.ends_at,
    join_url: values.join_url,
    provider: wantsGoogle ? "google_meet" : "link",
    organizer_id: req.user.id,
  };
  if (wantsGoogle) {
    try {
      const g = await createGoogleMeeting(row, await emailsFor([req.user.id, ...attendeeIds]));
      row.google_event_id = g.eventId;
      row.join_url = g.joinUrl || row.join_url;
    } catch (e) {
      return fail(res, 502, `${e.message} Try again, or paste a link instead.`);
    }
  }

  const { data: m, error: insErr } = await supabase.from("meetings").insert(row).select(FIELDS).single();
  if (insErr) {
    if (row.google_event_id) await cancelGoogleMeeting(row.google_event_id).catch(() => {});
    return fail(res, 500, insErr.message);
  }
  const rows = attendeeIds.map((user_id) => ({ meeting_id: m.id, user_id }));
  const { error: attErr } = await supabase.from("meeting_attendees").insert(rows);
  if (attErr) {
    await supabase.from("meetings").delete().eq("id", m.id);
    if (row.google_event_id) await cancelGoogleMeeting(row.google_event_id).catch(() => {});
    return fail(res, 500, attErr.message);
  }
  const dir = await staffDirectory();
  return res.status(201).json({ success: true, meeting: meetingOut(m, rows.map((r) => ({ ...r, response: "pending" })), dir, req) });
});

// PATCH /:id — organizer or admin; any of the POST fields.
router.patch("/:id", async (req, res) => {
  const loaded = await loadMeeting(req, res);
  if (!loaded) return undefined;
  const { meeting, attendees } = loaded;
  if (meeting.status !== "scheduled") return fail(res, 400, "This meeting was cancelled.");
  if (meeting.organizer_id !== req.user.id && !req.staff.isAdmin) return fail(res, 403, "Only the organizer or an admin can change this meeting.");

  const { values, error } = await readInput(req.body || {}, { partial: true, currentStart: meeting.starts_at });
  if (error) return fail(res, 400, error);
  const { attendee_ids: newIds, ...fields } = values;
  if (meeting.provider === "google_meet") delete fields.join_url; // Google owns that link
  else if (fields.join_url === null) return fail(res, 400, "Add a meeting link.");

  let finalIds = attendees.map((a) => a.user_id);
  if (newIds) {
    finalIds = newIds.filter((id) => id !== meeting.organizer_id);
    if (!finalIds.length) return fail(res, 400, "Invite at least one person.");
  }
  const timeChanged = fields.starts_at && (fields.starts_at !== new Date(meeting.starts_at).toISOString() || fields.ends_at !== new Date(meeting.ends_at).toISOString());

  const next = { ...meeting, ...fields };
  if (meeting.google_event_id) {
    try {
      const g = await updateGoogleMeeting(meeting.google_event_id, next, await emailsFor([meeting.organizer_id, ...finalIds].filter(Boolean)));
      if (g.joinUrl) fields.join_url = g.joinUrl;
    } catch (e) {
      return fail(res, 502, e.message);
    }
  }

  const { data: m, error: upErr } = await supabase
    .from("meetings")
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq("id", meeting.id)
    .select(FIELDS)
    .single();
  if (upErr) return fail(res, 500, upErr.message);

  if (newIds) {
    const keep = new Set(finalIds);
    const removed = attendees.filter((a) => !keep.has(a.user_id)).map((a) => a.user_id);
    const added = finalIds.filter((id) => !attendees.some((a) => a.user_id === id));
    if (removed.length) await supabase.from("meeting_attendees").delete().eq("meeting_id", m.id).in("user_id", removed);
    if (added.length) await supabase.from("meeting_attendees").insert(added.map((user_id) => ({ meeting_id: m.id, user_id })));
  }
  // A new time asks everyone to answer again.
  if (timeChanged) await supabase.from("meeting_attendees").update({ response: "pending" }).eq("meeting_id", m.id);

  const [att, dir] = await Promise.all([attendeesOf([m.id]), staffDirectory()]);
  return res.json({ success: true, meeting: meetingOut(m, att.get(m.id) || [], dir, req) });
});

// POST /:id/cancel — organizer or admin.
router.post("/:id/cancel", async (req, res) => {
  const loaded = await loadMeeting(req, res);
  if (!loaded) return undefined;
  const { meeting } = loaded;
  if (meeting.status === "cancelled") return res.json({ success: true });
  if (meeting.organizer_id !== req.user.id && !req.staff.isAdmin) return fail(res, 403, "Only the organizer or an admin can cancel this meeting.");
  if (meeting.google_event_id) await cancelGoogleMeeting(meeting.google_event_id).catch((e) => console.error("Google cancel failed", e.message));
  const { error } = await supabase
    .from("meetings")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", meeting.id);
  if (error) return fail(res, 500, error.message);
  return res.json({ success: true });
});

// POST /:id/respond { response: "accepted" | "declined" } — attendees only.
router.post("/:id/respond", async (req, res) => {
  const response = req.body?.response;
  if (!["accepted", "declined"].includes(response)) return fail(res, 400, "Answer yes or no.");
  const loaded = await loadMeeting(req, res);
  if (!loaded) return undefined;
  if (!loaded.attendees.some((a) => a.user_id === req.user.id)) return fail(res, 400, "You aren't invited to this meeting.");
  if (loaded.meeting.status !== "scheduled") return fail(res, 400, "This meeting was cancelled.");
  const { error } = await supabase
    .from("meeting_attendees")
    .update({ response })
    .eq("meeting_id", loaded.meeting.id)
    .eq("user_id", req.user.id);
  if (error) return fail(res, 500, error.message);
  return res.json({ success: true });
});

export default router;
