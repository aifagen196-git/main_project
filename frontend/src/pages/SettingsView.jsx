import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { signOut, updatePassword } from "../services/auth";
import { updateProfile, uploadAvatar, removeAvatar, validateAvatarFile } from "../services/profile";
import { PLAN_LABEL, isPaidPlan, isSubscribed } from "../utils/plan";
import { AREA_LABEL } from "../utils/areas";

const LOCKED_HINT = `To change this, contact support at ${SUPPORT_EMAIL}.`;
import { getPreference, setPreference, resolveTheme } from "../lib/theme";
import { SUPPORT_EMAIL } from "../data/site";

/* Port of the "AIFAGen v3" settings screen, redesigned from the original
 * exact port: an identity strip (avatar, name, email) heads the Profile
 * card instead of a bare "Profile" label over a form, and a Security card
 * fills what used to be dead space under Save changes (password changes go
 * through POST /api/auth/password, see services/auth.js).
 *
 * Two things from the original v3 mockup are still deliberately absent,
 * both because the backing data doesn't exist: the spec's "Match
 * preferences" toggles (remote / relocate / alerts / share) have no columns
 * on `profiles` and no endpoint, and its "Delete account" action has no
 * route — shipping either would mean controls that silently do nothing.
 * The danger-zone treatment is kept and carries log-out, which is real.
 * Restore both once the backend supports them. */

// This page is inline-styled rather than Tailwind, so its tokens point at the
// same CSS variables index.css defines — that way it follows the theme without
// every style object needing a dark branch.
const T = {
  brand: "var(--brand)",
  clay: "#F43F5E",
  ink: "var(--ink)",
  page: "var(--surface-2)",
  surface: "var(--surface)",
  // Cards designed to be dark in the light theme stay dark in the dark
  // theme — flipping them with the surface would invert the intent.
  inverse: "var(--inverse)",
  onInverse: "var(--on-inverse)",

  line: "var(--line)",
  lineSoft: "var(--line-soft)",
  muted: "var(--ink-2)",
  faint: "var(--ink-3)",
  display: "var(--font-display)",
  mono: "var(--font-mono)",
};

