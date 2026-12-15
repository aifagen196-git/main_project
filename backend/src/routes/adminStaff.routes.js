import express from "express";
import { supabase } from "../config/supabase.js";
import { endSessions } from "../services/auth/sessions.js";
import { clearStaffDirectory } from "../services/staff/directory.js";
import { teamPortalUrl } from "../utils/siteOrigin.js";

// Employees and day-level attendance (migration 0037). Mounted inside the
// admin router, after its section guard: /employees needs the "employees"
// section, /attendance the "attendance" section (adminPermissions.js).
const router = express.Router();

const ATTENDANCE_STATUSES = ["present", "absent", "half_day", "leave", "holiday"];
const EMPLOYEE_FIELDS = "user_id, full_name, email, job_title, department, phone, joined_on, status, created_at";

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isDay = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isMonth = (v) => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

async function audit(req, action, targetId, detail) {
  if (action.startsWith("employee.")) clearStaffDirectory();
  const { error } = await supabase.from("admin_audit_log").insert({
    actor_id: req.user?.id || null,
    actor_email: req.user?.email || null,
    action,
    target_type: action.split(".")[0],
    target_id: targetId != null ? String(targetId) : null,
    detail: detail || {},
  });
  if (error) console.error("Audit log write failed", error.message);
}

// Finds an existing auth account by email: a customer profile first, then the
// auth users list (staff accounts have no profile).
async function findAccountId(email) {
  const { data: profile } = await supabase.from("profiles").select("id").eq("email", email).maybeSingle();
  if (profile) return profile.id;
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) return null;
    const hit = data.users.find((u) => (u.email || "").toLowerCase() === email);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

function employeeInput(body = {}) {
  const out = {};
  if (body.full_name !== undefined) out.full_name = text(body.full_name, 120);
  for (const [k, max] of [["job_title", 120], ["department", 80], ["phone", 30]]) {
    if (body[k] !== undefined) out[k] = text(body[k], max) || null;
  }
  if (body.joined_on !== undefined) out.joined_on = isDay(body.joined_on) ? body.joined_on : null;
  if (body.status !== undefined) out.status = body.status === "inactive" ? "inactive" : "active";
  return out;
}

// ---------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------
router.get("/employees", async (req, res) => {
  const { data, error } = await supabase.from("employees").select(EMPLOYEE_FIELDS).order("full_name");
  if (error) return res.status(500).json({ success: false, message: error.message });
  return res.json({ success: true, employees: data || [] });
});

// A first or replacement password chosen by an admin. Longer than the 8 a
// person picks for themselves, because it is passed on to them by hand.
function adminPasswordProblem(password) {
  if (typeof password !== "string" || password.length < 12) return "The password must be at least 12 characters.";
  if (password.length > 72) return "The password must be at most 72 characters.";
  return null;
}

// POST /employees — add an employee. A new email gets an invitation to the
// employee portal, or, when `password` is sent, an account that is ready to
// use with it and no email at all (so adding staff doesn't depend on the mail
// service). An existing account (e.g. an admin) is simply linked.
router.post("/employees", async (req, res) => {
  const email = text(req.body?.email, 254).toLowerCase();
  const fields = employeeInput(req.body);
  if (!fields.full_name) return res.status(400).json({ success: false, message: "Full name is required." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: "Enter a valid email address." });
  }
  const password = req.body?.password;
  const withPassword = password !== undefined && password !== null && password !== "";
  if (withPassword) {
    const problem = adminPasswordProblem(password);
    if (problem) return res.status(400).json({ success: false, message: problem });
  }

  const { data: already } = await supabase.from("employees").select("user_id").eq("email", email).maybeSingle();
  if (already) return res.status(409).json({ success: false, message: "That email is already an employee." });

  let userId = await findAccountId(email);
  let invited = false;
  let passwordSet = false;
  if (!userId && withPassword) {
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { account_type: "staff", full_name: fields.full_name },
    });
    if (error) return res.status(400).json({ success: false, message: error.message });
    userId = data.user.id;
    passwordSet = true;
  } else if (!userId) {
    const { data, error } = await supabase.auth.admin.inviteUserByEmail(email, {
      data: { account_type: "staff", full_name: fields.full_name },
      redirectTo: `${teamPortalUrl()}/?invite=1`,
    });
    if (error) {
      const limited = error.status === 429 || /rate limit/i.test(error.message);
      return res.status(limited ? 429 : 400).json({
        success: false,
        message: limited ? "Too many emails sent. Wait a few minutes and try again." : error.message,
      });
    }
    userId = data.user.id;
    invited = true;
  }

  const { data: employee, error } = await supabase
    .from("employees")
    .insert({ user_id: userId, email, status: "active", created_by: req.user.id, ...fields })
    .select(EMPLOYEE_FIELDS)
    .single();
  if (error) {
    // Don't leave a usable login behind for someone who isn't an employee.
    if (passwordSet) await supabase.auth.admin.deleteUser(userId).catch(() => {});
    const dup = /duplicate key/i.test(error.message);
    return res.status(dup ? 409 : 500).json({ success: false, message: dup ? "That account is already an employee." : error.message });
  }

  await audit(req, "employee.create", userId, { email, invited, passwordSet });
  return res.status(201).json({ success: true, employee, invited, passwordSet });
});

