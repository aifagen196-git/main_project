// Sends email through Resend's API.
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
  if (!emailConfigured()) return { ok: false };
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

/** "Create your password" / "Reset your password" for one of the portals. */
export function passwordEmail({ link, place, isNew, twoStep = true }) {
  const subject = isNew ? `Create your password for the ${place}` : `Set a new password for the ${place}`;
  const intro = isNew
    ? `You've been given access to the ${place}. Create your password to get started.${twoStep ? " After that you'll set up two-step sign-in with an authenticator app on your phone." : ""}`
    : `Use this link to choose a new password for the ${place}.`;
  const expiry = "The link works once and expires after an hour. You can get a new one with “Forgot password” on the sign-in page.";
  const ignore = "If you weren't expecting this, you can ignore this email.";
  return {
    subject,
    text: `${intro}\n\n${link}\n\n${expiry}\n\n${ignore}`,
    html: `<!doctype html><html><body style="margin:0;background:#f6f6f9;font-family:Arial,Helvetica,sans-serif;color:#16161d">
<div style="max-width:480px;margin:0 auto;padding:32px 20px">
<div style="font-weight:700;font-size:18px;margin-bottom:20px">AIFAGen</div>
<div style="background:#fff;border:1px solid #e6e6ee;border-radius:12px;padding:28px">
<p style="margin:0 0 18px;font-size:15px;line-height:1.5">${escapeHtml(intro)}</p>
<a href="${escapeHtml(link)}" style="display:inline-block;background:#13213A;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">${isNew ? "Create my password" : "Choose a new password"}</a>
<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#5a5a6b">${escapeHtml(expiry)}</p>
</div>
<p style="font-size:12px;color:#6b6b7a;margin-top:18px">${escapeHtml(ignore)}</p>
</div></body></html>`,
  };
}
