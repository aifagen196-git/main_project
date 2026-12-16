// Telling "your sign-in is no longer valid" from "Supabase Auth couldn't
// answer just now". Only the first may sign someone out: treating a slow
// moment as an expired session logged people out again and again.

/** True when an auth error is a timeout, outage or rate limit, not a verdict on the session. */
export function isOutage(error) {
  if (!error) return false;
  const status = Number(error.status) || 0;
  if (status === 429 || status >= 500) return true;
  if (/timeout|unexpected_failure|over_request_rate/i.test(error.code || "")) return true;
  if (error.name === "AuthRetryableFetchError") return true;
  return !status && /fetch failed|network|ECONN|ETIMEDOUT|aborted|timeout/i.test(error.message || "");
}

export function sendTryAgain(res) {
  res.set("Retry-After", "3");
  return res.status(503).json({ success: false, code: "TRY_AGAIN", message: "The service is busy. Please try again in a moment." });
}