router.patch("/employees/:id", async (req, res) => {
  const fields = employeeInput(req.body);
  if (fields.full_name === "") return res.status(400).json({ success: false, message: "Full name is required." });
  if (!Object.keys(fields).length) return res.status(400).json({ success: false, message: "Nothing to update." });

  const { data: before } = await supabase.from("employees").select(EMPLOYEE_FIELDS).eq("user_id", req.params.id).maybeSingle();
  if (!before) return res.status(404).json({ success: false, message: "Employee not found." });

  const { data, error } = await supabase
    .from("employees")
    .update(fields)
    .eq("user_id", req.params.id)
    .select(EMPLOYEE_FIELDS)
    .single();
  if (error) return res.status(500).json({ success: false, message: error.message });

  await audit(req, "employee.update", req.params.id, { before, after: fields });
  // Deactivated: sign them out on every device too (requireStaff already
  // blocks them; this also closes their sessions). Not for admin accounts,
  // whose admin access is managed separately.
  if (fields.status === "inactive" && before.status !== "inactive") {
    const { data: isAdmin } = await supabase.from("admins").select("user_id").eq("user_id", req.params.id).maybeSingle();
    if (!isAdmin) await endSessions(req.params.id).catch((e) => console.error("Sign-out on deactivate failed", e.message));
  }
  return res.json({ success: true, employee: data });
});

// POST /employees/:id/reset-mfa — removes the employee's authenticator app
// (lost or new phone). They set a new one up at their next sign-in. An admin
// account's two-step sign-in can only be reset by a super admin.
router.post("/employees/:id/reset-mfa", async (req, res) => {
  const id = req.params.id;
  if (id === req.user.id) return res.status(400).json({ success: false, message: "You can't reset your own two-step sign-in here." });
  const [{ data: emp }, { data: targetAdmin }] = await Promise.all([
    supabase.from("employees").select("email").eq("user_id", id).maybeSingle(),
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
  ]);
  if (!emp) return res.status(404).json({ success: false, message: "Employee not found." });
  if (targetAdmin && req.admin?.role !== "super_admin") {
    return res.status(403).json({ success: false, message: "Only a super admin can reset an admin's two-step sign-in." });
  }

  const { data, error } = await supabase.auth.admin.mfa.listFactors({ userId: id });
  if (error) return res.status(502).json({ success: false, message: "Could not read their sign-in settings." });
  const factors = data?.factors || [];
  for (const f of factors) {
    const { error: delErr } = await supabase.auth.admin.mfa.deleteFactor({ id: f.id, userId: id });
    if (delErr) return res.status(502).json({ success: false, message: "Could not reset their two-step sign-in." });
  }
  await audit(req, "employee.reset_mfa", id, { email: emp.email, removed: factors.length });
  return res.json({ success: true, removed: factors.length });
});

