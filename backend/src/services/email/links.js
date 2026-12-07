import { supabase } from "../../config/supabase.js";
import { sendEmail, resetEmail, setPasswordEmail, staffInviteEmail, staffPasswordEmail } from "./resend.service.js";

// Sign-in links (set or reset a password, employee invitations) are made by
// the API with Supabase's admin generateLink, which sends nothing itself,
// and emailed through Resend. So no email depends on Supabase's sender.

const TEMPLATES = { reset: resetEmail, set: setPasswordEmail, staff: staffPasswordEmail };

/**
 * Emails a password link. kind: "reset" (forgot password), "set" (an admin
 * made the account), "staff" (employee portal).
 * Returns { ok } or { ok: false, notFound }.
 */
export async function sendPasswordLink(email, redirectTo, kind = "reset") {
  const { data, error } = await supabase.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } });
  const link = data?.properties?.action_link;
  if (error || !link) {
    const notFound = /not found/i.test(error?.message || "");
    if (!notFound) console.error("Password link failed", error?.message);
    return { ok: false, notFound };
  }
  const sent = await sendEmail({ to: email, ...TEMPLATES[kind](link) });
  return { ok: sent.ok };
}

/**
 * Creates a staff account (no password yet) and emails the invitation.
 * Returns { userId, emailSent } or { error }.
 */
export async function inviteStaff(email, fullName, redirectTo) {
  const { data, error } = await supabase.auth.admin.generateLink({
    type: "invite",
    email,
    options: { data: { account_type: "staff", full_name: fullName }, redirectTo },
  });
  if (error || !data?.user) return { error: error?.message || "Could not create the account." };
  const link = data.properties?.action_link;
  const sent = link ? await sendEmail({ to: email, ...staffInviteEmail(fullName, link) }) : { ok: false };
  return { userId: data.user.id, emailSent: sent.ok };
}
