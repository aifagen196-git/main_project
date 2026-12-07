import express from "express";
import { createClient } from "@supabase/supabase-js";

import { supabase } from "../config/supabase.js";
import { requireAuth } from "../middleware/auth.js";
import { validArea } from "../utils/profileFields.js";
import { toUsE164 } from "../utils/phone.js";
import { assuranceLevel } from "../utils/sessionClaims.js";
import { SUPPORT_EMAIL } from "../config/site.js";
import { tokenClaims } from "../utils/sessionClaims.js";
import { clientIp, mfaAccountLimiter, passwordChangeLimiter } from "../middleware/rateLimiter.js";
import { turnstileSiteKey } from "../utils/turnstile.js";
import { listSessions, endSessions, deviceUserAgent } from "../services/auth/sessions.js";
import { checkCode, codeRecord, newCode, waitBeforeResend, MAX_TRIES } from "../utils/emailCode.js";
import { sendEmail, verificationEmail, resetEmail } from "../services/email/resend.service.js";

// Sign-in goes through the backend so the browser never loads the Supabase
// client, URL or key — it only ever talks to this API.
//
// Each call gets its own short-lived client: signIn/refresh store the session
// on the client instance, and a shared one would leak sessions between
// concurrent requests.
//
// Emails: Supabase sends none. Sign-up creates the account unconfirmed and
// this API emails a 6-digit code through Resend (services/email); entering
// the code (with the password) confirms the email and signs the person in.
// Password reset links are generated here and sent through Resend too.
const router = express.Router();

// Every sign-in reaches Supabase from this server, so without help Supabase's
// per-IP limits would count all users together (one attacker could use them
// up for everyone). Sb-Forwarded-For passes the visitor's IP instead; Supabase
// honours it for requests made with an sb_secret_ key once "IP address
// forwarding" is on in the project's Auth rate-limit settings.
// The User-Agent names this API plus the visitor's browser and device, so
// each sign-in session can be shown as "Chrome on Windows" in Linked devices.
// (Not the browser's own User-Agent: Supabase refuses a secret key on
// requests that look like they come from a browser.)
const forwardedFor = (req) => ({
  "Sb-Forwarded-For": clientIp(req),
  "User-Agent": deviceUserAgent(req.get("user-agent")),
});

function authClient(req) {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: forwardedFor(req) },
  });
}

// Where reset emails send people back to. Only an origin we already trust for
// CORS, so a request can't point the link at another site.
const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
function siteOrigin(req) {
  const origin = req.get("origin");
  if (origin && allowedOrigins.includes(origin)) return origin;
  if (origin && process.env.NODE_ENV !== "production" && /^http:\/\/localhost:51[78]\d$/.test(origin)) {
    return origin;
  }
  return (
    process.env.SITE_URL ||
    (process.env.NODE_ENV === "production" ? "https://aifagenlabs.com" : allowedOrigins[0])
  );
}

// Only what the frontend needs from a session.
function publicSession(session) {
  if (!session) return null;
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
    user: publicUser(session.user),
  };
}
function publicUser(user) {
  if (!user) return null;
  return { id: user.id, email: user.email, user_metadata: user.user_metadata || {} };
}

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const normEmail = (v) => str(v, 254).toLowerCase();

// Supabase's own messages are already user-facing ("Invalid login
// credentials", "User already registered", rate limits) and the frontend maps
// them to friendlier copy, so pass them through with a matching status.
function fail(res, error, fallback) {
  const status = error?.status && error.status >= 400 && error.status < 500 ? error.status : 400;
  // A database failure inside Supabase Auth comes back as an empty or "{}"
  // message, or "Database error …" — none of it means anything to a user.
  const msg = String(error?.message || "").trim();
  const useless = !msg || msg === "{}" || /database error/i.test(msg);
  if (useless) console.error("Auth error:", error);
  return res.status(status).json({ success: false, message: useless ? fallback : msg });
}

// ---------------------------------------------------------------------------
// Email verification codes
// ---------------------------------------------------------------------------

// The auth account for an email: through its customer profile first, then the
// auth users list (accounts without a profile).
async function findUserByEmail(email) {
  const { data: profile } = await supabase.from("profiles").select("id").eq("email", email).maybeSingle();
  if (profile) {
    const { data } = await supabase.auth.admin.getUserById(profile.id);
    if (data?.user) return data.user;
  }
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) return null;
    const hit = data.users.find((u) => (u.email || "").toLowerCase() === email);
    if (hit) return hit;
    if (data.users.length < 200) return null;
  }
  return null;
}