// POST /employees/:id/sign-out — signs the employee out on every device
// (lost or stolen phone or laptop). Works at once; they can sign in again
// with their password and authenticator. Admin accounts: super admin only.
router.post("/employees/:id/sign-out", async (req, res) => {
  const id = req.params.id;
  if (id === req.user.id) return res.status(400).json({ success: false, message: "Use Linked devices to sign yourself out." });
  const [{ data: emp }, { data: targetAdmin }] = await Promise.all([
    supabase.from("employees").select("email").eq("user_id", id).maybeSingle(),
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
  ]);
  if (!emp) return res.status(404).json({ success: false, message: "Employee not found." });
  if (targetAdmin && req.admin?.role !== "super_admin") {
    return res.status(403).json({ success: false, message: "Only a super admin can sign an admin out." });
  }
  try {
    const ended = await endSessions(id);
    await audit(req, "employee.sign_out_everywhere", id, { email: emp.email, sessions: ended });
    return res.json({ success: true, ended });
  } catch (e) {
    console.error("Sign-out everywhere failed", e.message);
    return res.status(500).json({ success: false, message: "Could not sign them out." });
  }
});

// POST /employees/:id/password — set a new password for someone who is locked
// out or can't get the email. Signs them out everywhere; their authenticator
// app stays as it is. Admin accounts: super admin only.
router.post("/employees/:id/password", async (req, res) => {
  const id = req.params.id;
  if (id === req.user.id) return res.status(400).json({ success: false, message: "Change your own password in your profile." });
  const problem = adminPasswordProblem(req.body?.password);
  if (problem) return res.status(400).json({ success: false, message: problem });

  const [{ data: emp }, { data: targetAdmin }] = await Promise.all([
    supabase.from("employees").select("email, status").eq("user_id", id).maybeSingle(),
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
  ]);
  if (!emp) return res.status(404).json({ success: false, message: "Employee not found." });
  if (targetAdmin && req.admin?.role !== "super_admin") {
    return res.status(403).json({ success: false, message: "Only a super admin can change an admin's password." });
  }
  if (emp.status !== "active") return res.status(400).json({ success: false, message: "Reactivate the employee first." });

  const { error } = await supabase.auth.admin.updateUserById(id, { password: req.body.password, email_confirm: true });
  if (error) return res.status(400).json({ success: false, message: error.message });
  await endSessions(id).catch((e) => console.error("Sign-out after password change failed", e.message));
  await audit(req, "employee.password_set", id, { email: emp.email });
  return res.json({ success: true });
});

