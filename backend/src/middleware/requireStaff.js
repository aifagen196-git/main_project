import { supabase } from "../config/supabase.js";
import { assuranceLevel } from "../utils/sessionClaims.js";

// Chain after requireAuth. Staff = an admin or an active employee (migration
// 0037). Used by the messaging and meeting APIs, which the admin portal and
// the employee portal both call. Customers never get past this.
//
// Like the admin pages, staff tools need two-step sign-in (aal2).
export async function requireStaff(req, res, next) {
  const id = req.user?.id;
  if (!id) return res.status(401).json({ success: false, message: "Authentication required." });

  const [{ data: admin, error: aErr }, { data: emp, error: eErr }] = await Promise.all([
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
    supabase.from("employees").select("user_id, status").eq("user_id", id).maybeSingle(),
  ]);
  if (aErr || eErr) {
    console.error("requireStaff lookup failed", (aErr || eErr).message);
    return res.status(500).json({ success: false, message: "Could not check your access." });
  }
  const isAdmin = Boolean(admin);
  const isEmployee = emp?.status === "active";
  if (!isAdmin && !isEmployee) {
    return res.status(403).json({ success: false, code: "NOT_STAFF", message: "This area is for staff only." });
  }
  if (assuranceLevel(req) !== "aal2") {
    return res.status(403).json({
      success: false,
      code: "MFA_REQUIRED",
      message: "Staff tools need two-step sign-in. Enter the code from your authenticator app.",
    });
  }
  req.staff = { isAdmin, isEmployee };
  return next();
}
