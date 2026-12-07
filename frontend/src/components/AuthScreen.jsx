import { useEffect, useRef, useState } from "react";
import { signIn, signUp, sendPasswordReset, getAuthConfig, sendVerificationCode, verifyEmail } from "../services/auth";
import { AREAS_OF_INTEREST } from "../utils/areas";
import { SUPPORT_EMAIL } from "../data/site";
import "./landing/landing.css";
import Turnstile from "./common/Turnstile";

/* Log in / sign up / reset. Same look as the home page (landing.css, .lp):
   warm paper, an ink panel, a serif for headings. Static properties are
   inline; hover and focus states live in styles/app.css. */

const C = {
  brand: "var(--lp-accent-ink)",
  ink: "var(--lp-ink)",
  page: "var(--lp-paper)",
  line: "var(--lp-rule)",
  lineMid: "var(--lp-rule)",
  muted: "var(--lp-ink-2)",
  faint: "var(--lp-ink-3)",
  display: "var(--lp-serif)",
};

const fieldLabel = {
  fontSize: 13.5,
  fontWeight: 600,
  color: C.ink,
};

const fieldInput = {
  width: "100%",
  marginTop: 8,
  background: "var(--lp-card)",
  border: `1px solid ${C.lineMid}`,
  borderRadius: 12,
  padding: "14px 15px",
  fontSize: 14.5,
  color: C.ink,
  outline: "none",
  transition: "border-color .2s,box-shadow .2s",
};

function friendlyAuthError(err) {
  const msg = err?.message || "";
  if (/rate limit|too many/i.test(msg))
    return "Too many attempts right now. Please wait a few minutes and try again.";
  if (/invalid login credentials/i.test(msg))
    return "That email and password don't match. Try again or reset your password.";
  if (/email not confirmed/i.test(msg))
    return "Please confirm your email first — check your inbox for the confirmation link.";
  // Supabase's own wording; the API's duplicate-email and duplicate-mobile
  // messages are already written for people and pass through unchanged.
  if (/^user already registered/i.test(msg))
    return "An account with this email already exists. Log in instead.";
  return msg || "Something went wrong. Please try again.";
}

const messageBox = (tone) => ({
  fontSize: 13,
  lineHeight: 1.5,
  color: tone === "ok" ? "#047857" : "var(--rose-ink)",
  background: tone === "ok" ? "rgba(16,185,129,.1)" : "var(--rose-wash)",
  border: `1px solid ${tone === "ok" ? "rgba(16,185,129,.35)" : "rgba(244,63,94,.3)"}`,
  borderRadius: 10,
  padding: "10px 12px",
});

