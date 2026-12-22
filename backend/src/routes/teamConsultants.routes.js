import express from "express";
import { supabase } from "../config/supabase.js";
import { readAll, staffIds } from "../services/consultants.js";

// "My consultants" in the employee portal: the consultants (customers) an admin
// assigned to the signed-in employee (consultant_assignments, migration 0047).
// Read only. Mounted at /api/team/consultants, behind the active-employee and
// two-step checks in team.routes.js. Every query starts from the employee's
// own assignments, so nobody can open another recruiter's consultants.
const router = express.Router();

const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const fail = (res, status, message) => res.status(status).json({ success: false, message });

const FIELDS =
  "id, full_name, email, mobile, location, headline, area_of_interest, work_status, plan, subscription_status, current_period_end, created_at";
const APPLICATIONS_SHOWN = 100;
const IDS_PER_QUERY = 100; // keeps the request address short

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// GET / — the employee's consultants, each with how many applications they
// have by status.
router.get("/", async (req, res) => {
  try {
    const assignments = await readAll(() =>
      supabase.from("consultant_assignments").select("consultant_id, assigned_at").eq("recruiter_id", req.user.id).order("consultant_id"),
    );
    if (!assignments.length) return res.json({ success: true, consultants: [] });

    const groups = chunks(assignments.map((a) => a.consultant_id), IDS_PER_QUERY);
    const [staff, profiles, applications] = await Promise.all([
      staffIds(),
      Promise.all(groups.map((ids) => readAll(() => supabase.from("profiles").select(FIELDS).in("id", ids).order("id")))),
      Promise.all(
        groups.map((ids) => readAll(() => supabase.from("applications").select("id, user_id, status, applied_at").in("user_id", ids).order("id"))),
      ),
    ]);

    const progress = new Map();
    for (const a of applications.flat()) {
      const p = progress.get(a.user_id) || { total: 0, by_status: {}, last_applied_at: null };
      p.total += 1;
      p.by_status[a.status] = (p.by_status[a.status] || 0) + 1;
      if (!p.last_applied_at || a.applied_at > p.last_applied_at) p.last_applied_at = a.applied_at;
      progress.set(a.user_id, p);
    }
    const since = new Map(assignments.map((a) => [a.consultant_id, a.assigned_at]));
    return res.json({
      success: true,
      consultants: profiles
        .flat()
        .filter((p) => !staff.has(p.id))
        .map((p) => ({
          ...p,
          assigned_at: since.get(p.id),
          applications: progress.get(p.id) || { total: 0, by_status: {}, last_applied_at: null },
        }))
        .sort((a, b) => (a.full_name || a.email || "").localeCompare(b.full_name || b.email || "")),
    });
  } catch (e) {
    console.error("my consultants load failed", e.message);
    return fail(res, 500, "Could not load your consultants.");
  }
});

// GET /:id/applications — one consultant's latest applications. The notes a
// customer writes on an application are their own, so they are never sent.
router.get("/:id/applications", async (req, res) => {
  if (!isUuid(req.params.id)) return fail(res, 404, "Consultant not found.");
  try {
    const [{ data: mine, error }, staff] = await Promise.all([
      supabase
        .from("consultant_assignments")
        .select("consultant_id")
        .eq("consultant_id", req.params.id)
        .eq("recruiter_id", req.user.id)
        .maybeSingle(),
      staffIds(),
    ]);
    if (error) throw new Error(error.message);
    if (!mine || staff.has(req.params.id)) return fail(res, 404, "This consultant isn't assigned to you any more. Refresh the page.");

    const { data, error: appErr } = await supabase
      .from("applications")
      .select("id, company, role, status, apply_url, applied_at")
      .eq("user_id", req.params.id)
      .order("applied_at", { ascending: false })
      .order("id")
      .limit(APPLICATIONS_SHOWN);
    if (appErr) throw new Error(appErr.message);
    return res.json({ success: true, applications: data });
  } catch (e) {
    console.error("consultant applications load failed", e.message);
    return fail(res, 500, "Could not load the applications.");
  }
});

export default router;