// Emails a fresh code unless one went out in the last 30 seconds.
// Returns { sent, wait } — wait = seconds until another code may be sent.
async function sendCode(user) {
  const wait = waitBeforeResend(user.app_metadata?.email_code);
  if (wait) return { sent: false, wait };
  const code = newCode();
  const record = codeRecord(user.id, code);
  const { error } = await supabase.auth.admin.updateUserById(user.id, { app_metadata: { email_code: record } });
  if (error) {
    console.error("Saving the verification code failed", error.message);
    return { sent: false, wait: 0, failed: true };
  }
  const result = await sendEmail({ to: user.email, ...verificationEmail(code) });
  return result.ok ? { sent: true, wait: 30 } : { sent: false, wait: 0, failed: true };
}

// Checks the password without letting an unconfirmed account in.
// "ok" | "wrong" — and closes any session Supabase hands back (it does when
// "Confirm email" is off in the dashboard).
async function passwordMatches(req, email, password) {
  const { data, error } = await authClient(req).auth.signInWithPassword({ email, password });
  if (data?.session) {
    await supabase.auth.admin.signOut(data.session.access_token, "local").catch(() => {});
    return "ok";
  }
  return error?.code === "email_not_confirmed" || /email not confirmed/i.test(error?.message || "") ? "ok" : "wrong";
}

const NOT_CONFIRMED = (extra) => ({
  success: false,
  code: "EMAIL_NOT_CONFIRMED",
  message: "Please verify your email first — enter the 6-digit code we emailed you.",
  ...extra,
});

router.post("/signup", async (req, res) => {
  const email = normEmail(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const d = req.body?.data || {};
  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: "Enter a valid email address." });
  }

  if (password.length < 8) {
    return res.status(400).json({ success: false, message: "Password must be at least 8 characters." });
  }

  // Required here, not just on the form: an account with no name or area gets
  // them from its first resume, which would skip the resume ownership checks.
  const firstName = str(d.first_name, 60);
  const lastName = str(d.last_name, 60);
  const area = str(d.area_of_interest, 40);
  if (!firstName || !lastName) {
    return res.status(400).json({ success: false, message: "Enter your first and last name." });
  }
  if (!validArea(area)) {
    return res.status(400).json({ success: false, message: "Choose an area of interest from the list." });
  }
  // Self sign-up is US only. (Admins can add accounts with Indian numbers
  // from the admin page.)
  const mobile = toUsE164(d.mobile);
  if (!mobile) {
    return res.status(400).json({ success: false, message: "Enter a US mobile number, e.g. (555) 234-5678." });
  }

  // An email that already has an account. A confirmed one is taken. One that
  // was never confirmed is replaced by this sign-up: whoever made it never
  // proved they own the email, and this person still has to.
  const existing = await findUserByEmail(email);
  if (existing && (existing.email_confirmed_at || existing.user_metadata?.account_type === "staff")) {
    return res.status(409).json({
      success: false,
      code: "EMAIL_TAKEN",
      message: "An account with this email already exists. Log in, or use Forgot password if you don't remember the password.",
    });
  }

  // One account per mobile number (the database enforces it too, but its
  // error reaches us as "{}").
  const { data: taken } = await supabase.from("profiles").select("id").eq("mobile", mobile).limit(2);
  if ((taken || []).some((p) => p.id !== existing?.id)) {
    return res.status(409).json({
      success: false,
      message: `This mobile number is already registered. Log in instead, or contact ${SUPPORT_EMAIL}.`,
    });
  }

  if (existing) {
    const { error } = await supabase.auth.admin.deleteUser(existing.id);
    if (error) return fail(res, error, "Could not create the account.");
  }

  // Created through the admin API so Supabase sends no email of its own.
  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: false,
    user_metadata: {
      first_name: firstName,
      last_name: lastName,
      full_name: `${firstName} ${lastName}`.trim(),
      mobile,
      area_of_interest: area,
    },
  });
  if (error) {
    if (error.code === "email_exists" || /already been registered/i.test(error.message || "")) {
      return res.status(409).json({ success: false, code: "EMAIL_TAKEN", message: "An account with this email already exists. Log in instead." });
    }
    return fail(res, error, "Could not create the account.");
  }

  const sent = await sendCode(data.user);
  return res.json({ success: true, verify: true, email, emailSent: sent.sent, wait: sent.wait });
});

