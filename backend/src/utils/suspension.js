// Customer suspension.
//
// An admin suspends a customer with Supabase Auth's ban (POST
// /api/admin/users/:id/suspend). Supabase then answers every sign-in, token
// refresh and getUser() for that account with code "user_banned". The API
// turns that into one recognisable answer, so the customer site can show
// "your account is suspended" instead of a generic sign-in error.

export const SUSPENDED_CODE = "ACCOUNT_SUSPENDED";
export const SUSPENDED_MESSAGE = "Your account is suspended. Please contact AIFAGen for further assistance.";

export const isBanError = (error) =>
  error?.code === "user_banned" || /user (is )?banned/i.test(String(error?.message || ""));

export function sendSuspended(res) {
  return res.status(403).json({ success: false, code: SUSPENDED_CODE, message: SUSPENDED_MESSAGE });
}
