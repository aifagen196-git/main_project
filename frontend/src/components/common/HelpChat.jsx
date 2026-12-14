import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircle, X, Paperclip, Send, Loader2 } from "lucide-react";
import { apiRequest, apiUpload } from "../../services/api";

/* Help chat with the AIFAGen support team (backend: /api/support,
 * support.routes.js; admins answer from the admin console). A floating
 * button on every signed-in screen; it polls for replies while open, and
 * checks for unread replies once a minute while closed. */

const OPEN_POLL_MS = 4000;
const CLOSED_POLL_MS = 60000;
const BRAND = "var(--brand)";
const FILE_TYPES = ".png,.jpg,.jpeg,.gif,.webp,.heic,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.rtf,.odt";

const fmtTime = (iso) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
};
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// Lets other screens (the sidebar's Help & Support panel) open this chat.
// Set while the chat is mounted and usable; openHelpChat() returns false
// when it isn't, so the caller can offer something else.
let opener = null;
export function openHelpChat() {
  if (!opener) return false;
  opener();
  return true;
}
export const helpChatAvailable = () => Boolean(opener);

export default function HelpChat({ profile }) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [data, setData] = useState(null); // { conversation, messages, has_more }
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [off, setOff] = useState(false); // the API refused (e.g. unverified): stop polling
  const latest = useRef(0);
  const bottom = useRef(null);
  const fileRef = useRef(null);
  const firstName = (profile?.first_name || profile?.full_name || "").trim().split(/\s+/)[0];

  const markRead = (messages) => {
    const last = messages[messages.length - 1];
    if (last) apiRequest("/api/support/read", { method: "POST", body: { last_id: last.id } }).catch(() => {});
  };

  useEffect(() => {
    if (off) return undefined;
    opener = () => setOpen(true);
    return () => {
      opener = null;
    };
  }, [off]);

  // Closed: a cheap unread check once a minute (only while the tab is visible).
  useEffect(() => {
    if (open || off) return undefined;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      apiRequest("/api/support/unread")
        .then((r) => setUnread(r.unread || 0))
        .catch((e) => e.status === 403 && setOff(true));
    };
    check();
    const t = setInterval(check, CLOSED_POLL_MS);
    return () => clearInterval(t);
  }, [open, off]);

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await apiRequest("/api/support");
      setData(r);
      latest.current = r.latest_id || 0;
      setUnread(0);
      markRead(r.messages);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  // Open: load, then poll for replies.
  useEffect(() => {
    if (!open) return undefined;
    load();
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await apiRequest(`/api/support/sync?after=${latest.current}`);
        if (!r.messages.length) return;
        latest.current = Math.max(latest.current, ...r.messages.map((m) => m.id));
        setData((d) => {
          if (!d) return d;
          const seen = new Set(d.messages.map((m) => m.id));
          return { ...d, conversation: r.conversation || d.conversation, messages: [...d.messages, ...r.messages.filter((m) => !seen.has(m.id))] };
        });
        markRead(r.messages);
      } catch {
        /* try again next tick */
      }
    }, OPEN_POLL_MS);
    return () => clearInterval(t);
  }, [open, load]);

  useEffect(() => {
    if (open) bottom.current?.scrollIntoView({ block: "end" });
  }, [open, data?.messages?.length]);

  // Esc closes the panel.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const added = (r) => {
    latest.current = Math.max(latest.current, r.message.id);
    setData((d) => ({ ...(d || { messages: [] }), conversation: r.conversation, messages: [...(d?.messages || []), r.message] }));
  };

  const send = async (e) => {
    e?.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError("");
    try {
      added(await apiRequest("/api/support/messages", { method: "POST", body: { body } }));
      setText("");
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };

  const sendFile = async (file) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setError("Files can be up to 10 MB.");
      return;
    }
    const fd = new FormData();
    fd.append("file", file);
    setBusy(true);
    setError("");
    try {
      added(await apiUpload("/api/support/files", fd));
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  const download = async (m) => {
    try {
      const r = await apiRequest(`/api/support/messages/${m.id}/file`);
      window.open(r.url, "_blank", "noopener");
    } catch (err) {
      setError(err.message);
    }
  };

  const loadEarlier = async () => {
    try {
      const r = await apiRequest(`/api/support/messages?before=${data.messages[0].id}`);
      setData((d) => ({ ...d, messages: [...r.messages, ...d.messages], has_more: r.has_more }));
    } catch (err) {
      setError(err.message);
    }
  };

  if (off) return null;

  return (
    <>
      <style>{`
        .help-panel { position: fixed; right: 20px; bottom: 88px; width: 370px; height: min(560px, calc(100vh - 120px));
          z-index: 70; display: flex; flex-direction: column; background: var(--surface); color: var(--ink);
          border: 1px solid var(--line); border-radius: 18px; box-shadow: 0 24px 60px -20px rgba(15,23,42,.45); overflow: hidden; }
        @media (max-width: 520px) { .help-panel { right: 0; left: 0; bottom: 0; top: 0; width: auto; height: auto; border-radius: 0; } }
      `}</style>

      {!open && (
        <button
          onClick={() => setOpen(true)}
          aria-label={unread ? `Help chat, ${unread} new ${unread === 1 ? "reply" : "replies"}` : "Help chat"}
          style={{
            position: "fixed", right: 20, bottom: 20, zIndex: 70, height: 52, padding: "0 18px 0 15px", borderRadius: 999,
            border: "none", background: BRAND, color: "#fff", display: "inline-flex", alignItems: "center", gap: 8,
            fontWeight: 700, fontSize: 14, cursor: "pointer", boxShadow: "0 10px 24px -12px rgba(23,19,14,.45)",
          }}
        >
          <MessageCircle size={20} />
          Help
          {unread > 0 && (
            <span style={{ background: "#fff", color: BRAND, borderRadius: 999, fontSize: 11.5, fontWeight: 800, minWidth: 20, height: 20, lineHeight: "20px", textAlign: "center", padding: "0 6px" }}>
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </button>
      )}

      {open && (
        <section className="help-panel" role="dialog" aria-label="Help chat with AIFAGen support">
          <header style={{ background: BRAND, color: "#fff", padding: "14px 16px", display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>AIFAGen Support</div>
              <div style={{ fontSize: 12, opacity: 0.85 }}>
                {data?.conversation?.status === "closed" ? "Marked resolved. Write again any time." : "We reply here, usually within a working day."}
              </div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close help chat" style={{ border: "none", background: "rgba(255,255,255,.16)", color: "#fff", borderRadius: 10, width: 34, height: 34, display: "grid", placeItems: "center", cursor: "pointer" }}>
              <X size={18} />
            </button>
          </header>

          <div style={{ flex: 1, overflow: "auto", padding: "14px 14px 6px", display: "flex", flexDirection: "column", gap: 8, background: "var(--surface-2)" }}>
            {!data && !error && (
              <div style={{ display: "grid", placeItems: "center", flex: 1 }}>
                <Loader2 size={22} className="animate-spin" style={{ color: "var(--ink-3)" }} />
              </div>
            )}
            {data && !data.messages.length && (
              <div style={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 14, padding: 14, fontSize: 14, lineHeight: 1.55, color: "var(--ink-2)" }}>
                <strong style={{ color: "var(--ink)" }}>Hi{firstName ? ` ${firstName}` : ""}!</strong> Ask us anything about your account, plan,
                resume or job matches. You can close this window; the Help button shows a badge when we reply.
              </div>
            )}
            {data?.has_more && (
              <button onClick={loadEarlier} style={{ alignSelf: "center", border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink-2)", borderRadius: 999, padding: "5px 12px", fontSize: 12.5, cursor: "pointer" }}>
                Earlier messages
              </button>
            )}
            {data?.messages.map((m) => {
              if (m.from === "system") {
                return (
                  <div key={m.id} style={{ alignSelf: "center", fontSize: 12, color: "var(--ink-3)", textAlign: "center" }}>
                    {m.body} · {fmtTime(m.created_at)}
                  </div>
                );
              }
              const mine = m.from === "you";
              return (
                <div key={m.id} style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "82%" }}>
                  {!mine && <div style={{ fontSize: 11.5, color: "var(--ink-3)", margin: "0 0 2px 4px" }}>{m.agent} · AIFAGen</div>}
                  <div
                    style={{
                      background: m.deleted ? "transparent" : mine ? BRAND : "var(--surface)",
                      color: m.deleted ? "var(--ink-3)" : mine ? "#fff" : "var(--ink)",
                      border: m.deleted ? "1px dashed var(--line)" : mine ? "none" : "1px solid var(--line)",
                      borderRadius: 14, padding: "8px 12px", fontSize: 14, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
                      fontStyle: m.deleted ? "italic" : "normal",
                    }}
                  >
                    {m.deleted ? "Message removed" : m.body}
                    {m.attachment && (
                      <button
                        onClick={() => download(m)}
                        style={{ display: "flex", gap: 6, alignItems: "center", marginTop: m.body ? 6 : 0, border: "none", background: mine ? "rgba(255,255,255,.18)" : "var(--surface-2)", color: "inherit", borderRadius: 9, padding: "6px 9px", cursor: "pointer", fontSize: 13, textAlign: "left" }}
                      >
                        <Paperclip size={14} /> <span style={{ overflowWrap: "anywhere" }}>{m.attachment.name}</span>
                        <span style={{ opacity: 0.75, flexShrink: 0 }}>({fmtSize(m.attachment.size)})</span>
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--ink-3)", margin: mine ? "2px 4px 0 0" : "2px 0 0 4px", textAlign: mine ? "right" : "left" }}>
                    {fmtTime(m.created_at)}
                  </div>
                </div>
              );
            })}
            <div ref={bottom} />
          </div>

          {error && (
            <div role="alert" style={{ background: "var(--rose-wash)", color: "var(--rose-ink)", fontSize: 13, padding: "8px 14px" }}>
              {error}
            </div>
          )}

          <form onSubmit={send} style={{ borderTop: "1px solid var(--line)", padding: 10, display: "flex", gap: 8, alignItems: "flex-end", background: "var(--surface)" }}>
            <input ref={fileRef} type="file" hidden accept={FILE_TYPES} onChange={(e) => sendFile(e.target.files?.[0])} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} title="Attach a picture or document (up to 10 MB)" aria-label="Attach a file"
              style={{ border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink-2)", borderRadius: 12, width: 40, height: 40, display: "grid", placeItems: "center", cursor: "pointer", flexShrink: 0 }}>
              <Paperclip size={17} />
            </button>
            <textarea
              rows={1}
              maxLength={4000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Write your message…"
              aria-label="Your message"
              style={{ flex: 1, resize: "none", minHeight: 40, maxHeight: 120, border: "1px solid var(--line)", borderRadius: 12, padding: "9px 11px", fontSize: 14, fontFamily: "inherit", background: "var(--surface)", color: "var(--ink)" }}
            />
            <button type="submit" disabled={busy || !text.trim()} aria-label="Send"
              style={{ border: "none", background: BRAND, color: "#fff", borderRadius: 12, width: 40, height: 40, display: "grid", placeItems: "center", cursor: "pointer", opacity: busy || !text.trim() ? 0.55 : 1, flexShrink: 0 }}>
              {busy ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
            </button>
          </form>
          <p style={{ margin: 0, padding: "0 14px 10px", fontSize: 11, color: "var(--ink-3)", background: "var(--surface)" }}>
            Never share passwords or card numbers in chat.
          </p>
        </section>
      )}
    </>
  );
}