// POST /verify/send { email } — email a new code. The reply is the same
// whether or not the email has an account waiting to be verified.
router.post("/verify/send", async (req, res) => {
  const email = normEmail(req.body?.email);
  if (!email) return res.status(400).json({ success: false, message: "Email is required." });
  const user = await findUserByEmail(email);
  if (!user || user.email_confirmed_at) return res.json({ success: true, wait: 30 });
  const r = await sendCode(user);
  if (r.failed) {
    return res.status(502).json({ success: false, message: "We couldn't send the email just now. Please try again in a minute." });
  }
  return res.json({ success: true, wait: r.wait });
});

// POST /verify { email, password, code } — confirms the email and signs in.
// The password is asked for too, so a code on its own never opens an account.
router.post("/verify", async (req, res) => {
  const email = normEmail(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const code = String(req.body?.code || "").replace(/\D/g, "");
  if (!email || !password || code.length !== 6) {
    return res.status(400).json({ success: false, message: "Enter the 6-digit code from the email." });
  }
  const wrongCode = { success: false, code: "WRONG_CODE", message: "That code isn't right. Check the latest email and try again." };

  const user = await findUserByEmail(email);
  if (!user) return res.status(400).json(wrongCode);

  if ((await passwordMatches(req, email, password)) !== "ok") {
    return res.status(400).json({ success: false, code: "WRONG_PASSWORD", message: "That password doesn't match this account." });
  }

  if (!user.email_confirmed_at) {
    const record = user.app_metadata?.email_code;
    const result = checkCode(record, user.id, code);
    if (result === "none" || result === "expired") {
      return res.status(400).json({ success: false, code: "CODE_EXPIRED", message: "That code has expired. Send a new one." });
    }
    if (result === "locked") {
      return res.status(400).json({ success: false, code: "CODE_EXPIRED", message: "Too many wrong tries. Send a new code." });
    }
    if (result === "wrong") {
      const tries = (record.tries || 0) + 1;
      await supabase.auth.admin.updateUserById(user.id, { app_metadata: { email_code: { ...record, tries } } });
      if (tries >= MAX_TRIES) {
        return res.status(400).json({ success: false, code: "CODE_EXPIRED", message: "Too many wrong tries. Send a new code." });
      }
      return res.status(400).json(wrongCode);
    }
    const { error } = await supabase.auth.admin.updateUserById(user.id, {
      email_confirm: true,
      app_metadata: { email_code: null },
    });
    if (error) return fail(res, error, "Could not verify the email. Please try again.");
  }

  const { data, error } = await authClient(req).auth.signInWithPassword({ email, password });
  if (error || !data?.session) return fail(res, error, "Your email is verified. Please log in.");
  return res.json({ success: true, session: publicSession(data.session) });
});

// Public settings the sign-in forms need: the Turnstile site key (null while
// the check is off). The site key is public by design; the secret never leaves
// the server.
router.get("/config", (req, res) => {
  res.json({ success: true, turnstileSiteKey: turnstileSiteKey() });
});

router.post("/login", async (req, res) => {
  const email = normEmail(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required." });
  }
  const { data, error } = await authClient(req).auth.signInWithPassword({ email, password });
  const unconfirmed =
    error?.code === "email_not_confirmed" ||
    /email not confirmed/i.test(error?.message || "") ||
    (data?.session && !data.session.user?.email_confirmed_at);
  if (unconfirmed) {
    // The password was right; the email still needs its code. Send one now so
    // the person can carry on straight away.
    if (data?.session) await supabase.auth.admin.signOut(data.session.access_token, "local").catch(() => {});
    const user = data?.session?.user?.id
      ? (await supabase.auth.admin.getUserById(data.session.user.id)).data?.user
      : await findUserByEmail(email);
    const sent = user ? await sendCode(user) : { sent: false, wait: 0 };
    return res.status(403).json(NOT_CONFIRMED({ email, emailSent: sent.sent, wait: sent.wait }));
  }
  if (error) return fail(res, error, "Could not log in.");
  return res.json({ success: true, session: publicSession(data.session) });
});

router.post("/refresh", async (req, res) => {
  const refresh_token = str(req.body?.refresh_token, 500);
  if (!refresh_token) return res.status(400).json({ success: false, message: "Missing refresh token." });
  const { data, error } = await authClient(req).auth.refreshSession({ refresh_token });
  if (error || !data.session) {
    return res.status(401).json({ success: false, message: "Session expired. Please log in again." });
  }
  return res.json({ success: true, session: publicSession(data.session) });
});

// Password reset: the link is generated here and emailed through Resend.
// The reply is the same whether or not the email has an account.
router.post("/forgot", async (req, res) => {
  const email = normEmail(req.body?.email);
  if (!email) return res.status(400).json({ success: false, message: "Email is required." });
  const { data, error } = await supabase.auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo: `${siteOrigin(req)}/?recovery=1` },
  });
  const link = data?.properties?.action_link;
  if (error || !link) {
    if (error && !/not found/i.test(error.message || "")) console.error("Reset link failed", error.message);
    return res.json({ success: true });
  }
  const sent = await sendEmail({ to: email, ...resetEmail(link) });
  if (!sent.ok) {
    return res.status(502).json({ success: false, message: "We couldn't send the email just now. Please try again in a minute." });
  }
  return res.json({ success: true });
});


