import { useEffect, useState } from "react";
import { apiRequest } from "../../services/api";

// News from the AIFAGen team (admin console → Announcements, audience
// "Customers" or "Everyone"). Unread ones show here one at a time, pinned
// first; "Got it" marks one read so it doesn't come back.
export default function AnnouncementBanner() {
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let stop = false;
    apiRequest("/api/announcements")
      .then((r) => !stop && setList((r.announcements || []).filter((a) => !a.read)))
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, []);

  const a = list[0];
  if (!a) return null;

  const dismiss = () => {
    setList((l) => l.slice(1));
    setOpen(false);
    apiRequest("/api/announcements/read", { method: "POST", body: { ids: [a.id] } }).catch(() => {});
  };
  const long = a.body.length > 180;

  return (
    <div
      role="status"
      className="page-enter"
      style={{
        marginBottom: 18,
        background: "var(--surface, #fff)",
        border: "1px solid var(--line, #e6e6ee)",
        borderLeft: "3px solid var(--brand)",
        borderRadius: 13,
        padding: "13px 16px",
        fontSize: 14,
        color: "var(--ink)",
      }}
    >
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <div style={{ fontWeight: 700, marginBottom: 3 }}>
            {a.title}
            {list.length > 1 && (
              <span style={{ fontWeight: 500, fontSize: 12.5, color: "var(--ink-3)", marginLeft: 8 }}>1 of {list.length}</span>
            )}
          </div>
          <div style={{ color: "var(--ink-2)", lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {long && !open ? `${a.body.slice(0, 180).trimEnd()}…` : a.body}
          </div>
          {long && (
            <button
              onClick={() => setOpen((o) => !o)}
              style={{ background: "none", border: 0, padding: 0, marginTop: 4, color: "var(--brand)", fontWeight: 600, cursor: "pointer", fontSize: 13 }}
            >
              {open ? "Show less" : "Read more"}
            </button>
          )}
        </div>
        <button
          onClick={dismiss}
          className="btn-brand"
          style={{ flexShrink: 0, border: 0, borderRadius: 10, padding: "8px 14px", fontWeight: 650, fontSize: 13, cursor: "pointer", color: "#fff" }}
        >
          Got it
        </button>
      </div>
    </div>
  );
}