export default function SettingsView({ profile, refresh }) {
  const navigate = useNavigate();
  const setView = (view) => navigate(`/${view}`);
  const [form, setForm] = useState({
    headline: profile?.headline || "",
    location: profile?.location || "",
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");

  const fileInputRef = useRef(null);
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url || "");
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarErr, setAvatarErr] = useState("");

  // Device preference, not a profile field — see lib/theme.js.
  const [theme, setTheme] = useState(getPreference);

  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [pwSaving, setPwSaving] = useState(false);
  const [pwSaved, setPwSaved] = useState(false);
  const [pwErr, setPwErr] = useState("");

  const upd = (k, v) => {
    setForm((f) => ({ ...f, [k]: v }));
    setSaved(false);
  };

  async function handleLogout() {
    try {
      await signOut();
    } catch (e) {
      console.error(e);
    }
  }

  async function save() {
    setErr("");
    setSaving(true);
    try {
      await updateProfile(profile.id, form);
      setSaved(true);
    } catch (e) {
      setErr(e.message || "Could not save changes.");
    }
    setSaving(false);
  }

  async function handleAvatarChange(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;

    setAvatarErr("");
    try {
      validateAvatarFile(file);
    } catch (err) {
      setAvatarErr(err.message);
      return;
    }

    setAvatarBusy(true);
    try {
      const updated = await uploadAvatar(file);
      setAvatarUrl(updated.avatar_url || "");
      await refresh?.();
    } catch (err) {
      setAvatarErr(err.message || "Could not upload photo.");
    }
    setAvatarBusy(false);
  }

  async function handleRemoveAvatar() {
    setAvatarErr("");
    setAvatarBusy(true);
    try {
      const updated = await removeAvatar();
      setAvatarUrl(updated.avatar_url || "");
      await refresh?.();
    } catch (err) {
      setAvatarErr(err.message || "Could not remove photo.");
    }
    setAvatarBusy(false);
  }

  async function savePassword() {
    setPwErr("");
    setPwSaved(false);
    if (pw.next.length < 8) {
      setPwErr("Password must be at least 8 characters.");
      return;
    }
    if (pw.next !== pw.confirm) {
      setPwErr("Passwords don't match.");
      return;
    }
    setPwSaving(true);
    try {
      await updatePassword(pw.next, pw.current);
      setPwSaved(true);
      setPw({ current: "", next: "", confirm: "" });
    } catch (e) {
      setPwErr(e.message || "Could not update password.");
    }
    setPwSaving(false);
  }

  const initials =
    profile?.full_name
      ?.split(" ")
      .map((word) => word[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";

  const plan = profile?.plan || "none";
  const trialing = profile?.subscription_status === "trialing" && isSubscribed(profile);
  const paid = !trialing && (isPaidPlan(plan) || isSubscribed(profile));
  const trialEnds = trialing
    ? new Date(profile.current_period_end).toLocaleDateString("en-US", { month: "long", day: "numeric" })
    : null;

  const fieldLabel = {
    fontFamily: T.mono,
    fontSize: 12.5,
    fontWeight: 700,
    color: T.faint,
  };

  const fieldInput = {
    width: "100%",
    marginTop: 8,
    background: T.page,
    border: `1px solid ${T.line}`,
    borderRadius: 11,
    padding: "12px 13px",
    fontSize: 14,
    color: T.ink,
    outline: "none",
    transition: "background .2s,border-color .2s",
  };

  const h2Style = {
    fontFamily: T.display,
    fontSize: 19,
    fontWeight: 700,
    letterSpacing: "-.02em",
    margin: 0,
    color: T.ink,
  };

  return (
    <div>
      {/* ---------------- HEADER ---------------- */}
      <div style={{ animation: "riseIn .6s cubic-bezier(.2,.7,.2,1) both" }}>
        <div
          style={{
            fontFamily: T.mono,
            fontSize: 12.5,
            fontWeight: 700,
            color: T.faint,
          }}
        >
          Settings
        </div>
        <h1
          style={{
            fontFamily: T.display,
            fontSize: "clamp(28px,3.4vw,40px)",
            lineHeight: 1.04,
            letterSpacing: "-.035em",
            fontWeight: 700,
            margin: "12px 0 0",
            color: T.ink,
          }}
        >
          Your account
        </h1>
        <p style={{ margin: "9px 0 0", fontSize: 15, color: T.muted }}>
          Your details, work authorization, password and theme. Job matches
          come from your resume — upload a new one on the Resume screen to
          change them.
        </p>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))",
          gap: 16,
          marginTop: 26,
        }}
      >
        {/* ---------------- PROFILE + SECURITY (wide column) ---------------- */}
        <div
          data-r="wide"
          className="v3-settings-wide"
          style={{
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
        <div
          style={{
            minWidth: 0,
            background: T.surface,
            border: `1px solid ${T.line}`,
            borderRadius: 20,
            padding: 26,
            boxShadow: "0 1px 2px rgba(15,23,42,.04)",
            animation: "riseIn .6s cubic-bezier(.2,.7,.2,1) .08s both",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleAvatarChange}
              style={{ display: "none" }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={avatarBusy}
              aria-label={avatarUrl ? "Change profile photo" : "Add profile photo"}
              title={avatarUrl ? "Change profile photo" : "Add profile photo"}
              style={{
                position: "relative",
                width: 104,
                height: 104,
                borderRadius: "50%",
                background: avatarUrl ? T.page : T.inverse,
                color: T.onInverse,
                border: "none",
                padding: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: T.display,
                fontSize: 32,
                fontWeight: 700,
                flexShrink: 0,
                overflow: "hidden",
                cursor: avatarBusy ? "default" : "pointer",
                opacity: avatarBusy ? 0.6 : 1,
              }}
            >
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt=""
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              ) : (
                initials
              )}
              {/* Camera badge — signals the circle is clickable to add/change a photo. */}
              <span
                style={{
                  position: "absolute",
                  right: 0,
                  bottom: 0,
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: T.inverse,
                  border:`2.5px solid var(--surface)`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 8a2 2 0 0 1 2-2h1.2a1 1 0 0 0 .83-.45l.94-1.4A1 1 0 0 1 9.8 3.5h4.4a1 1 0 0 1 .83.45l.94 1.4a1 1 0 0 0 .83.45H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"
                    stroke="#fff"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  />
                  <circle cx="12" cy="12.5" r="3.1" stroke="#fff" strokeWidth="1.6" />
                </svg>
              </span>
            </button>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontFamily: T.display,
                  fontSize: 21,
                  fontWeight: 700,
                  letterSpacing: "-.02em",
                  color: T.ink,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {profile?.full_name || "Your account"}
              </div>
              <div
                style={{
                  marginTop: 3,
                  fontSize: 14,
                  color: T.muted,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {profile?.email || ""}
              </div>
              {avatarUrl && !avatarBusy && (
                <button
                  onClick={handleRemoveAvatar}
                  style={{
                    marginTop: 8,
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    fontSize: 12,
                    fontWeight: 700,
                    color: T.clay,
                    cursor: "pointer",
                  }}
                >
                  Remove photo
                </button>
              )}
              {avatarBusy && (
                <span style={{ display: "block", marginTop: 4, fontSize: 12, color: T.muted }}>
                  Saving…
                </span>
              )}
            </div>
          </div>
          {avatarErr && (
            <div style={{ marginTop: 10, fontSize: 12.5, color: T.clay }}>{avatarErr}</div>
          )}

          <div style={{ height: 1, background: T.lineSoft, margin: "22px 0" }} />

          <h2 style={h2Style}>Profile</h2>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit,minmax(210px,1fr))",
              gap: 16,
              marginTop: 20,
            }}
          >
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Full name</span>
              {/* Locked: resume uploads are checked against this name. */}
              <input
                value={profile?.full_name || "Not set"}
                readOnly
                title={LOCKED_HINT}
                className="v3-field"
                style={{ ...fieldInput, color: T.muted, cursor: "not-allowed" }}
              />
            </label>
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Headline</span>
              <input
                value={form.headline}
                onChange={(e) => upd("headline", e.target.value)}
                placeholder="Senior Product Designer"
                className="v3-field"
                style={fieldInput}
              />
            </label>
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Location</span>
              <input
                value={form.location}
                onChange={(e) => upd("location", e.target.value)}
                placeholder="Hyderabad, India"
                className="v3-field"
                style={fieldInput}
              />
            </label>
            {/* Set at sign-up; only an admin can change these. */}
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Mobile number</span>
              <input
                value={profile?.mobile || "Not set"}
                readOnly
                title={LOCKED_HINT}
                className="v3-field"
                style={{ ...fieldInput, color: T.muted, cursor: "not-allowed" }}
              />
            </label>
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Area of interest</span>
              <input
                value={AREA_LABEL[profile?.area_of_interest] || "Not set"}
                readOnly
                title={LOCKED_HINT}
                className="v3-field"
                style={{ ...fieldInput, color: T.muted, cursor: "not-allowed" }}
              />
            </label>
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Email</span>
              <input
                value={profile?.email || ""}
                readOnly
                title="Your email is managed by your login and can't be changed here."
                className="v3-field"
                style={{ ...fieldInput, color: T.muted, cursor: "not-allowed" }}
              />
            </label>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 12,
              marginTop: 22,
            }}
          >
            <button
              onClick={save}
              disabled={saving}
              className="v3-btn-dark"
              style={{
                background: T.inverse,
                border: "none",
                borderRadius: 11,
                padding: "12px 20px",
                fontSize: 13.5,
                fontWeight: 700,
                color: T.onInverse,
                cursor: saving ? "default" : "pointer",
                opacity: saving ? 0.65 : 1,
              }}
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
            {saved && (
              <span style={{ fontSize: 13, fontWeight: 700, color: T.brand }}>
                Saved ✓
              </span>
            )}
            {err && (
              <span style={{ fontSize: 13, color: T.clay }}>{err}</span>
            )}
          </div>
        </div>

        <WorkStatusCard profile={profile} refresh={refresh} h2Style={h2Style} />

        {/* ---------------- SECURITY ---------------- */}
        <div
          style={{
            minWidth: 0,
            background: T.surface,
            border: `1px solid ${T.line}`,
            borderRadius: 20,
            padding: 26,
            boxShadow: "0 1px 2px rgba(15,23,42,.04)",
            animation: "riseIn .6s cubic-bezier(.2,.7,.2,1) .12s both",
          }}
        >
          <h2 style={h2Style}>Security</h2>
          <p style={{ margin: "6px 0 0", fontSize: 13.5, color: T.muted }}>
            Choose a new password for your account. Changing it signs you out
            on every other device.
          </p>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit,minmax(210px,1fr))",
              gap: 16,
              marginTop: 20,
            }}
          >
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Current password</span>
              <input
                type="password"
                autoComplete="current-password"
                value={pw.current}
                onChange={(e) => {
                  setPw((p) => ({ ...p, current: e.target.value }));
                  setPwSaved(false);
                }}
                className="v3-field"
                style={fieldInput}
              />
            </label>
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>New password</span>
              <input
                type="password"
                autoComplete="new-password"
                value={pw.next}
                onChange={(e) => {
                  setPw((p) => ({ ...p, next: e.target.value }));
                  setPwSaved(false);
                }}
                placeholder="At least 8 characters"
                className="v3-field"
                style={fieldInput}
              />
            </label>
            <label style={{ display: "block" }}>
              <span style={fieldLabel}>Confirm new password</span>
              <input
                type="password"
                autoComplete="new-password"
                value={pw.confirm}
                onChange={(e) => {
                  setPw((p) => ({ ...p, confirm: e.target.value }));
                  setPwSaved(false);
                }}
                className="v3-field"
                style={fieldInput}
              />
            </label>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 12,
              marginTop: 22,
            }}
          >
            <button
              onClick={savePassword}
              disabled={pwSaving || !pw.current || !pw.next || !pw.confirm}
              className="v3-btn-dark"
              style={{
                background: T.inverse,
                border: "none",
                borderRadius: 11,
                padding: "12px 20px",
                fontSize: 13.5,
                fontWeight: 700,
                color: T.onInverse,
                cursor: pwSaving ? "default" : "pointer",
                opacity: pwSaving || !pw.current || !pw.next || !pw.confirm ? 0.65 : 1,
              }}
            >
              {pwSaving ? "Updating…" : "Update password"}
            </button>
            {pwSaved && (
              <span style={{ fontSize: 13, fontWeight: 700, color: T.brand }}>
                Password updated ✓
              </span>
            )}
            {pwErr && (
              <span style={{ fontSize: 13, color: T.clay }}>{pwErr}</span>
            )}
          </div>
        </div>

        {/* ---------------- APPEARANCE ---------------- */}
        <div
          style={{
            minWidth: 0,
            background: T.surface,
            border: `1px solid ${T.line}`,
            borderRadius: 20,
            padding: 26,
            boxShadow: "0 1px 2px rgba(15,23,42,.04)",
            animation: "riseIn .6s cubic-bezier(.2,.7,.2,1) .14s both",
          }}
        >
          <h2 style={h2Style}>Appearance</h2>
          <p style={{ margin: "6px 0 0", fontSize: 13.5, color: T.muted }}>
            Applies to this browser only, so you can keep a different theme on each device.
          </p>

          <div
            role="radiogroup"
            aria-label="Theme"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))",
              gap: 12,
              marginTop: 20,
            }}
          >
            {[
              { id: "light", label: "Light", hint: "Always light" },
              { id: "dark", label: "Dark", hint: "Always dark" },
              { id: "system", label: "System", hint: "Follow your device" },
            ].map((opt) => {
              const on = theme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    setPreference(opt.id);
                    setTheme(opt.id);
                  }}
                  style={{
                    textAlign: "left",
                    cursor: "pointer",
                    background: on ? "var(--brand-wash)" : T.page,
                    border: `1.5px solid ${on ? T.brand : T.line}`,
                    borderRadius: 14,
                    padding: "13px 14px",
                    transition: "background .18s, border-color .18s",
                  }}
                >
                  <ThemeSwatch variant={opt.id} />
                  <div
                    style={{
                      marginTop: 10,
                      fontSize: 13.5,
                      fontWeight: 700,
                      color: on ? T.brand : T.ink,
                    }}
                  >
                    {opt.label}
                  </div>
                  <div style={{ fontSize: 12, color: T.faint, marginTop: 2 }}>{opt.hint}</div>
                </button>
              );
            })}
          </div>

          {theme === "system" && (
            <p style={{ margin: "14px 0 0", fontSize: 12.5, color: T.faint }}>
              Your device is currently set to <strong style={{ color: T.muted }}>{resolveTheme("system")}</strong>.
            </p>
          )}
        </div>
        </div>

        {/* ---------------- RAIL ---------------- */}
        <div
          style={{
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            gap: 16,
            animation: "riseIn .6s cubic-bezier(.2,.7,.2,1) .16s both",
          }}
        >
          <div style={{ background: T.inverse, borderRadius: 20, padding: 26, color: T.onInverse }}>
            <div
              style={{
                fontFamily: T.mono,
                fontSize: 12.5,
                fontWeight: 700,
                color: T.faint,
              }}
            >
              Plan
            </div>
            <div
              style={{
                fontFamily: T.display,
                fontSize: 26,
                fontWeight: 700,
                letterSpacing: "-.03em",
                marginTop: 8,
              }}
            >
              {trialing ? "Free trial" : PLAN_LABEL[plan] ||
                (plan && plan !== "none"
                  ? plan.charAt(0).toUpperCase() + plan.slice(1)
                  : "No plan")}
            </div>
            <p
              style={{
                margin: "10px 0 0",
                fontSize: 13,
                lineHeight: 1.6,
                color: T.faint,
              }}
            >
              {trialing
                ? `Your 7-day free trial (Basic features) runs until ${trialEnds}. Choose a plan any time to keep going.`
                : plan === "premium"
                ? "Your Acceleration Program is active — everything in Basic, plus immigration support, mentor calls and interview training."
                : plan === "basic"
                  ? "Your Basic plan is active. Upgrade to Premium for immigration support, mentor calls and interview training."
                  : paid
                    ? "Your plan is active."
                    : "Choose a plan to unlock matching, resume analysis and application tracking."}
            </p>
            <button
              onClick={() => setView(paid ? "billing" : "pricing")}
              className="v3-btn-light"
              style={{
                width: "100%",
                marginTop: 18,
                background: T.page,
                border: "none",
                borderRadius: 11,
                padding: 12,
                fontSize: 13.5,
                fontWeight: 700,
                color: T.ink,
                cursor: "pointer",
              }}
            >
              {paid ? "Manage billing" : "See plans"}
            </button>
          </div>

          <div
            style={{
              background: T.surface,
              border: `1px solid ${T.line}`,
              borderRadius: 20,
              padding: 26,
              boxShadow: "0 1px 2px rgba(15,23,42,.04)",
            }}
          >
            <div
              style={{
                fontFamily: T.mono,
                fontSize: 12.5,
                fontWeight: 700,
                color: T.faint,
              }}
            >
              Session
            </div>
            <p
              style={{
                margin: "12px 0 0",
                fontSize: 13,
                lineHeight: 1.6,
                color: T.muted,
              }}
            >
              Signing out ends this session on this device. Your resume, matches
              and application history are kept.
            </p>
            <button
              onClick={handleLogout}
              className="v3-dangerzone"
              style={{
                width: "100%",
                marginTop: 16,
                background: T.surface,
                border: "1px solid #FFD3DB",
                borderRadius: 11,
                padding: 12,
                fontSize: 13.5,
                fontWeight: 700,
                color: T.clay,
                cursor: "pointer",
                transition: "background .2s",
              }}
            >
              Log out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const WORK_OPTIONS = [
  { id: "citizen", label: "US citizen", hint: "Can hold a security clearance" },
  { id: "permanent", label: "Green card", hint: "Permanent resident" },
  { id: "authorized", label: "Authorized to work", hint: "No sponsorship needed" },
  { id: "sponsorship", label: "Need sponsorship", hint: "H-1B, OPT, F-1 and similar" },
  { id: "", label: "Not set", hint: "Use what my resume says" },
];