// The signed-in user (used after an email link hands the browser its tokens).
router.get("/user", requireAuth, (req, res) => {
  res.json({ success: true, user: publicUser(req.user) });
});

// Signed in through an emailed link (password reset, sign-up confirmation)
// within the last hour: the person has just proved they own the email, and a
// reset has no old password to ask for.
const EMAIL_LINK_METHODS = ["recovery", "otp", "magiclink", "email/signup", "invite"];
function viaEmailLink(req) {
  const amr = tokenClaims(req).amr;
  const hourAgo = Date.now() / 1000 - 3600;
  return Array.isArray(amr) && amr.some((a) => EMAIL_LINK_METHODS.includes(a?.method) && a.timestamp > hourAgo);
}

// Changing the password needs the current one (so a stolen session can't
// lock the owner out), except right after a reset link. Supabase signs out
// every session on a password change, this one included, so this device is
// signed straight back in and gets a fresh session; other devices stay out.
router.post("/password", requireAuth, passwordChangeLimiter, async (req, res) => {
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const current = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  if (password.length < 8) {
    return res.status(400).json({ success: false, message: "Password must be at least 8 characters." });
  }
  if (!viaEmailLink(req)) {
    if (!current) {
      return res.status(400).json({ success: false, code: "CURRENT_PASSWORD_REQUIRED", message: "Enter your current password." });
    }
    const check = await authClient(req).auth.signInWithPassword({ email: req.user.email, password: current });
    if (check.error || !check.data?.session) {
      return res.status(400).json({ success: false, code: "WRONG_PASSWORD", message: "Your current password isn't right." });
    }
    // The check opened a session of its own; close it.
    await supabase.auth.admin.signOut(check.data.session.access_token, "local").catch(() => {});
  }
  const { error } = await supabase.auth.admin.updateUserById(req.user.id, { password });
  if (error) return fail(res, error, "Could not update the password.");
  const fresh = await authClient(req).auth.signInWithPassword({ email: req.user.email, password });
  if (fresh.error) console.error("Sign-in after password change failed", fresh.error.message);
  return res.json({ success: true, session: publicSession(fresh.data?.session) });
});

// ---------------------------------------------------------------------------
// Linked devices: see where you're signed in and sign devices out.
// ---------------------------------------------------------------------------
const isUuid = (v) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);

// GET /sessions — your signed-in devices.
router.get("/sessions", requireAuth, async (req, res) => {
  try {
    return res.json({ success: true, sessions: await listSessions(req.user.id, tokenClaims(req).session_id) });
  } catch (e) {
    console.error("List sessions failed", e.message);
    return res.status(500).json({ success: false, message: "Could not load your devices." });
  }
});

// DELETE /sessions/:id — sign one device out (your own sessions only).
router.delete("/sessions/:id", requireAuth, async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ success: false, message: "Device not found." });
  try {
    const ended = await endSessions(req.user.id, { only: req.params.id });
    if (!ended) return res.status(404).json({ success: false, message: "Device not found." });
    return res.json({ success: true, current: req.params.id === tokenClaims(req).session_id });
  } catch (e) {
    console.error("End session failed", e.message);
    return res.status(500).json({ success: false, message: "Could not sign that device out." });
  }
});