export default function AuthScreen({ onBack }) {
  const [mode, setMode] = useState("login");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [mobile, setMobile] = useState("");
  const [area, setArea] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Cloudflare Turnstile on login and sign-up, when the server has keys set.
  const [siteKey, setSiteKey] = useState(null);
  const [captcha, setCaptcha] = useState("");
  const turnstile = useRef(null);

  // Email verification: after sign-up (or logging in before verifying) the
  // person types the 6-digit code we emailed. wait = seconds until "Resend".
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);

  const isSignup = mode === "signup";
  const isForgot = mode === "forgot";
  const isVerify = mode === "verify";
  const needsCheck = Boolean(siteKey) && !isForgot && !isVerify;

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  function startVerify(info = {}) {
    if (info.email) setEmail(info.email);
    setCode("");
    setWait(info.wait || 0);
    setError("");
    setMode("verify");
    setNotice(
      info.emailSent === false && !info.wait
        ? `We couldn't send the code just now. Press "Send a new code".`
        : "We emailed you a 6-digit code. It can take a minute to arrive — check spam too.",
    );
  }

  async function resendCode() {
    setError("");
    setNotice("");
    try {
      const r = await sendVerificationCode(email.trim());
      setWait(r.wait || 30);
      setNotice("A new code is on its way.");
    } catch (err) {
      setError(friendlyAuthError(err));
    }
  }

  useEffect(() => {
    getAuthConfig().then((c) => setSiteKey(c?.turnstileSiteKey || null));
  }, []);

  function switchMode(next) {
    setError("");
    setNotice("");
    setCaptcha("");
    setMode(next);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setNotice("");
    if (needsCheck && !captcha) {
      setError("Please complete the security check.");
      return;
    }
    try {
      setLoading(true);
      if (isVerify) {
        await verifyEmail(email.trim(), password, code.replace(/\D/g, ""));
      } else if (isForgot) {
        await sendPasswordReset(email.trim());
        setNotice(
          "If an account exists for that email, a reset link is on its way. Check your inbox (and spam).",
        );
      } else if (isSignup) {
        const res = await signUp(email.trim(), password, {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          mobile: `+1${mobile.replace(/\D/g, "").slice(-10)}`,
          areaOfInterest: area,
        }, captcha);
        if (res?.verify) startVerify(res);
      } else {
        await signIn(email.trim(), password, captcha);
      }
    } catch (err) {
      if (err.code === "EMAIL_NOT_CONFIRMED") startVerify(err.data);
      else setError(friendlyAuthError(err));
    } finally {
      setLoading(false);
      // Each token works once: get a fresh one for the next try.
      if (needsCheck) turnstile.current?.reset();
    }
  }

  return (
    <div
      className="font-body lp"
      style={{
        minHeight: "100vh",
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit,minmax(340px,1fr))",
      }}
    >
      {/* ---------------- LEFT PANEL ----------------
          Same look as the home page (landing.css): ink band, serif, plain
          facts. Only true statements; nothing invented about the visitor. */}
      <div
        className="auth-left"
        style={{
          overflow: "hidden",
          background: "var(--lp-band)",
          color: "var(--lp-on-band)",
          padding: "clamp(32px,5vw,64px)",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          minHeight: 340,
        }}
      >
        <button
          onClick={onBack}
          style={{ display: "flex", alignItems: "center", gap: 10, background: "transparent", border: "none", cursor: "pointer", padding: 0, color: "inherit" }}
        >
          <img src="/logo.png" alt="" style={{ height: 34, width: 34, objectFit: "contain", filter: "var(--auth-logo-filter)" }} />
          <span style={{ fontFamily: C.display, fontSize: 24, fontWeight: 650, letterSpacing: "-.02em" }}>AIFAGen Labs</span>
        </button>

        <div style={{ animation: "riseIn .8s cubic-bezier(.2,.7,.2,1) .1s both" }}>
          <div style={{ fontFamily: C.display, fontSize: "clamp(32px,3.6vw,48px)", lineHeight: 1.05, letterSpacing: "-.03em", fontWeight: 560 }}>
            {isVerify ? (
              <>
                One quick check,
                <br />
                <span style={{ fontStyle: "italic", fontWeight: 400, opacity: 0.8 }}>then you're in.</span>
              </>
            ) : isSignup ? (
              <>
                Seven days on us.
                <br />
                <span style={{ fontStyle: "italic", fontWeight: 400, opacity: 0.8 }}>Then pay once.</span>
              </>
            ) : (
              <>
                Good to see you
                <br />
                <span style={{ fontStyle: "italic", fontWeight: 400, opacity: 0.8 }}>again.</span>
              </>
            )}
          </div>
          <p style={{ margin: "20px 0 0", fontSize: 15.5, lineHeight: 1.6, opacity: 0.78, maxWidth: "26em" }}>
            {isVerify
              ? "We emailed you a 6-digit code to make sure the address is yours. It only takes a moment."
              : isSignup
              ? "Try Basic free for 7 days. Upload your resume and see which live openings fit you, and why."
              : "Your matches, saved jobs, applications and resume feedback are where you left them."}
          </p>
          <ul style={{ listStyle: "none", margin: "28px 0 0", padding: 0, maxWidth: "26em" }}>
            {[
              "40,000+ live US openings, refreshed through the day",
              "Matches ranked against your resume, with the reasons shown",
              "Plans are paid once and never renew on their own",
            ].map((t) => (
              <li
                key={t}
                style={{ display: "flex", gap: 12, padding: "11px 0", borderTop: "1px solid color-mix(in srgb, var(--lp-on-band) 18%, transparent)", fontSize: 14.5, lineHeight: 1.5, opacity: 0.9 }}
              >
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }}>
                  <path d="M4.5 10.5l3.5 3.5 7.5-8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                {t}
              </li>
            ))}
          </ul>
        </div>

        <div style={{ fontSize: 13, opacity: 0.6 }}>
          Questions? <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: "inherit", textDecoration: "underline", textUnderlineOffset: 3 }}>{SUPPORT_EMAIL}</a>
        </div>
      </div>

      {/* ---------------- RIGHT PANEL ---------------- */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "clamp(32px,5vw,64px)",
          background: "var(--lp-paper)",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: 400,
            animation: "riseIn .7s cubic-bezier(.2,.7,.2,1) both",
          }}
        >
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="v3-backlink"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                margin: "0 0 22px",
                padding: 0,
                background: "transparent",
                border: "none",
                fontSize: 14,
                fontWeight: 600,
                color: C.faint,
                cursor: "pointer",
                transition: "color .18s",
              }}
            >
              <span aria-hidden="true">←</span> Back to home
            </button>
          )}

          <h1
            style={{
              fontFamily: C.display,
              fontSize: 38,
              lineHeight: 1.06,
              letterSpacing: "-.03em",
              fontWeight: 560,
              margin: 0,
              color: C.ink,
            }}
          >
            {isVerify
              ? "Verify your email"
              : isForgot
              ? "Reset your password"
              : isSignup
                ? "Create your account"
                : "Welcome back"}
          </h1>
          <p style={{ margin: "10px 0 0", fontSize: 14.5, color: C.muted }}>
            {isVerify
              ? `Enter the 6-digit code we sent to ${email}.`
              : isForgot
              ? "Enter your account email and we'll send you a link to set a new password."
              : isSignup
                ? "Your first 7 days of Basic are free."
                : "Log in to pick up where you left off."}
          </p>

          <form
            onSubmit={handleSubmit}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 16,
              marginTop: 32,
            }}
          >
            {isSignup && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 12 }}>
                <label style={{ display: "block" }}>
                  <span style={fieldLabel}>First name</span>
                  <input
                    type="text"
                    required
                    autoComplete="given-name"
                    maxLength={60}
                    placeholder="Jane"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    className="v3-input"
                    style={fieldInput}
                  />
                </label>
                <label style={{ display: "block" }}>
                  <span style={fieldLabel}>Last name</span>
                  <input
                    type="text"
                    required
                    autoComplete="family-name"
                    maxLength={60}
                    placeholder="Doe"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    className="v3-input"
                    style={fieldInput}
                  />
                </label>
              </div>
            )}

            {isSignup && (
              <label style={{ display: "block" }}>
                <span style={fieldLabel}>US mobile number</span>
                {/* US numbers only for self sign-up; admins can add others. */}
                <div style={{ display: "flex", gap: 8 }}>
                  <span
                    aria-hidden="true"
                    style={{ ...fieldInput, width: "auto", flex: "0 0 auto", display: "flex", alignItems: "center", color: "var(--ink-2)" }}
                  >
                    +1
                  </span>
                  <input
                    type="tel"
                    required
                    autoComplete="tel-national"
                    inputMode="tel"
                    maxLength={16}
                    pattern="\(?[2-9]\d{2}\)?[ \-\.]?[2-9]\d{2}[ \-\.]?\d{4}"
                    title="Enter a 10-digit US mobile number, e.g. (555) 234-5678"
                    placeholder="(555) 234-5678"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    className="v3-input"
                    style={{ ...fieldInput, flex: 1 }}
                  />
                </div>
              </label>
            )}

            {isSignup && (
              <label style={{ display: "block" }}>
                <span style={fieldLabel}>Area of interest</span>
                <select
                  required
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  className="v3-input"
                  style={{ ...fieldInput, color: area ? undefined : "var(--ink-3)" }}
                >
                  <option value="" disabled>
                    Select the field you're targeting
                  </option>
                  {AREAS_OF_INTEREST.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {isVerify && (
              <label style={{ display: "block" }}>
                <span style={fieldLabel}>Verification code</span>
                <input
                  type="text"
                  required
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\d{6}"
                  maxLength={6}
                  title="The 6-digit code from the email"
                  placeholder="123456"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="v3-input"
                  style={{ ...fieldInput, fontFamily: C.mono, fontSize: 22, letterSpacing: ".4em" }}
                />
                <span style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 8, fontSize: 12.5 }}>
                  <span style={{ color: C.faint }}>Didn't get it? Check spam.</span>
                  <a
                    href="#"
                    aria-disabled={wait > 0}
                    onClick={(e) => {
                      e.preventDefault();
                      if (wait <= 0) resendCode();
                    }}
                    style={{ fontWeight: 600, color: wait > 0 ? C.faint : C.brand, cursor: wait > 0 ? "default" : "pointer" }}
                  >
                    {wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
                  </a>
                </span>
              </label>
            )}

            {!isVerify && (
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Email</span>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="v3-input"
                style={fieldInput}
              />
            </label>
            )}

            {!isForgot && !isVerify && (
              <label style={{ display: "block" }}>
                <span
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "baseline",
                  }}
                >
                  <span style={fieldLabel}>Password</span>
                  {!isSignup && (
                    <a
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        switchMode("forgot");
                      }}
                      style={{ fontSize: 12.5, fontWeight: 600, color: C.brand }}
                    >
                      Forgot password?
                    </a>
                  )}
                </span>
                <input
                  type="password"
                  required
                  minLength={isSignup ? 8 : undefined}
                  autoComplete={isSignup ? "new-password" : "current-password"}
                  placeholder={isSignup ? "At least 8 characters" : "••••••••"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="v3-input"
                  style={fieldInput}
                />
              </label>
            )}

            {needsCheck && (
              <Turnstile
                key={mode}
                ref={turnstile}
                siteKey={siteKey}
                action={isSignup ? "signup" : "login"}
                onToken={setCaptcha}
              />
            )}

            {error && (
              <div role="alert" style={messageBox("error")}>
                {error}
              </div>
            )}
            {notice && (
              <div role="status" style={messageBox("ok")}>
                {notice}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="lp-btn lp-btn-ink"
              style={{
                width: "100%",
                padding: 15,
                fontSize: 15,
                cursor: loading ? "default" : "pointer",
                opacity: loading ? 0.65 : 1,
              }}
            >
              {loading
                ? "Please wait…"
                : isVerify
                  ? "Verify and continue"
                  : isForgot
                  ? "Send reset link"
                  : isSignup
                    ? "Create account"
                    : "Log in"}
            </button>
          </form>

          <p style={{ margin: "26px 0 0", fontSize: 13.5, color: C.muted }}>
            {isVerify
              ? "Wrong email? "
              : isForgot
              ? "Remembered it? "
              : isSignup
                ? "Already have an account? "
                : "New here? "}
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                switchMode(isVerify ? "signup" : isSignup || isForgot ? "login" : "signup");
              }}
              style={{ fontWeight: 700, color: C.brand }}
            >
              {isVerify ? "Start over" : isSignup || isForgot ? "Log in" : "Create an account"}
            </a>
          </p>

        </div>
      </div>
    </div>
  );
}
