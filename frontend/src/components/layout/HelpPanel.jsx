import { useEffect, useState } from "react";

import { PLAN_LABEL } from "../../utils/plan";
import { SUPPORT_EMAIL, PHONE_HREF } from "../../data/site";
import { openHelpChat, helpChatAvailable } from "../common/HelpChat";

/* Help & Support panel, opened from the sidebar.
 *
 * Built only from things that actually work: the answers describe this
 * product's real behaviour. "Chat with us" opens the support chat
 * (common/HelpChat.jsx), which admins answer from the admin console. The
 * support address is also shown as text with a Copy button, because the
 * mailto: link does nothing on a computer with no mail app set up.
 */

const H = {
  brand: "var(--brand)",
  ink: "var(--ink)",
  page: "var(--surface-2)",
  line: "var(--line)",
  lineSoft: "var(--line-soft)",
  lineMid: "var(--line)",
  body: "var(--ink-2)",
  muted: "var(--ink-2)",
  faint: "var(--ink-3)",
  display: "var(--font-display)",
  mono: "var(--font-mono)",
};

// Answers describe how the product actually behaves today.
const FAQS = [
  {
    q: "How are jobs matched to me?",
    a: "Matching runs off your resume — your skills, titles and years of experience are scored against each role. There is no separate preferences form: to change what you get matched with, upload an updated resume on the Resume screen.",
  },
  {
    q: "How do I track an application?",
    a: "Press “I applied” on any match, or add one by hand on the Applications screen. Nothing is detected automatically, so move a row through interviewing, assessment, offer or closed yourself using its status dropdown.",
  },
  {
    q: "How do I change my plan?",
    a: `Open Billing and choose View plans. The plan you pick applies right away, and its time is added after the time you have left, so paying early never loses days. Plans never renew automatically: to keep going, extend before yours ends or pick a plan again after. Questions about a payment? Email ${SUPPORT_EMAIL}.`,
  },
];

