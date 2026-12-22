import express from "express";
import { supabase } from "../config/supabase.js";
import { assuranceLevel } from "../utils/sessionClaims.js";
import { needsTwoStep } from "../utils/twoStep.js";
import consultantsRoutes from "./teamConsultants.routes.js";

// Employee portal (team.<domain>): the signed-in employee's own details,
// attendance and assigned consultants. Mounted after requireAuth. Messaging lives in /api/chat.
//
// GET /access answers before two-step sign-in, so the portal can tell a
// non-employee to go away instead of making them set up an authenticator app.
// Everything else needs an active employee with an aal2 session.
const router = express.Router();

const FIELDS = "user_id, full_name, email, job_title, department, phone, joined_on, status";
const isMonth = (v) => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

async function loadEmployee(userId) {
  const { data, error } = await supabase.from("employees").select(FIELDS).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data;
}

async function isAdmin(userId) {
  const { data, error } = await supabase.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

router.get("/access", async (req, res) => {
  try {
    const [emp, admin] = await Promise.all([loadEmployee(req.user.id), isAdmin(req.user.id)]);
    return res.json({
      success: true,
      employee: emp?.status === "active",
      inactive: emp?.status === "inactive",
      aal: assuranceLevel(req),
      two_step_needed: needsTwoStep(req, { isAdmin: admin }),
    });
  } catch (e) {
    console.error("team access check failed", e.message);
    return res.status(500).json({ success: false, message: "Could not check your access." });
  }
});

router.use(async (req, res, next) => {
  try {
    const [emp, admin] = await Promise.all([loadEmployee(req.user.id), isAdmin(req.user.id)]);
    if (emp?.status !== "active") {
      return res.status(403).json({ success: false, code: "NOT_EMPLOYEE", message: "This portal is for AIFAGen employees." });
    }
    if (needsTwoStep(req, { isAdmin: admin })) {
      return res.status(403).json({
        success: false,
        code: "MFA_REQUIRED",
        message: "Enter the code from your authenticator app to continue.",
      });
    }
    req.employee = emp;
    return next();
  } catch (e) {
    console.error("team employee lookup failed", e.message);
    return res.status(500).json({ success: false, message: "Could not check your access." });
  }
});

router.get("/me", (req, res) => res.json({ success: true, employee: req.employee }));

// Employees can keep their own phone number up to date; name, title,
// department and dates are set by admins.
router.patch("/me", async (req, res) => {
  const raw = req.body?.phone;
  if (raw !== null && typeof raw !== "string") {
    return res.status(400).json({ success: false, message: "Nothing to update." });
  }
  const phone = (raw || "").trim().slice(0, 30) || null;
  if (phone && !/^[+\d][\d\s().-]{5,29}$/.test(phone)) {
    return res.status(400).json({ success: false, message: "Enter a valid phone number." });
  }
  const { data, error } = await supabase
    .from("employees")
    .update({ phone })
    .eq("user_id", req.user.id)
    .select(FIELDS)
    .single();
  if (error) return res.status(500).json({ success: false, message: "Could not save your phone number." });
  return res.json({ success: true, employee: data });
});

// GET /attendance?month=2026-11 — the employee's own days that month, plus
// totals for the month and the year so far.
router.get("/attendance", async (req, res) => {
  const month = isMonth(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const to = `${month}-${String(days).padStart(2, "0")}`;

  const { data, error } = await supabase
    .from("attendance")
    .select("day, status, note")
    .eq("employee_id", req.user.id)
    .gte("day", `${y}-01-01`)
    .lte("day", to)
    .order("day");
  if (error) return res.status(500).json({ success: false, message: "Could not load your attendance." });

  const count = (rows) =>
    rows.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});
  const records = (data || []).filter((r) => r.day >= `${month}-01`);
  return res.json({
    success: true,
    month,
    days,
    records,
    totals: { month: count(records), year: count(data || []) },
  });
});

router.use("/consultants", consultantsRoutes);

export default router;
