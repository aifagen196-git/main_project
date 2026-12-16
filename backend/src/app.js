import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import morgan from "morgan";
import multer from "multer";

import { requireAuth } from "./middleware/auth.js";
import { requireAdmin } from "./middleware/requireAdmin.js";
import { requireVerified } from "./middleware/requireVerified.js";
import { requireActivePlan } from "./middleware/requireActivePlan.js";
import {
  apiRateLimiter,
  callsRateLimiter,
  authRateLimiter,
  heavyRateLimiter,
  sessionRateLimiter,
  refreshRateLimiter,
  loginAccountLimiter,
  emailAccountLimiter,
} from "./middleware/rateLimiter.js";
import { requireTurnstile } from "./middleware/requireTurnstile.js";
import { turnstileSiteKey } from "./utils/turnstile.js";

import jobsRoutes from "./routes/jobs.routes.js";
import profileRoutes from "./routes/profile.routes.js";
import savedJobsRoutes from "./routes/savedJobs.routes.js";
import internalJobsRoutes from "./routes/internalJobs.routes.js";
import applicationsRoutes from "./routes/applications.routes.js";
import resumesRoutes from "./routes/resumes.routes.js";
import analyticsRoutes from "./routes/analytics.routes.js";
import paymentsRoutes from "./routes/payments.routes.js";
import authRoutes from "./routes/auth.routes.js";
import { razorpayWebhook } from "./routes/paymentsWebhook.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import chatRoutes from "./routes/chat.routes.js";
import teamRoutes from "./routes/team.routes.js";
import supportRoutes from "./routes/support.routes.js";
import meetingsRoutes from "./routes/meetings.routes.js";
import chatFilesRoutes from "./routes/chatFiles.routes.js";
import callsRoutes, { beaconLeave } from "./routes/calls.routes.js";
import { reader as announcementsRoutes } from "./routes/announcements.routes.js";
import { requireStaff } from "./middleware/requireStaff.js";

const app = express();

// =============================
// Middleware
// =============================

// Lock CORS to the frontend origin(s). Set CORS_ORIGIN in prod (comma-separated).
const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim());

// In development also accept the Vite dev server on localhost or over the LAN
// (e.g. http://172.16.1.150:5175 from a phone). Private-range IPs only, and
// only when not in production — DHCP reassigns the machine's IP, so it can't
// be whitelisted statically.
//
// The port is a RANGE (5170-5189), not a fixed 5173: when 5173 is already
// taken Vite silently falls back to 5174/5175/..., and pinning the port here
// made the backend reject those origins — the frontend loaded but every API
// call failed CORS, which looks exactly like "the backend is down".
const DEV_LAN_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):51[78]\d$/;

app.use(
  cors({
    origin(origin, cb) {
      // allow same-origin/curl (no origin) and whitelisted browsers
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      if (process.env.NODE_ENV !== "production" && DEV_LAN_ORIGIN.test(origin))
        return cb(null, true);
      // No CORS headers: the browser blocks the response. Passing an Error
      // here turned every request from another site into a logged 500.
      return cb(null, false);
    },
    credentials: true,
    // Let browsers reuse a preflight answer for 10 minutes instead of their
    // 5-second default; callers on another origin otherwise pay an extra
    // round trip before nearly every request.
    maxAge: 600,
  }),
);

app.use(helmet());
app.use(compression());
// Request log: method, path, status, time. The query string is left out —
// admin searches put emails and names there, and those don't belong in logs.
morgan.token("path", (req) => (req.originalUrl || req.url).split("?")[0]);
app.use(morgan(":method :path :status :response-time ms"));

// Restore the /api prefix when a reverse proxy has stripped it.
//
// The Caddy vhost for the main domain routes API traffic with
// `handle_path /api/*`, and handle_path REMOVES the matched prefix before
// proxying. So a browser request for /api/jobs arrives at this service as
// /jobs, which 404s — every route below is mounted under /api. (Verified
// against production: GET https://aifagenlabs.com/api/health returned this
// app's own "Endpoint not found." 404.)
//
// Requests that still carry /api — the api.aifagenlabs.com vhost proxies
// without stripping — are passed through untouched, so both routes work and
// this stays correct if the proxy config is fixed later. req.originalUrl is
// unaffected, so logging still shows what the client actually asked for.
//
// Sits above the webhook and body parsers so every route below, including the
// raw-body Razorpay webhook, sees a normalized path.
app.use((req, res, next) => {
  if (req.url !== "/api" && !req.url.startsWith("/api/")) {
    req.url = req.url === "/" ? "/api" : `/api${req.url}`;
  }
  next();
});

// Razorpay webhook needs the raw body for HMAC verification — register it
// BEFORE the JSON parser so express.json() doesn't consume the stream.
app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  razorpayWebhook,
);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

// =============================
// Health Check (public)
// =============================

app.get("/api/health", (req, res) => {
  res.json({ success: true, message: "AIFAGen Backend Running", timestamp: new Date() });
});