/** Work authorization. Saved on click (profiles.work_status); the matcher uses
 *  it to rank jobs that won't sponsor visas or need a clearance. */
function WorkStatusCard({ profile, refresh, h2Style }) {
  const [value, setValue] = useState(profile?.work_status || "");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");

  async function choose(id) {
    if (busy || id === value) return;
    const prev = value;
    setValue(id);
    setSaved(false);
    setErr("");
    setBusy(true);
    try {
      await updateProfile(profile.id, { work_status: id || null });
      setSaved(true);
      await refresh?.({ quiet: true });
    } catch (e) {
      setValue(prev);
      setErr(e.message || "Could not save.");
    }
    setBusy(false);
  }

  return (
    <div
      style={{
        minWidth: 0,
        background: T.surface,
        border: `1px solid ${T.line}`,
        borderRadius: 20,
        padding: 26,
        boxShadow: "0 1px 2px rgba(15,23,42,.04)",
        animation: "riseIn .6s cubic-bezier(.2,.7,.2,1) .1s both",
      }}
    >
      <h2 style={h2Style}>Work authorization</h2>
      <p style={{ margin: "6px 0 0", fontSize: 13.5, color: T.muted }}>
        Most resumes don't say this, so tell us here. Jobs that won't sponsor a
        visa, or that need a security clearance, are ranked to match.
      </p>

      <div
        role="radiogroup"
        aria-label="Work authorization"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))",
          gap: 10,
          marginTop: 18,
        }}
      >
        {WORK_OPTIONS.map((opt) => {
          const on = value === opt.id;
          return (
            <button
              key={opt.id || "unset"}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={busy}
              onClick={() => choose(opt.id)}
              style={{
                textAlign: "left",
                cursor: busy ? "default" : "pointer",
                background: on ? "var(--brand-wash)" : T.page,
                border: `1.5px solid ${on ? T.brand : T.line}`,
                borderRadius: 14,
                padding: "12px 14px",
                transition: "background .18s, border-color .18s",
              }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 700, color: on ? T.brand : T.ink }}>
                {opt.label}
              </div>
              <div style={{ fontSize: 12, color: T.faint, marginTop: 2 }}>{opt.hint}</div>
            </button>
          );
        })}
      </div>

      <div style={{ minHeight: 18, marginTop: 12, fontSize: 13 }} aria-live="polite">
        {busy && <span style={{ color: T.muted }}>Saving…</span>}
        {!busy && saved && (
          <span style={{ fontWeight: 700, color: T.brand }}>Saved ✓ Your matches will update.</span>
        )}
        {err && <span style={{ color: T.clay }}>{err}</span>}
      </div>
    </div>
  );
}