export default function HelpPanel({ open, onClose, profile, plan }) {
  const [openFaq, setOpenFaq] = useState(null);
  const [copied, setCopied] = useState(false);
  // Read when the panel opens; the chat mounts with the signed-in app.
  const chatReady = open && helpChatAvailable();

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the address is selectable text, so a manual copy works.
    }
  }

  // Close on Escape, and stop the page behind from scrolling while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  // Pre-fill the support mail with context the user can see and edit before
  // sending — nothing is transmitted by opening their mail client.
  const mailBody = [
    "",
    "",
    "—",
    "Sent from AIFAGen",
    `Account: ${profile?.email || "unknown"}`,
    `Plan: ${PLAN_LABEL[plan] || plan || "unknown"}`,
  ].join("\n");
  const mailHref = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
    "AIFAGen support request",
  )}&body=${encodeURIComponent(mailBody)}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Help and support"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        background: "rgba(15,23,42,.42)",
        backdropFilter: "blur(3px)",
        WebkitBackdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        animation: "v3FadeIn .18s ease both",
      }}
    >
      <div
        style={{
          // The rounded card clips its own scroll area. Scrolling directly on
          // a rounded, padded box puts the scrollbar out at the padding edge,
          // where it renders past the corner curve and reads as a bar floating
          // outside the panel — hence the separate scroll child below.
          width: "100%",
          maxWidth: 520,
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          background: "var(--surface)",
          borderRadius: 22,
          boxShadow: "0 40px 80px -32px rgba(15,23,42,.5)",
          animation: "riseIn .28s cubic-bezier(.2,.7,.2,1) both",
        }}
      >
      <div style={{ overflowY: "auto", padding: 26 }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontFamily: H.mono,
                fontSize: 12.5,
                fontWeight: 700,
                color: H.faint,
              }}
            >
              Help &amp; Support
            </div>
            <h2
              style={{
                fontFamily: H.display,
                fontSize: 23,
                fontWeight: 700,
                letterSpacing: "-.03em",
                margin: "10px 0 0",
                color: H.ink,
              }}
            >
              How can we help?
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close help"
            className="v3-iconbtn"
            style={{
              background: "var(--surface)",
              border: `1px solid ${H.line}`,
              borderRadius: 10,
              padding: "6px 10px",
              fontSize: 15,
              lineHeight: 1,
              color: H.muted,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>

        {/* ---- FAQs ---- */}
        <div style={{ marginTop: 20 }}>
          {FAQS.map((f, i) => {
            const isOpen = openFaq === i;
            return (
              <div
                key={f.q}
                style={{ borderBottom: `1px solid ${H.lineSoft}` }}
              >
                <button
                  onClick={() => setOpenFaq(isOpen ? null : i)}
                  aria-expanded={isOpen}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    background: "transparent",
                    border: "none",
                    padding: "14px 2px",
                    textAlign: "left",
                    fontSize: 14,
                    fontFamily: "inherit",
                    fontWeight: 700,
                    color: H.ink,
                    cursor: "pointer",
                  }}
                >
                  <span style={{ flex: 1 }}>{f.q}</span>
                  <span
                    aria-hidden="true"
                    style={{
                      flexShrink: 0,
                      fontSize: 15,
                      color: isOpen ? H.brand : H.faint,
                      transition: "transform .2s",
                      transform: isOpen ? "rotate(45deg)" : "none",
                    }}
                  >
                    +
                  </span>
                </button>
                {isOpen && (
                  <p
                    style={{
                      margin: "0 2px 15px",
                      fontSize: 13.5,
                      lineHeight: 1.65,
                      color: H.muted,
                      animation: "expand .28s cubic-bezier(.2,.7,.2,1) both",
                    }}
                  >
                    {f.a}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {/* ---- Contact ---- */}
        <div
          style={{
            marginTop: 22,
            background: "var(--inverse)",
            borderRadius: 17,
            padding: 20,
            color: "var(--on-inverse)",
          }}
        >
          <div
            style={{
              fontFamily: H.mono,
              fontSize: 12.5,
              fontWeight: 700,
              color: H.faint,
            }}
          >
            Still stuck?
          </div>
          <p
            style={{
              margin: "10px 0 0",
              fontSize: 13.5,
              lineHeight: 1.6,
              color: H.faint,
            }}
          >
            {chatReady
              ? "Chat with our team and describe what you were doing when it went wrong. We reply in the chat, usually within a working day."
              : "Mail us and describe what you were doing when it went wrong — that gets to an answer fastest."}
          </p>
          {chatReady && (
            <button
              type="button"
              onClick={() => {
                onClose();
                openHelpChat();
              }}
              className="v3-btn-light"
              style={{
                display: "block",
                width: "100%",
                marginTop: 15,
                background: "var(--brand)",
                border: "none",
                borderRadius: 11,
                padding: 12,
                fontSize: 13.5,
                fontFamily: "inherit",
                fontWeight: 700,
                color: "#fff",
                textAlign: "center",
                cursor: "pointer",
              }}
            >
              Chat with us
            </button>
          )}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginTop: chatReady ? 10 : 15,
              background: "rgba(255,255,255,.08)",
              border: "1px solid rgba(255,255,255,.14)",
              borderRadius: 11,
              padding: "8px 8px 8px 12px",
            }}
          >
            <span
              style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600, overflowWrap: "anywhere", userSelect: "all" }}
            >
              {SUPPORT_EMAIL}
            </span>
            <button
              type="button"
              onClick={copyEmail}
              aria-label="Copy support email address"
              style={{
                flexShrink: 0,
                background: "transparent",
                border: "1px solid rgba(255,255,255,.22)",
                borderRadius: 8,
                padding: "6px 10px",
                fontSize: 12.5,
                fontFamily: "inherit",
                fontWeight: 700,
                color: "var(--on-inverse)",
                cursor: "pointer",
              }}
            >
              {copied ? "Copied ✓" : "Copy"}
            </button>
          </div>
          <a
            href={mailHref}
            className={chatReady ? "v3-btn-outline-light" : "v3-btn-light"}
            style={{
              display: "block",
              width: "100%",
              marginTop: 10,
              background: chatReady ? "transparent" : H.page,
              border: chatReady ? "1px solid rgba(255,255,255,.22)" : "none",
              borderRadius: 11,
              padding: 12,
              fontSize: 13.5,
              fontWeight: 700,
              color: chatReady ? "var(--on-inverse)" : H.ink,
              textAlign: "center",
              textDecoration: "none",
            }}
          >
            Email us
          </a>
          <a
            href={PHONE_HREF}
            className="v3-btn-outline-light"
            style={{
              display: "block",
              width: "100%",
              marginTop: 10,
              background: "transparent",
              border: "1px solid rgba(255,255,255,.22)",
              borderRadius: 11,
              padding: 12,
              fontSize: 13.5,
              fontWeight: 700,
              color: "var(--on-inverse)",
              textAlign: "center",
              textDecoration: "none",
            }}
          >
            Call us
          </a>
        </div>
        </div>
      </div>
    </div>
  );
}
