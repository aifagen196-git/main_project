import { supabase } from "../config/supabase.js";
import { isBanError, sendSuspended } from "../utils/suspension.js";

export async function requireAuth(req, res, next) {
  const authorization = req.get("authorization") || "";
  const [scheme, token] = authorization.split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({
      success: false,
      message: "A valid Bearer token is required.",
    });
  }

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token);

  // Suspended by an admin: say so, so the site can show the suspended notice.
  if (isBanError(error)) return sendSuspended(res);

  // Anonymous Supabase sessions (no email, no password) are never our users —
  // sign-up only goes through /api/auth/signup.
  if (error || !user || user.is_anonymous) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired access token.",
    });
  }

  req.user = user;
  return next();
}
