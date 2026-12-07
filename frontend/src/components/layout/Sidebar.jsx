import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { NAV } from "../../data/nav";
import HelpPanel from "./HelpPanel";

/* Port of the "AIFAGen v3" app sidebar. The spec drops icons in favour of a
   status dot per item, an active state that inverts to the ink pill, and a
   mono count on the right. Static properties are inline; hover, and the
   below-1024px slide-over behaviour, live in styles/app.css.

   The account block at the bottom came from the spec's topbar. That bar was
   removed — once search moved onto the pages that own it, the only things
   left were this menu and a decorative bell, which did not justify 74px of
   permanent vertical space on every screen.

   It's a direct link to Settings rather than its own dropdown: account
   details, plan and log out already live on that screen, and "Settings" is
   no longer a separate sidebar entry — this button replaces it (see NAV in
   data/nav.js). The plan summary that used to sit above this button
   is also gone; it doesn't need to be visible on every single screen.

   2026-11-25: matches the home page — flat paper, serif wordmark, ink text.
   The gradient pills, glow and tricolour bar read as a generic template;
   the active item is now a soft tint with a small accent marker. */

const C = {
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

export default function Sidebar({ open, setOpen, exit, plan, profile, counts = {} }) {
  const navigate = useNavigate();
  const location = useLocation();

  const [helpOpen, setHelpOpen] = useState(false);
  // One marker for the current page that glides between items.
  const navRef = useRef(null);
  const [marker, setMarker] = useState(null);
  const [markerReady, setMarkerReady] = useState(false);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const btn = nav?.querySelector('[data-active-nav="1"]');
    if (!btn) return setMarker(null);
    setMarker({ top: btn.offsetTop + (btn.offsetHeight - 18) / 2, h: 18 });
  }, [location.pathname]);
  // Appear in place on first paint; glide only on later page changes.
  useEffect(() => {
    if (!marker || markerReady) return undefined;
    const id = requestAnimationFrame(() => setMarkerReady(true));
    return () => cancelAnimationFrame(id);
  }, [marker, markerReady]);

  const initials =
    profile?.full_name
      ?.split(" ")
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";

  return (
    <>
      {open && (
        <div
          className="v3-scrim"
          onClick={() => setOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            background: "rgba(15,23,42,.3)",
            backdropFilter: "blur(2px)",
          }}
        />
      )}

      <aside
        className="v3-sidebar"
        data-open={open ? "1" : "0"}
        style={{
          position: "sticky",
          overflow: "hidden",
          width: 270,
          flexShrink: 0,
          background: "var(--sidebar-a)",
          borderRight: `1px solid ${C.line}`,
          display: "flex",
          flexDirection: "column",
          top: 0,
          height: "100vh",
        }}
      >
        <button
          onClick={exit}
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            gap: 11,
            height: 71,
            padding: "0 22px",
            background: "transparent",
            border: "none",
            borderBottom: `1px solid ${C.lineSoft}`,
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 38,
              height: 38,
              flexShrink: 0,
            }}
          >
            <img
              src="/logo.png"
              alt="AIFAGen"
              className="app-logo"
              style={{ height: 30, width: 30, objectFit: "contain" }}
            />
          </div>
          <span
            style={{
              fontFamily: C.display,
              fontSize: 23,
              fontWeight: 650,
              letterSpacing: "-.02em",
              color: C.ink,
            }}
          >
            AIFAGen
          </span>
        </button>

        <nav
          ref={navRef}
          className="scroll"
          style={{
            position: "relative",
            flex: 1,
            overflowY: "auto",
            padding: "18px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 3,
          }}
        >
          <div
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: C.faint,
              padding: "0 14px 8px",
            }}
          >
            Workspace
          </div>

          <span
            aria-hidden="true"
            className="nav-marker"
            data-ready={markerReady}
            style={{ top: 0, height: marker?.h || 0, opacity: marker ? 1 : 0, transform: `translateY(${marker?.top || 0}px)` }}
          />
          {NAV.map((n) => {
            const active = location.pathname === `/${n.id}`;
            const count = counts[n.id];
            return (
              <button
                key={n.id}
                className="v3-navbtn"
                data-active-nav={active ? "1" : "0"}
                onClick={() => {
                  navigate(`/${n.id}`);
                  setOpen(false);
                }}
                style={{
                  position: "relative",
                  zIndex: 1,
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  width: "100%",
                  padding: "10px 14px",
                  border: "none",
                  borderRadius: 10,
                  background: active ? "var(--surface-3)" : "transparent",
                  color: active ? C.ink : C.body,
                  fontSize: 14.5,
                  fontWeight: active ? 650 : 550,
                  cursor: "pointer",
                }}
              >
                <span
                  style={{
                    width: 3,
                    height: 16,
                    borderRadius: 2,
                    flexShrink: 0,
                    background: "transparent",
                  }}
                />
                <span style={{ flex: 1, textAlign: "left" }}>{n.label}</span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    fontVariantNumeric: "tabular-nums",
                    color: C.faint,
                  }}
                >
                  {count == null || count === 0 ? "" : count}
                </span>
              </button>
            );
          })}

          <div
            style={{ height: 1, background: C.lineSoft, margin: "14px 10px" }}
          />

          <button
            className="v3-softbtn"
            onClick={() => {
              setHelpOpen(true);
              setOpen(false);
            }}
            aria-haspopup="dialog"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              width: "100%",
              padding: "10px 14px",
              background: "transparent",
              border: "none",
              borderRadius: 10,
              fontSize: 14.5,
              fontWeight: 550,
              color: C.muted,
              cursor: "pointer",
            }}
          >
            <span style={{ width: 3, height: 16, flexShrink: 0 }} />
            <span style={{ flex: 1, textAlign: "left" }}>Help &amp; Support</span>
          </button>
        </nav>

        {/* ---------------- ACCOUNT ---------------- */}
        {/* Clicking this goes straight to Settings — the account details and
            plan management already live there, so a dropdown that only ever
            offered "Profile & settings" as one of three options was a step
            most people didn't need. */}
        <div style={{ position: "relative", padding: "0 14px 14px", flexShrink: 0 }}>
          <button
            className="v3-softbtn"
            onClick={() => {
              navigate("/settings");
              setOpen(false);
            }}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 11,
              background: "var(--surface)",
              border: `1px solid ${C.line}`,
              borderRadius: 14,
              padding: 10,
              cursor: "pointer",
              transition: "background .18s, border-color .18s",
            }}
          >
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: "50%",
                background: profile?.avatar_url ? C.page : "var(--inverse)",
                color: "var(--on-inverse)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: C.display,
                fontSize: 13,
                fontWeight: 700,
                flexShrink: 0,
                overflow: "hidden",
              }}
            >
              {profile?.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt=""
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              ) : (
                initials
              )}
            </span>
            <span style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
              <span
                style={{
                  display: "block",
                  fontSize: 13.5,
                  fontWeight: 700,
                  color: C.ink,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {profile?.full_name || "User"}
              </span>
              <span
                style={{
                  display: "block",
                  fontSize: 11.5,
                  color: C.muted,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {profile?.email || ""}
              </span>
            </span>
            <span aria-hidden="true" style={{ flexShrink: 0, fontSize: 15, color: C.faint }}>
              ›
            </span>
          </button>
        </div>
      </aside>

      <HelpPanel
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        profile={profile}
        plan={plan}
      />
    </>
  );
}
