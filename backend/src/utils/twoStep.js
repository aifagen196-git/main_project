import { assuranceLevel } from "./sessionClaims.js";

// Two-step sign-in (authenticator app) for staff. STAFF_TWO_STEP in .env:
//   all     every admin and employee (the default)
//   admins  admins only; employees sign in with their password alone
//   off     nobody
// Anything else counts as "all", so a typing mistake never switches it off.
export function twoStepMode() {
  const v = String(process.env.STAFF_TWO_STEP || "").trim().toLowerCase();
  return v === "off" || v === "admins" ? v : "all";
}

/** Whether this staff session still has to enter a code. Use after requireAuth. */
export function needsTwoStep(req, { isAdmin }) {
  const mode = twoStepMode();
  if (mode === "off" || (mode === "admins" && !isAdmin)) return false;
  return assuranceLevel(req) !== "aal2";
}