// POST /employees/:id/invite — send the set-password email again.
router.post("/employees/:id/invite", async (req, res) => {
  const { data: emp } = await supabase.from("employees").select("email, status").eq("user_id", req.params.id).maybeSingle();
  if (!emp) return res.status(404).json({ success: false, message: "Employee not found." });
  if (emp.status !== "active") return res.status(400).json({ success: false, message: "Reactivate the employee first." });

  const { error } = await supabase.auth.resetPasswordForEmail(emp.email, { redirectTo: `${teamPortalUrl()}/?recovery=1` });
  if (error) {
    const limited = error.status === 429 || /rate limit/i.test(error.message);
    return res.status(limited ? 429 : 502).json({
      success: false,
      message: limited ? "Too many emails sent. Wait a few minutes and try again." : "The email could not be sent.",
    });
  }
  await audit(req, "employee.invite", req.params.id, { email: emp.email });
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Attendance (one status per employee per day)
// ---------------------------------------------------------------------------
function monthRange(month) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}`, days: last };
}

// GET /attendance?month=2026-11 — every employee active now or with a record
// that month, and that month's records.
router.get("/attendance", async (req, res) => {
  const month = isMonth(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const { from, to, days } = monthRange(month);

  const [{ data: records, error: rErr }, { data: employees, error: eErr }] = await Promise.all([
    supabase.from("attendance").select("employee_id, day, status, note, marked_at").gte("day", from).lte("day", to),
    supabase.from("employees").select("user_id, full_name, email, department, job_title, status").order("full_name"),
  ]);
  if (rErr || eErr) return res.status(500).json({ success: false, message: (rErr || eErr).message });

  const withRecords = new Set((records || []).map((r) => r.employee_id));
  return res.json({
    success: true,
    month,
    days,
    employees: (employees || []).filter((e) => e.status === "active" || withRecords.has(e.user_id)),
    records: records || [],
  });
});

// PUT /attendance — set one day for one or more employees.
// Body: { day, status, note?, employee_ids: [...] }. status null clears it.
router.put("/attendance", async (req, res) => {
  const { day, status, note } = req.body || {};
  const ids = Array.isArray(req.body?.employee_ids) ? [...new Set(req.body.employee_ids)].slice(0, 500) : [];
  if (!isDay(day)) return res.status(400).json({ success: false, message: "Pick a valid day." });
  if (!ids.length) return res.status(400).json({ success: false, message: "Choose at least one employee." });
  const diffDays = (Date.parse(day) - Date.now()) / 864e5;
  if (Math.abs(diffDays) > 400) return res.status(400).json({ success: false, message: "That day is too far from today." });

  if (status === null || status === "") {
    const { error } = await supabase.from("attendance").delete().eq("day", day).in("employee_id", ids);
    if (error) return res.status(500).json({ success: false, message: error.message });
    await audit(req, "attendance.clear", null, { day, employees: ids.length });
    return res.json({ success: true, cleared: ids.length });
  }
  if (!ATTENDANCE_STATUSES.includes(status)) return res.status(400).json({ success: false, message: "Unknown status." });
  // Only holidays and leave can be planned ahead; presence is recorded after the fact.
  if (diffDays > 1 && !["holiday", "leave"].includes(status)) {
    return res.status(400).json({ success: false, message: "Only leave and holidays can be marked for future days." });
  }

  const rows = ids.map((employee_id) => ({
    employee_id,
    day,
    status,
    note: text(note, 500) || null,
    marked_by: req.user.id,
    marked_at: new Date().toISOString(),
  }));
  const { error } = await supabase.from("attendance").upsert(rows, { onConflict: "employee_id,day" });
  if (error) {
    const fk = /foreign key/i.test(error.message);
    return res.status(fk ? 400 : 500).json({ success: false, message: fk ? "One of those people is not an employee." : error.message });
  }
  await audit(req, "attendance.mark", null, { day, status, employees: ids.length });
  return res.json({ success: true, marked: rows.length });
});

// GET /attendance/export?month=2026-11 — CSV: one row per employee, one
// column per day, then totals.
const CODE = { present: "P", absent: "A", half_day: "H", leave: "L", holiday: "HO" };
const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
router.get("/attendance/export", async (req, res) => {
  const month = isMonth(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const { from, to, days } = monthRange(month);
  const [{ data: records }, { data: employees }] = await Promise.all([
    supabase.from("attendance").select("employee_id, day, status").gte("day", from).lte("day", to),
    supabase.from("employees").select("user_id, full_name, email, department, status").order("full_name"),
  ]);
  const byEmp = new Map();
  for (const r of records || []) {
    if (!byEmp.has(r.employee_id)) byEmp.set(r.employee_id, new Map());
    byEmp.get(r.employee_id).set(Number(r.day.slice(8, 10)), r.status);
  }
  const dayCols = Array.from({ length: days }, (_, i) => String(i + 1));
  const lines = [["Name", "Email", "Department", ...dayCols, "Present", "Half day", "Absent", "Leave", "Holiday"].map(csvCell).join(",")];
  for (const e of employees || []) {
    const marks = byEmp.get(e.user_id) || new Map();
    if (e.status !== "active" && !marks.size) continue;
    const count = (s) => [...marks.values()].filter((v) => v === s).length;
    lines.push(
      [e.full_name, e.email, e.department || "", ...dayCols.map((d) => CODE[marks.get(Number(d))] || ""),
        count("present"), count("half_day"), count("absent"), count("leave"), count("holiday")]
        .map(csvCell)
        .join(","),
    );
  }
  await audit(req, "attendance.export", null, { month });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="attendance-${month}.csv"`);
  return res.send(`${lines.join("\n")}\n`);
});

export default router;
