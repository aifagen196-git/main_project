import { supabase } from "../../config/supabase.js";

// "Linked devices": every signed-in browser or installed app is one Supabase
// Auth session. Migration 0041 adds the two functions used here. Ending a
// session works at once, because requireAuth asks Supabase Auth about the
// token's session on every request.

// Sign-ins reach Supabase from this API, which sends its own User-Agent with
// the visitor's device in it: "AIFAGen-API/1.0 (client: Chrome on Windows; computer)".
const OURS = /^AIFAGen-API\/1\.0 \(client: ([^;()]{1,60}); (phone|tablet|computer|other)\)$/;

/** The User-Agent this API sends to Supabase Auth for a visitor's browser. */
export function deviceUserAgent(browserUa) {
  const { label, kind } = describeBrowser(browserUa);
  return `AIFAGen-API/1.0 (client: ${label.replace(/[;()]/g, " ")}; ${kind})`;
}

/** { label, kind } for a session's stored User-Agent. */
export function describeDevice(ua) {
  const m = OURS.exec(String(ua || ""));
  if (m) return { label: m[1], kind: m[2] };
  return describeBrowser(ua);
}

/** "Chrome on Windows", "Safari on iPhone", … from a browser's User-Agent. */
function describeBrowser(ua) {
  const s = String(ua || "");
  if (!s || /^node|undici|supabase|axios|got\b/i.test(s)) return { label: "Unknown device", kind: "other" };
  const os = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? "Android"
        : /Windows/.test(s)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(s)
            ? "Mac"
            : /CrOS/.test(s)
              ? "ChromeOS"
              : /Linux/.test(s)
                ? "Linux"
                : "";
  const browser = /Edg\//.test(s)
    ? "Edge"
    : /OPR\/|Opera/.test(s)
      ? "Opera"
      : /SamsungBrowser/.test(s)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS/.test(s)
          ? "Firefox"
          : /Chrome\/|CriOS/.test(s)
            ? "Chrome"
            : /Safari\//.test(s)
              ? "Safari"
              : "";
  const kind = /iPhone|Android.*Mobile|Mobile/.test(s) ? "phone" : /iPad|Android|Tablet/.test(s) ? "tablet" : "computer";
  const label = browser && os ? `${browser} on ${os}` : browser || os || "Unknown device";
  return { label, kind };
}

/** The caller's sessions, newest activity first, with `current` marked. */
export async function listSessions(userId, currentSessionId) {
  const { data, error } = await supabase.rpc("auth_list_sessions", { p_user: userId });
  if (error) throw new Error(error.message);
  return (data || []).map((s) => ({
    id: s.id,
    ...describeDevice(s.user_agent),
    signed_in_at: s.created_at,
    last_active: s.last_active,
    two_step: s.aal === "aal2",
    current: s.id === currentSessionId,
  }));
}

/**
 * Ends sessions: one (`only`), or all except `keep`, or all. Returns the count.
 */
export async function endSessions(userId, { only = null, keep = null } = {}) {
  const { data, error } = await supabase.rpc("auth_end_sessions", { p_user: userId, p_only: only, p_keep: keep });
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}