/** Miniature of what each option looks like — a label alone makes the user
 *  guess. "System" is split down the middle to show it follows the device. */
function ThemeSwatch({ variant }) {
  const light = { page: "var(--surface)", bar: "var(--line)", ink: "#0F172A" };
  const dark = { page: "#15161A", bar: "#2E313A", ink: "var(--surface-2)" };
  const half = (side, c) => (
    <div style={{ flex: 1, background: c.page, padding: 6, display: "flex", flexDirection: "column", gap: 4,
      borderTopLeftRadius: side === "l" ? 8 : 0, borderBottomLeftRadius: side === "l" ? 8 : 0,
      borderTopRightRadius: side === "r" ? 8 : 0, borderBottomRightRadius: side === "r" ? 8 : 0 }}>
      <div style={{ height: 4, width: "70%", borderRadius: 2, background: c.ink, opacity: .85 }} />
      <div style={{ height: 4, width: "45%", borderRadius: 2, background: c.bar }} />
      <div style={{ height: 4, width: "58%", borderRadius: 2, background: c.bar }} />
    </div>
  );
  return (
    <div aria-hidden style={{ display: "flex", height: 44, borderRadius: 8, overflow: "hidden", border: "1px solid var(--line)" }}>
      {variant === "dark" ? half("l", dark) : half("l", light)}
      {variant === "system" ? half("r", dark) : null}
    </div>
  );
}
