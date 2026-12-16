import { supabase } from "../../config/supabase.js";
import { findAccountId } from "../staff/accounts.js";
import { adminPortalUrl, teamPortalUrl } from "../../utils/siteOrigin.js";
import { twoStepMode } from "../../utils/twoStep.js";
import { emailConfigured, passwordEmail, sendEmail } from "./resend.service.js";

// "Create your password" and "reset your password" links for staff.
//
// With Resend set up, the link is made here and points straight at the portal
// with a one-time token after the "#" (never sent to a web server or logged);
// the portal trades it for a session at POST /api/auth/link. It needs no
// entry in Supabase's redirect list. Without Resend, Supabase sends its own
// reset email.

const PLACES = { admin: "AIFAGen admin console", team: "AIFAGen team portal" };

/** Whether an email belongs to an admin or an active employee. */
export async function isStaffEmail(email) {
  const { data: emp } = await supabase.from("employees").select("status").eq("email", email).maybeSingle();
  if (emp?.status === "active") return true;
  const id = await findAccountId(email);
  if (!id) return false;
  const [{ data: admin }, { data: byId }] = await Promise.all([
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
    supabase.from("employees").select("status").eq("user_id", id).maybeSingle(),
  ]);
  return Boolean(admin) || byId?.status === "active";
}

/**
 * "Forgot password" on a staff portal: sends a link only to staff. Without
 * this check anyone could make a customer receive a "you've been given access
 * to the admin console" email.
 */
export async function requestStaffPasswordLink(email, portal, opts) {
  if (!(await isStaffEmail(email))) return { ok: false };
  return sendStaffPasswordLink(email, portal, opts);
}

/**
 * Emails a password link. portal: "admin" | "team"; base: the portal's
 * address when it isn't the configured one (local development).
 * Returns { ok } or { ok: false, limited }.
 */
export async function sendStaffPasswordLink(email, portal, { base } = {}) {
  const site = base || (portal === "admin" ? adminPortalUrl() : teamPortalUrl());

  if (emailConfigured()) {
    const { data, error } = await supabase.auth.admin.generateLink({ type: "recovery", email });
    const token = data?.properties?.hashed_token;
    if (error || !token) {
      if (!/not found/i.test(error?.message || "")) console.error("Password link failed", error?.message);
      return { ok: false };
    }
    const link = `${site}/#token_hash=${encodeURIComponent(token)}&type=recovery`;
    // Making the link doesn't count as a sign-in, so this is still empty for
    // someone who has never been in.
    const isNew = !data.user?.last_sign_in_at;
    return sendEmail({ to: email, ...passwordEmail({ link, place: PLACES[portal], isNew, twoStep: twoStepMode() === "all" || (portal === "admin" && twoStepMode() === "admins") }) });
  }

  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${site}/?recovery=1` });
  if (error) console.error("Password email failed", error.message);
  return { ok: !error, limited: error?.status === 429 || /rate limit/i.test(error?.message || "") };
}
