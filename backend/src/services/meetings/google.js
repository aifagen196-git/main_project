import crypto from "node:crypto";
import fs from "node:fs";

// Google Meet links through the Google Calendar API, as a Workspace service
// account with domain-wide delegation acting for one calendar owner (e.g.
// meetings@yourdomain). Off unless both settings are present:
//
//   GOOGLE_SERVICE_ACCOUNT_FILE  path to the service account's JSON key
//                                (on the server only, never in git)
//   GOOGLE_CALENDAR_USER         the Workspace user whose calendar holds the
//                                meetings and who sends the invitations
//
// Delegated scope needed (Admin console, Security, API controls, Domain-wide
// delegation): https://www.googleapis.com/auth/calendar.events

const SCOPE = "https://www.googleapis.com/auth/calendar.events";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

let key = null;
let token = null; // { value, expiresAt }

function loadKey() {
  if (key) return key;
  const file = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!file) return null;
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!json.client_email || !json.private_key) throw new Error("missing client_email or private_key");
    key = { email: json.client_email, privateKey: json.private_key };
    return key;
  } catch (e) {
    console.error("Google service account key could not be read:", e.message);
    return null;
  }
}

export function googleMeetConfigured() {
  return Boolean(process.env.GOOGLE_CALENDAR_USER && loadKey());
}

const b64url = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** The signed assertion exchanged for an access token (exported for tests). */
export function buildAssertion({ email, privateKey }, subject, now = Math.floor(Date.now() / 1000)) {
  const header = { alg: "RS256", typ: "JWT" };
  const claims = { iss: email, sub: subject, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 };
  const unsigned = `${b64url(header)}.${b64url(claims)}`;
  const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

async function accessToken() {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const k = loadKey();
  if (!k) throw new Error("Google Meet is not set up.");
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: buildAssertion(k, process.env.GOOGLE_CALENDAR_USER),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    console.error("Google token request failed", res.status, data.error, data.error_description);
    throw new Error("Could not connect to Google Calendar.");
  }
  token = { value: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 };
  return token.value;
}

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204 || res.status === 410) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("Google Calendar call failed", method, res.status, data.error?.message);
    throw new Error("Google Calendar refused the request.");
  }
  return data;
}

function eventBody(m, attendeeEmails) {
  return {
    summary: m.title,
    description: m.description || undefined,
    start: { dateTime: new Date(m.starts_at).toISOString() },
    end: { dateTime: new Date(m.ends_at).toISOString() },
    attendees: attendeeEmails.map((email) => ({ email })),
    guestsCanInviteOthers: false,
    reminders: { useDefault: true },
  };
}

const meetLink = (ev) =>
  ev.hangoutLink || ev.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri || null;

/** Creates the calendar event with a Meet link; Google emails the invites. */
export async function createGoogleMeeting(m, attendeeEmails) {
  const ev = await call("POST", `${API}?conferenceDataVersion=1&sendUpdates=all`, {
    ...eventBody(m, attendeeEmails),
    conferenceData: {
      createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } },
    },
  });
  return { eventId: ev.id, joinUrl: meetLink(ev) };
}

export async function updateGoogleMeeting(eventId, m, attendeeEmails) {
  const ev = await call(
    "PATCH",
    `${API}/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=all`,
    eventBody(m, attendeeEmails),
  );
  return { joinUrl: meetLink(ev) };
}

export async function cancelGoogleMeeting(eventId) {
  await call("DELETE", `${API}/${encodeURIComponent(eventId)}?sendUpdates=all`);
}
