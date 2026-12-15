// Addresses used in emailed links.

/** The employee portal (invitations, employee password resets). */
export function teamPortalUrl() {
  return (process.env.TEAM_PORTAL_URL || "https://team.aifagenlabs.com").replace(/\/+$/, "");
}

const listed = () =>
  (process.env.CORS_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

/**
 * Where a confirmation or password email sends the person back to: the site
 * they asked from, if it is one of ours, so a request can't point the link
 * anywhere else. The employee portal counts without being in CORS_ORIGIN (it
 * calls the API on its own address, so it needs no CORS entry); left out, its
 * "Forgot password" link went to the customer website.
 */
export function siteOrigin(origin) {
  const prod = process.env.NODE_ENV === "production";
  if (origin && (listed().includes(origin) || origin === teamPortalUrl())) return origin;
  if (origin && !prod && /^http:\/\/localhost:51[78]\d$/.test(origin)) return origin;
  return process.env.SITE_URL || (prod ? "https://aifagenlabs.com" : listed()[0]);
}