// POST /sessions/sign-out-others — every device except this one.
router.post("/sessions/sign-out-others", requireAuth, async (req, res) => {
  const keep = tokenClaims(req).session_id;
  if (!isUuid(keep)) return res.status(400).json({ success: false, message: "Sign in again, then try this." });
  try {
    return res.json({ success: true, ended: await endSessions(req.user.id, { keep }) });
  } catch (e) {
    console.error("End sessions failed", e.message);
    return res.status(500).json({ success: false, message: "Could not sign your other devices out." });
  }
});

router.post("/logout", requireAuth, async (req, res) => {
  const token = req.get("authorization").split(" ")[1];
  // Revokes the refresh token server-side; the browser drops its copy anyway.
  const { error } = await supabase.auth.admin.signOut(token, "local");
  if (error) console.error("Sign-out failed", error.message);
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Two-step sign-in with an authenticator app (TOTP), required for admin pages
// (middleware/requireAdmin.js). Supabase Auth creates the secret, checks the
// codes and upgrades the session to "aal2"; these calls act as the signed-in
// user. If an admin loses their phone, remove their factor in the Supabase
// dashboard (Authentication → Users → the user → MFA) and they set it up again.
// ---------------------------------------------------------------------------
async function gotrue(req, path, method, body) {
  const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/${path}`, {
    method,
    headers: {
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${bearer(req)}`,
      "Content-Type": "application/json",
      ...forwardedFor(req),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
const bearer = (req) => req.get("authorization").split(" ")[1];

// Whether this session has passed the second step, and the user's set-up apps.
router.get("/mfa", requireAuth, (req, res) => {
  const verified = (req.user.factors || []).filter((f) => f.status === "verified" && f.factor_type === "totp");
  return res.json({
    success: true,
    aal: assuranceLevel(req),
    factors: verified.map((f) => ({ id: f.id, name: f.friendly_name || "Authenticator app" })),
  });
});

// Start setting up an authenticator app: returns the QR code to scan. Clears
// any half-finished set-up first. Only for users with no app set up yet —
// replacing one goes through the dashboard (see above).
router.post("/mfa/enroll", requireAuth, async (req, res) => {
  const factors = req.user.factors || [];
  if (factors.some((f) => f.status === "verified")) {
    return res.status(409).json({ success: false, message: "An authenticator app is already set up for this account." });
  }
  for (const f of factors) await gotrue(req, `factors/${f.id}`, "DELETE");

  const r = await gotrue(req, "factors", "POST", {
    factor_type: "totp",
    // Names must be unique per user; two set-ups started together would clash.
    friendly_name: `Authenticator ${new Date().toISOString().slice(0, 10)} ${Math.random().toString(36).slice(2, 6)}`,
    issuer: "AIFAGen Admin",
  });
  if (!r.ok || !r.data?.totp) {
    console.error("MFA enroll failed", r.status, r.data?.msg || r.data?.message || r.data?.error_code);
    return res.status(502).json({ success: false, message: "Could not start two-step set-up. Please try again." });
  }
  // Supabase returns the QR code as raw SVG markup; send it as an image URL
  // the browser can show directly.
  const qr = String(r.data.totp.qr_code || "");
  return res.json({
    success: true,
    factorId: r.data.id,
    qrCode: qr.startsWith("data:") ? qr : `data:image/svg+xml;base64,${Buffer.from(qr).toString("base64")}`,
    secret: r.data.totp.secret,
  });
});

// Check a 6-digit code. On success the session is upgraded to aal2 and the
// new session is returned (the browser swaps it in).
router.post("/mfa/verify", requireAuth, mfaAccountLimiter, async (req, res) => {
  const factorId = typeof req.body?.factorId === "string" ? req.body.factorId : "";
  const code = String(req.body?.code || "").replace(/\D/g, "");
  if (!/^[0-9a-f-]{36}$/i.test(factorId) || code.length !== 6) {
    return res.status(400).json({ success: false, message: "Enter the 6-digit code from your authenticator app." });
  }
  const ch = await gotrue(req, `factors/${factorId}/challenge`, "POST", {});
  if (!ch.ok || !ch.data?.id) {
    return res.status(400).json({ success: false, message: "Could not check the code. Please try again." });
  }
  const v = await gotrue(req, `factors/${factorId}/verify`, "POST", { challenge_id: ch.data.id, code });
  if (!v.ok || !v.data?.access_token) {
    return res.status(400).json({ success: false, message: "That code didn't match. Check the time on your phone and try the newest code." });
  }
  return res.json({ success: true, session: publicSession(v.data) });
});

export default router;
