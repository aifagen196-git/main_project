import express from "express";
import { supabase } from "../config/supabase.js";

// Which recruiter (employee) looks after which consultant (customer profile),
// migration 0047. Mounted at /api/admin/assignments, behind requireAdmin and
// the "assignments" section (adminPermissions.js).
const router = express.Router();

const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const MAX_AT_ONCE = 200;
const PAGE = 1000; // PostgREST returns at most 1,000 rows per request

// Reads every row of a query, a page at a time.
async function readAll(query) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

// Staff can also have a customer profile (e.g. an admin who tried the site);
// they aren't consultants.
async function staffIds() {
  const [admins, employees] = await Promise.all([
    readAll(() => supabase.from("admins").select("user_id").order("user_id")),
    readAll(() => supabase.from("employees").select("user_id").order("user_id")),
  ]);
  return new Set([...admins, ...employees].map((r) => r.user_id));
}

// GET / — recruiters and consultants, with who handles whom.
router.get("/", async (req, res) => {
  try {
    const [profiles, employees, assignments, staff] = await Promise.all([
      readAll(() =>
        supabase
          .from("profiles")
          .select("id, full_name, email, area_of_interest, plan, subscription_status, current_period_end, created_at")
          .order("created_at", { ascending: false })
          .order("id"),
      ),
      readAll(() => supabase.from("employees").select("user_id, full_name, email, job_title, status").order("full_name").order("user_id")),
      readAll(() => supabase.from("consultant_assignments").select("consultant_id, recruiter_id, assigned_at").order("consultant_id")),
      staffIds(),
    ]);
    const byConsultant = new Map(assignments.map((a) => [a.consultant_id, a]));
    const consultants = profiles
      .filter((p) => !staff.has(p.id))
      .map((p) => {
        const a = byConsultant.get(p.id);
        return { ...p, recruiter_id: a?.recruiter_id || null, assigned_at: a?.assigned_at || null };
      });
    const counts = new Map();
    for (const c of consultants) if (c.recruiter_id) counts.set(c.recruiter_id, (counts.get(c.recruiter_id) || 0) + 1);
    return res.json({
      success: true,
      consultants,
      // Someone who left stays listed while consultants still need moving.
      recruiters: employees
        .map((e) => ({ id: e.user_id, name: e.full_name, email: e.email, title: e.job_title, active: e.status === "active", consultants: counts.get(e.user_id) || 0 }))
        .filter((r) => r.active || r.consultants > 0),
    });
  } catch (e) {
    console.error("assignments load failed", e.message);
    return fail(res, 500, "Could not load the assignments.");
  }
});

// PUT / { consultant_ids: [...], recruiter_id } — give consultants to a
// recruiter (replacing whoever had them), or recruiter_id null to unassign.
router.put("/", async (req, res) => {
  const recruiterId = req.body?.recruiter_id ?? null;
  const given = Array.isArray(req.body?.consultant_ids) ? req.body.consultant_ids : [];
  const ids = [...new Set(given)];
  if (!ids.length || !ids.every(isUuid)) return fail(res, 400, "Choose at least one consultant.");
  if (ids.length > MAX_AT_ONCE) return fail(res, 400, `Change up to ${MAX_AT_ONCE} consultants at a time.`);
  if (recruiterId !== null && !isUuid(recruiterId)) return fail(res, 400, "Choose a recruiter.");

  try {
    let recruiter = null;
    if (recruiterId) {
      const { data, error } = await supabase.from("employees").select("user_id, full_name, status").eq("user_id", recruiterId).maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return fail(res, 404, "That recruiter isn't an employee.");
      if (data.status !== "active") return fail(res, 400, `${data.full_name} is deactivated. Choose an active employee.`);
      recruiter = data;
    }

    const [{ data: people, error: pErr }, { data: before, error: bErr }, staff] = await Promise.all([
      supabase.from("profiles").select("id, full_name, email").in("id", ids),
      supabase.from("consultant_assignments").select("consultant_id, recruiter_id").in("consultant_id", ids),
      staffIds(),
    ]);
    if (pErr || bErr) throw new Error((pErr || bErr).message);
    if (people.length !== ids.length) return fail(res, 404, "One of those consultants no longer exists. Refresh the page.");
    const staffMember = people.find((p) => staff.has(p.id));
    if (staffMember) return fail(res, 400, `${staffMember.email} is a staff account, not a consultant.`);

    const had = new Map(before.map((a) => [a.consultant_id, a.recruiter_id]));
    const changed = people.filter((p) => (had.get(p.id) || null) !== recruiterId);
    if (!changed.length) return res.json({ success: true, changed: 0 });

    const changedIds = changed.map((p) => p.id);
    const { error } = recruiter
      ? await supabase.from("consultant_assignments").upsert(
          changedIds.map((consultant_id) => ({
            consultant_id,
            recruiter_id: recruiterId,
            assigned_by: req.user.id,
            assigned_at: new Date().toISOString(),
          })),
          { onConflict: "consultant_id" },
        )
      : await supabase.from("consultant_assignments").delete().in("consultant_id", changedIds);
    if (error) throw new Error(error.message);

    const { error: auditErr } = await supabase.from("admin_audit_log").insert(
      changed.map((p) => ({
        actor_id: req.user.id,
        actor_email: req.user.email || null,
        action: recruiter ? "consultant.assign" : "consultant.unassign",
        target_type: "user",
        target_id: p.id,
        detail: { targetEmail: p.email, recruiter: recruiter?.full_name || null, recruiterId, previousRecruiterId: had.get(p.id) || null },
      })),
    );
    if (auditErr) console.error("Audit log write failed", auditErr.message);
    return res.json({ success: true, changed: changed.length });
  } catch (e) {
    console.error("assignment change failed", e.message);
    return fail(res, 500, "Could not save the assignment.");
  }
});

export default router;
