// Addresses used in emailed links.

/** The employee portal (invitations, employee password resets). */
export function teamPortalUrl() {
  return (process.env.TEAM_PORTAL_URL || "https://team.aifagenlabs.com").replace(/\/+$/, "");
}

/** The admin console (an admin's password links). */
export function adminPortalUrl() {
  return (process.env.ADMIN_PORTAL_URL || "https://admin.aifagenlabs.com").replace(/\/+$/, "");
}

/** Which staff portal a site address is: "admin", "team" or null. */
export function staffPortalFor(site) {
  if (site === adminPortalUrl()) return "admin";
  if (site === teamPortalUrl()) return "team";
  if (process.env.NODE_ENV === "production") return null;
  if (/^http:\/\/localhost:(5174|4174)$/.test(site)) return "admin"; // local development
  if (/^http:\/\/localhost:(5175|4175)$/.test(site)) return "team";
  return null;
}

const listed = () =>
  (process.env.CORS_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

/**
 * Where a confirmation or password email sends the person back to: the site
 * they asked from, if it is one of ours, so a request can't point the link
 * anywhere else. The two staff portals count without being in CORS_ORIGIN
 * (they call the API on their own address, so need no CORS entry); left out,
 * their "Forgot password" links went to the customer website.
 */
export function siteOrigin(origin) {
  const prod = process.env.NODE_ENV === "production";
  if (origin && (listed().includes(origin) || origin === teamPortalUrl() || origin === adminPortalUrl())) return origin;
  if (origin && !prod && /^http:\/\/localhost:(51[78]\d|417[45])$/.test(origin)) return origin;
  return process.env.SITE_URL || (prod ? "https://aifagenlabs.com" : listed()[0]);
}
