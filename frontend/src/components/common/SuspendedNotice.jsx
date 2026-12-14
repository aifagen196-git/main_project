import { useEffect, useRef, useState } from "react";

import { SUSPENDED_EVENT } from "../../lib/suspension";
import { SUPPORT_EMAIL, PHONE, PHONE_HREF } from "../../data/site";

/* Shown when an admin has suspended this account: on sign-in, or the moment
 * any request from an open tab is refused (lib/suspension.js). The session is
 * already cleared by then, so closing it leaves the visitor signed out. */
export default function SuspendedNotice() {
  const [open, setOpen] = useState(false);
  const closeRef = useRef(null);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(SUSPENDED_EVENT, show);
    return () => window.removeEventListener(SUSPENDED_EVENT, show);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    closeRef.current?.focus();
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const mailHref = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Suspended account")}`;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="suspended-title"
      aria-describedby="suspended-text"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 200,
        background: "rgba(15,23,42,.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 420,
          background: "var(--surface)",
          color: "var(--ink)",
          borderRadius: 18,
          padding: 28,
          boxShadow: "0 30px 70px -25px rgba(15,23,42,.55)",
          textAlign: "center",
        }}
      >
        <div
          aria-hidden="true"
          style={{
            width: 52,
            height: 52,
            margin: "0 auto 16px",
            borderRadius: "50%",
            display: "grid",
            placeItems: "center",
            background: "rgba(225,29,72,.10)",
            color: "#E11D48",
          }}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M5.7 5.7l12.6 12.6" />
          </svg>
        </div>
        <h2 id="suspended-title" style={{ margin: 0, fontSize: 21, fontWeight: 700, letterSpacing: "-.02em" }}>
          Your account is suspended
        </h2>
        <p id="suspended-text" style={{ margin: "10px 0 0", fontSize: 14.5, lineHeight: 1.6, color: "var(--ink-2)" }}>
          Contact AIFAGen for further assistance.
        </p>
        <p style={{ margin: "14px 0 0", fontSize: 14, fontWeight: 600, userSelect: "all", overflowWrap: "anywhere" }}>
          {SUPPORT_EMAIL}
        </p>
        <p style={{ margin: "2px 0 0", fontSize: 13.5, color: "var(--ink-2)" }}>{PHONE}</p>

        <div style={{ display: "grid", gap: 10, marginTop: 22 }}>
          <a
            href={mailHref}
            style={{
              display: "block",
              padding: 12,
              borderRadius: 11,
              background: "var(--brand)",
              color: "#fff",
              fontWeight: 700,
              fontSize: 14,
              textDecoration: "none",
            }}
          >
            Email AIFAGen
          </a>
          <a
            href={PHONE_HREF}
            style={{
              display: "block",
              padding: 12,
              borderRadius: 11,
              border: "1px solid var(--line)",
              color: "var(--ink)",
              fontWeight: 700,
              fontSize: 14,
              textDecoration: "none",
            }}
          >
            Call us
          </a>
          <button
            ref={closeRef}
            type="button"
            onClick={() => setOpen(false)}
            style={{
              padding: 10,
              borderRadius: 11,
              border: "none",
              background: "transparent",
              color: "var(--ink-2)",
              fontWeight: 600,
              fontSize: 13.5,
              cursor: "pointer",
              fontFamily: "inherit",
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
