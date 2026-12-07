// Sends the site's own emails (verification codes, password reset links)
// through Resend's API, so none of them depend on Supabase's email sender.
//
// Env:
//   RESEND_API_KEY  from resend.com → API Keys (server only)
//   EMAIL_FROM      e.g. "AIFAGen <no-reply@aifagenlabs.com>"; the domain
//                   must be verified in Resend (Domains → add the DNS records)

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function emailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export async function sendEmail({ to, subject, html, text }) {
  if (!emailConfigured()) {
    // Local development without a key: print instead of sending.
    if (process.env.NODE_ENV !== "production") {
      console.log(`[email not configured] to=${to} subject="${subject}"\n${text}`);
      return { ok: true, dev: true };
    }
    console.error("Email not sent: RESEND_API_KEY / EMAIL_FROM are not set.");
    return { ok: false };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      console.error("Resend rejected an email", res.status, body?.name || "", body?.message || "");
      return { ok: false };
    }
    return { ok: true };
  } catch (err) {
    console.error("Resend request failed", err.message);
    return { ok: false };
  }
}

const shell = (inner) => `<!doctype html><html><body style="margin:0;background:#f6f6f9;font-family:Arial,Helvetica,sans-serif;color:#16161d">
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<div style="font-weight:700;font-size:18px;margin-bottom:20px">AIFAGen</div>
<div style="background:#fff;border:1px solid #e6e6ee;border-radius:12px;padding:28px">${inner}</div>
<p style="font-size:12px;color:#8a8a99;margin-top:18px">If you didn't ask for this, you can ignore this email.</p>
</div></body></html>`;

export function verificationEmail(code) {
  return {
    subject: `${code} is your AIFAGen verification code`,
    text: `Your AIFAGen verification code is ${code}. It expires in 15 minutes.\n\nIf you didn't ask for this, you can ignore this email.`,
    html: shell(`<p style="margin:0 0 14px;font-size:15px">Enter this code to verify your email:</p>
<div style="font-size:32px;font-weight:700;letter-spacing:8px;margin:8px 0 16px">${escapeHtml(code)}</div>
<p style="margin:0;font-size:13px;color:#5a5a6b">It expires in 15 minutes.</p>`),
  };
}

export function resetEmail(link) {
  return {
    subject: "Reset your AIFAGen password",
    text: `Open this link to set a new password (it expires in 1 hour):\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
    html: shell(`<p style="margin:0 0 18px;font-size:15px">Click the button to set a new password. The link expires in 1 hour.</p>
<a href="${escapeHtml(link)}" style="display:inline-block;background:#16161d;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">Set a new password</a>`),
  };
}

const button = (link, label) =>
  `<a href="${escapeHtml(link)}" style="display:inline-block;background:#16161d;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">${escapeHtml(label)}</a>`;

/** An admin created a customer account without a password. */
export function setPasswordEmail(link) {
  return {
    subject: "Set your AIFAGen password",
    text: `An AIFAGen account was created for you. Open this link to set your password (it expires in 1 hour):\n${link}`,
    html: shell(`<p style="margin:0 0 18px;font-size:15px">An AIFAGen account was created for you. Set a password to start using it. The link expires in 1 hour.</p>${button(link, "Set my password")}`),
  };
}

/** A new employee: invitation to the employee portal. */
export function staffInviteEmail(name, link) {
  const first = String(name || "").trim().split(/\s+/)[0];
  return {
    subject: "You're invited to the AIFAGen team portal",
    text: `Hi ${first || "there"},\n\nYou've been added to the AIFAGen team portal. Open this link to set your password (it expires in 24 hours):\n${link}\n\nAfter that you'll set up two-step sign-in with an authenticator app.`,
    html: shell(`<p style="margin:0 0 12px;font-size:15px">Hi ${escapeHtml(first || "there")},</p>
<p style="margin:0 0 18px;font-size:15px">You've been added to the AIFAGen team portal. Set your password to get started; then you'll set up two-step sign-in with an authenticator app.</p>
${button(link, "Set my password")}
<p style="margin:16px 0 0;font-size:13px;color:#5a5a6b">The link expires in 24 hours. Ask an admin for a new one if it runs out.</p>`),
  };
}

/** An employee's set-password link, sent again by an admin. */
export function staffPasswordEmail(link) {
  return {
    subject: "Set your AIFAGen team portal password",
    text: `Open this link to set your AIFAGen team portal password (it expires in 1 hour):\n${link}`,
    html: shell(`<p style="margin:0 0 18px;font-size:15px">Set a password for the AIFAGen team portal. The link expires in 1 hour.</p>${button(link, "Set my password")}`),
  };
}

/**
 * The support team replied. The reply itself is NOT in the email (chats are
 * encrypted at rest; email isn't private), only a link back to the site.
 */
export function supportReplyEmail(agentFirstName, siteUrl) {
  const who = agentFirstName ? `${agentFirstName} from AIFAGen support` : "AIFAGen support";
  return {
    subject: "You have a reply from AIFAGen support",
    text: `${who} replied to your message.\n\nSign in and open Help to read it: ${siteUrl}\n\nYou get this email because you messaged our support team.`,
    html: shell(`<p style="margin:0 0 18px;font-size:15px">${escapeHtml(who)} replied to your message. For your privacy the reply isn't in this email: sign in and open <b>Help</b> to read it.</p>
${button(siteUrl, "Read the reply")}
<p style="margin:16px 0 0;font-size:13px;color:#5a5a6b">You get this email because you messaged our support team.</p>`),
  };
}
