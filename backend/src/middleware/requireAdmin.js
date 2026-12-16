import { supabase } from "../config/supabase.js";
import { needsTwoStep } from "../utils/twoStep.js";

// Chain after requireAuth (needs req.user already set). Checks the same
// public.admins allowlist the admin app's Supabase RLS policies use (see
// supabase/migrations/0012_internal_jobs.sql) — this backend uses the
// service-role client, so it bypasses RLS and must enforce the check itself.
export async function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: "Authentication required." });
  }

  let { data, error } = await supabase
    .from("admins")
    .select("user_id, role, permissions")
    .eq("user_id", req.user.id)
    .maybeSingle();
  // Before migration 0036 the role columns don't exist; fall back to the old
  // lookup so deploying this ahead of the migration can't lock admins out.
  if (error && /role|permissions|column/i.test(error.message || "")) {
    ({ data, error } = await supabase
      .from("admins")
      .select("user_id")
      .eq("user_id", req.user.id)
      .maybeSingle());
  }

  if (error) {
    console.error("requireAdmin lookup failed", error);
    return res.status(500).json({ success: false, message: "Could not verify admin access." });
  }
  if (!data) {
    return res.status(403).json({ success: false, message: "Admin access required." });
  }

  // Admin pages can change plans and see every user, so a password alone
  // isn't enough: the session must have passed the authenticator-app step
  // (/api/auth/mfa/*), unless it's switched off (STAFF_TWO_STEP). The admin
  // app sends admins through that step.
  if (needsTwoStep(req, { isAdmin: true })) {
    return res.status(403).json({
      success: false,
      code: "MFA_REQUIRED",
      message: "Admin pages need two-step sign-in. Enter the code from your authenticator app.",
    });
  }

  // Role and sections for adminPermissions.js. A row from before migration
  // 0036 has no role column value: treat it as a super admin, which is what
  // the migration makes every existing admin.
  req.admin = {
    role: data.role || "super_admin",
    permissions: Array.isArray(data.permissions) ? data.permissions : [],
  };

  return next();
}