// Sign-in, proxied so the browser never talks to Supabase (see auth.routes.js).
// Per visitor IP, then per account (the code check and password change have
// per-account limits inside auth.routes.js, after sign-in is checked).
app.use(["/api/auth/login", "/api/auth/signup", "/api/auth/forgot", "/api/auth/link", "/api/auth/mfa/verify"], authRateLimiter);
// The "are you human" check (Cloudflare Turnstile) runs before the per-account
// limit, so a bot that can't pass it can't lock anyone out either.
app.use("/api/auth/login", requireTurnstile("login"), loginAccountLimiter);
app.use("/api/auth/signup", requireTurnstile("signup"));
if (process.env.NODE_ENV === "production" && !turnstileSiteKey()) {
  console.warn("TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY not set: sign-in and sign-up have no bot check.");
}
app.use(["/api/auth/signup", "/api/auth/forgot"], emailAccountLimiter);
app.use("/api/auth/refresh", refreshRateLimiter);
app.use("/api/auth", sessionRateLimiter, authRoutes);

// =============================
// Routes (all require a valid Supabase JWT)
// =============================

// Profile + payments are reachable WITHOUT an active plan — a new user must
// be able to read their own status and complete checkout. Everything else is
// a paid product feature and requires an active plan server-side (B3), the
// same gate the frontend app shell already enforces (isSubscribed()).
// Uploads and AI calls cost money per request — tighter limit on writes there.
const heavyWrites = (req, res, next) =>
  req.method === "GET" ? next() : heavyRateLimiter(req, res, next);

// Private conversations, staff data and sign-in responses: never kept in a
// browser, proxy or shared-computer cache.
app.use(["/api/chat", "/api/chat-files", "/api/calls", "/api/announcements", "/api/support", "/api/admin", "/api/team", "/api/meetings", "/api/auth"], (req, res, next) => {
  res.set("Cache-Control", "no-store, private");
  next();
});

app.use("/api/profile", requireAuth, apiRateLimiter, heavyWrites, profileRoutes);
app.use("/api/payments", requireAuth, apiRateLimiter, requireVerified, paymentsRoutes);
app.use("/api/admin", requireAuth, requireAdmin, adminRoutes);
// Staff messaging (admin portal + employee portal; see chat.routes.js).
app.use("/api/chat", requireAuth, apiRateLimiter, requireStaff, chatRoutes);
// Voice/video calls (calls.routes.js). Their own allowance: a call polls
// about once a second while connecting.
if (process.env.CALLS_ENABLED === "true") app.use("/api/calls", requireAuth, callsRateLimiter, requireStaff, callsRoutes);
// A closing page hanging up (signed link; no sign-in header possible).
if (process.env.CALLS_ENABLED === "true") app.post("/api/call-leave", beaconLeave);
// Announcements for whoever is signed in (staff or customers).
app.use("/api/announcements", requireAuth, apiRateLimiter, announcementsRoutes);
// Chat attachment downloads (decrypted): the signed ticket is the permission.
app.use("/api/chat-files", apiRateLimiter, chatFilesRoutes);
// Staff meetings, Google Meet when configured (meetings.routes.js).
app.use("/api/meetings", requireAuth, apiRateLimiter, requireStaff, meetingsRoutes);
// Employee portal: own profile and attendance (team.routes.js).
app.use("/api/team", requireAuth, apiRateLimiter, teamRoutes);
// Customer help chat with the support team (support.routes.js). No plan
// needed: people who can't pay or log in to features still need help.
app.use("/api/support", requireAuth, apiRateLimiter, requireVerified, supportRoutes);

app.use("/api/jobs", requireAuth, apiRateLimiter, requireVerified, requireActivePlan, jobsRoutes);
app.use("/api/saved-jobs", requireAuth, apiRateLimiter, requireVerified, requireActivePlan, savedJobsRoutes);
app.use("/api/internal-jobs", requireAuth, apiRateLimiter, requireVerified, requireActivePlan, internalJobsRoutes);
app.use("/api/applications", requireAuth, apiRateLimiter, requireVerified, requireActivePlan, applicationsRoutes);
app.use("/api/resumes", requireAuth, apiRateLimiter, heavyWrites, requireVerified, requireActivePlan, resumesRoutes);
app.use("/api/analytics", requireAuth, apiRateLimiter, requireVerified, requireActivePlan, analyticsRoutes);

// =============================
// 404
// =============================

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Endpoint not found." });
});

// =============================
// Error handler (must be last, and must have 4 args to be recognized by
// Express as an error handler). Without this, any thrown/forwarded error —
// a multer "file too large", a route that throws instead of returning a
// response — falls through to Express's default handler, which sends an
// HTML page with a full stack trace (leaking absolute server paths). Every
// error out of this API should be JSON.
// =============================

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  if (err instanceof multer.MulterError) {
    const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "That file is too large — the limit is 10 MB."
        : `Upload error: ${err.message}`;
    return res.status(status).json({ success: false, message });
  }

  if (err?.type === "entity.too.large") {
    return res.status(413).json({ success: false, message: "Request body too large." });
  }

  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Request body is not valid JSON." });
  }

  console.error("Unhandled error:", err);
  const status = Number.isInteger(err?.status) ? err.status : 500;
  // Never echo err.message to the client in production — it can carry file
  // paths, SQL, or stack fragments. A fixed string is safe; the real error
  // is in the server log above.
  const message =
    process.env.NODE_ENV === "production"
      ? "Something went wrong on our end. Please try again."
      : String(err?.message || "Internal error");
  res.status(status).json({ success: false, message });
});

export default app;
