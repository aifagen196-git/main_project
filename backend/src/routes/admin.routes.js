import express from "express";
import { supabase } from "../config/supabase.js";
import { manager as announcementsManager } from "./announcements.routes.js";
import { jobsDb, dbFor } from "../config/jobsDb.js";
import { listPayments, monthlyEquivalent } from "../services/payments/razorpay.service.js";
import { invalidatePlanCache } from "../middleware/requireActivePlan.js";
import { validArea } from "../utils/profileFields.js";
import { toAdminE164 } from "../utils/phone.js";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { ADMIN_SECTIONS, ALWAYS_SECTIONS, ASSIGNABLE_SECTIONS, adminCan, cleanPermissions, requireAdminSection } from "../middleware/adminPermissions.js";
import staffRoutes from "./adminStaff.routes.js";
import { clearStaffDirectory, staffDirectory } from "../services/staff/directory.js";
import { adminPasswordProblem, createStaffAccount, findAccountId, removeTwoStep, secureUnconfirmedAccount } from "../services/staff/accounts.js";
import { endSessions } from "../services/auth/sessions.js";
import { sendStaffPasswordLink } from "../services/email/staffLinks.js";
import { GROQ_DEFAULT_MODEL } from "../services/ai/groq.service.js";
import supportRoutes from "./adminSupport.routes.js";
import assignmentRoutes from "./adminAssignments.routes.js";
import { dbError } from "../utils/dbError.js";
import { removeChatFiles } from "../services/chat/files.js";

// All routes here are mounted behind requireAuth + requireAdmin in app.js.
const router = express.Router();

// Every route below is checked against the admin's role and sections
// (middleware/adminPermissions.js). Unlisted paths are super-admin only.
router.use(requireAdminSection);

// GET /api/admin/me — the signed-in admin's role and sections, so the
// portal shows only what they can open.
router.get("/me", (req, res) => {
  res.json({
    success: true,
    admin: {
      user_id: req.user.id,
      email: req.user.email,
      role: req.admin.role,
      permissions: [...new Set([...req.admin.permissions, ...ALWAYS_SECTIONS])],
    },
    sections: ADMIN_SECTIONS,
  });
});

// Employees and attendance (adminStaff.routes.js), behind the same guard.
router.use(staffRoutes);
// Customer help chats (adminSupport.routes.js): the "support" section.
router.use("/support", supportRoutes);
// Which recruiter handles which consultant: the "assignments" section.
router.use("/assignments", assignmentRoutes);
// Announcements (announcements.routes.js): the "announcements" section.
router.use("/announcements", announcementsManager);

// A staff account's sign-in (password, email) is guarded more tightly than a
// customer's: an admin's only by a super admin, an employee's only by someone
// who also manages employees. Returns an error message, or null if allowed.
async function staffSignInGuard(req, userId) {
  const [{ data: admin }, { data: employee }] = await Promise.all([
    supabase.from("admins").select("user_id").eq("user_id", userId).maybeSingle(),
    supabase.from("employees").select("user_id").eq("user_id", userId).maybeSingle(),
  ]);
  if (admin && req.admin?.role !== "super_admin") {
    return "Only a super admin can change an admin's sign-in details.";
  }
  if (employee && !adminCan(req.admin, "employees")) {
    return "Changing an employee's sign-in details needs the Employees section.";
  }
  return null;
}

// Matches frontend/src/utils/plan.js — two paid tiers, no free tier.
const PLAN_VALUES = ["none", "basic", "premium"];
const STATUS_VALUES = ["inactive", "trialing", "active", "past_due", "canceled"];

const ACTIVE_STATUSES = ["active", "trialing"];
const DAY_MS = 24 * 60 * 60 * 1000;
const isoDaysAgo = (n) => new Date(Date.now() - n * DAY_MS).toISOString();

/**
 * Records a privileged admin action. Never throws: an audit write failing
 * must not roll back or 500 the action the admin actually asked for — but it
 * is logged loudly, and a missing table (migration 0016 not applied yet) is
 * reported once rather than on every call.
 */
// PostgREST reports an absent table as "Could not find the table 'x' in the
// schema cache"; Postgres itself says "relation ... does not exist". Match
// both so a pre-migration database is detected either way.
const isMissingTable = (msg = "") =>
  /could not find the table|relation .* does not exist|schema cache/i.test(msg);

let auditTableMissing = false;
async function logAudit(req, { action, targetType, targetId, detail }) {
  // Adding or removing an admin changes who counts as staff (messages, meetings).
  if (action.startsWith("admin.")) clearStaffDirectory();
  if (auditTableMissing) return;
  const { error } = await supabase.from("admin_audit_log").insert({
    actor_id: req.user?.id || null,
    actor_email: req.user?.email || null,
    action,
    target_type: targetType || null,
    target_id: targetId != null ? String(targetId) : null,
    detail: detail || {},
  });
  if (error) {
    if (isMissingTable(error.message)) {
      auditTableMissing = true;
      console.warn("admin_audit_log missing — run supabase/migrations/0016. Audit logging disabled.");
    } else {
      console.error("Audit log write failed", error.message);
    }
  }
}

// Cheap exact row count. head:true means no rows come back, only the count —
// and "*" (rather than a named column) keeps this usable on saved_jobs, which
// has a composite primary key and no id column.
async function countRows(table, apply = (q) => q) {
  const { count, error } = await apply(dbFor(table).from(table).select("*", { count: "exact", head: true }));
  if (error) throw new Error(`${table}: ${error.message}`);
  // A HEAD request against a table that doesn't exist answers 204 with no
  // error and a null count, so an absent table would otherwise read as a
  // legitimate zero. Treat null as the failure it is.
  if (count == null) throw new Error(`${table}: no count returned (does the table exist?)`);
  return count;
}

const jobCount = (apply) => countRows("jobs", apply).catch(() => null);

// Per-source job counts in one grouped query (migration 0042):
// Map(source -> { total, active, seen }) or null when the function isn't
// there (e.g. a jobs database set up without it) or fails; callers then fall
// back to counting source by source.
async function jobSourceStats(since) {
  const { data, error } = await jobsDb.rpc("admin_job_source_stats", { p_since: since });
  if (error || !Array.isArray(data)) {
    if (error) console.error("admin_job_source_stats failed, counting per source", error.message);
    return null;
  }
  return new Map(data.map((r) => [r.source, { total: Number(r.total), active: Number(r.active), seen: Number(r.seen_since) }]));
}

// Runs fn over items with at most `size` running at once (a pool, so one
// slow item doesn't hold up the rest). Counting jobs for ~50 sources all at
// once made some counts hit the database's statement timeout.
async function inBatches(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// GET /api/admin/overview — headline metrics for the Dashboard tab.
// ---------------------------------------------------------------------------
router.get("/overview", async (req, res) => {
  try {
    const d7 = isoDaysAgo(7);
    const d30 = isoDaysAgo(30);
    const d1 = isoDaysAgo(1);

    // Plans never renew or get switched off when they end: status stays
    // 'active'/'trialing' and current_period_end passes. So "current" means
    // the end date hasn't passed, and paying means status 'active' (a free
    // trial is 'trialing').
    const nowIso = new Date().toISOString();
    const current = (q) => q.or(`current_period_end.is.null,current_period_end.gt.${nowIso}`);
    const byStatus = (s) => (q) => current(q.eq("subscription_status", s));
    const paying = (plan) => (q) => current(q.eq("plan", plan).eq("subscription_status", "active"));
    const activePlan = (plan, cycle) => (q) => paying(plan)(q.eq("billing_cycle", cycle));

    const [
      usersTotal, users7d, users30d,
      subsActive, subsTrialing, subsPastDue, subsCanceled, subsEnded,
      planBasic, planPremium,
      basicMonthly, basicSemi, premiumSemi,
      jobsLive, jobsTotal, jobs24h, internalJobs, jobsInactive, jobsStale,
      applications, savedJobs, resumes,
      aiCalls30d,
      sourceStats, recentSignups, runsResult,
    ] = await Promise.all([
      countRows("profiles"),
      countRows("profiles", (q) => q.gte("created_at", d7)),
      countRows("profiles", (q) => q.gte("created_at", d30)),
      countRows("profiles", byStatus("active")),
      countRows("profiles", byStatus("trialing")),
      countRows("profiles", byStatus("past_due")),
      countRows("profiles", byStatus("canceled")),
      countRows("profiles", (q) => q.in("subscription_status", ACTIVE_STATUSES).lte("current_period_end", nowIso)),
      countRows("profiles", paying("basic")),
      countRows("profiles", paying("premium")),
      countRows("profiles", activePlan("basic", "monthly")),
      countRows("profiles", activePlan("basic", "semiannual")),
      countRows("profiles", activePlan("premium", "semiannual")),
      // Job counts can time out while collectors are writing; they show as
      // unknown (null) then, rather than failing the whole dashboard.
      // Live and total come from one grouped index-only scan (migration
      // 0042) below; these two exact counts took 1.5-1.8 s each.
      null,
      null,
      jobCount((q) => q.gte("created_at", d1)),
      countRows("internal_jobs"),
      // Deactivated rows are never removed by the retention policy (it keys on
      // expires_at / last_seen, not is_active), so they accumulate silently.
      jobCount((q) => q.eq("is_active", false)),
      // Stale enough that cleanup_old_jobs() would take them, if it ran.
      jobCount((q) => q.lt("last_seen", isoDaysAgo(14))),
      countRows("applications"),
      countRows("saved_jobs"),
      countRows("resumes"),
      countRows("ai_usage", (q) => q.gte("used_at", d30)),
      jobSourceStats(d1),
      supabase.from("profiles").select("created_at").gte("created_at", d30).limit(10000),
      jobsDb
        .from("collector_runs")
        .select("source, started_at, success, saved")
        .order("started_at", { ascending: false })
        .limit(500),
    ]);
    let liveJobs = jobsLive;
    let totalJobs = jobsTotal;
    if (sourceStats) {
      liveJobs = 0;
      totalJobs = 0;
      for (const v of sourceStats.values()) {
        liveJobs += v.active;
        totalJobs += v.total;
      }
    } else {
      [liveJobs, totalJobs] = await Promise.all([jobCount((q) => q.eq("is_active", true)), jobCount()]);
    }

    // MRR from what each active subscription is actually worth per month.
    const mrr =
      basicMonthly * monthlyEquivalent("basic", "monthly") +
      basicSemi * monthlyEquivalent("basic", "semiannual") +
      premiumSemi * monthlyEquivalent("premium", "semiannual");

    // Signups per day (30d) for the trend chart.
    const recent = recentSignups.data;
    const byDay = new Map();
    for (const r of recent || []) {
      const k = r.created_at.slice(0, 10);
      byDay.set(k, (byDay.get(k) || 0) + 1);
    }
    const signupTrend = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, count]) => ({ date, count }));

    // Collector health — latest run per source, and which of those failed.
    const runs = runsResult.data;
    const latest = new Map();
    for (const r of runs || []) if (!latest.has(r.source)) latest.set(r.source, r);
    const latestRuns = [...latest.values()];

    return res.json({
      success: true,
      users: { total: usersTotal, new7d: users7d, new30d: users30d },
      subscriptions: {
        active: subsActive,
        trialing: subsTrialing,
        pastDue: subsPastDue,
        canceled: subsCanceled,
        ended: subsEnded, // plan or free trial ran out; not renewed yet
        basic: planBasic,
        premium: planPremium,
        paying: planBasic + planPremium,
      },
      revenue: {
        mrr: Math.round(mrr),
        arr: Math.round(mrr * 12),
        currency: process.env.RAZORPAY_CURRENCY || "USD",
      },
      content: { jobsLive: liveJobs, jobsTotal: totalJobs, jobs24h, internalJobs, jobsInactive, jobsStale },
      engagement: { applications, savedJobs, resumes, aiCalls30d },
      collectors: {
        sources: latestRuns.length,
        failing: latestRuns.filter((r) => !r.success).length,
        lastRunAt: latestRuns[0]?.started_at || null,
      },
      signupTrend,
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
});

// ---------------------------------------------------------------------------
// GET /api/admin/payments — transaction history straight from Razorpay.
//
// profiles only stores the LAST payment id per user, so it can't show history
// or failed attempts. Razorpay is queried live and each payment is
// matched back to a profile by its order id / email where possible.
// ---------------------------------------------------------------------------
router.get("/payments", async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 90));
  const count = Math.min(100, Math.max(1, parseInt(req.query.count, 10) || 100));
  const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);

  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    return res.status(503).json({
      success: false,
      message: "Razorpay keys are not configured on this server.",
    });
  }

  let items;
  try {
    items = await listPayments({
      from: Math.floor((Date.now() - days * DAY_MS) / 1000),
      to: Math.floor(Date.now() / 1000),
      count,
      skip,
    });
  } catch (e) {
    console.error("Razorpay payments fetch failed", e);
    return res.status(502).json({ success: false, message: "Could not reach Razorpay." });
  }

  // Match payments back to accounts: first on the order id stored at
  // activation, then on the payer's email. The email fallback matters because
  // /verify is the only path that writes razorpay_order_id — a payment
  // activated by the webhook, made before that column existed, or paid from a
  // different email than the account would otherwise show as orphaned.
  // Both go into a PostgREST or() filter as text. The email is whatever the
  // payer typed at checkout, so drop anything that isn't a plain address
  // (quotes, commas, brackets would break out of the filter).
  const orderIds = [...new Set(items.map((p) => p.order_id).filter((v) => /^order_[A-Za-z0-9]+$/.test(v || "")))];
  const emails = [
    ...new Set(items.map((p) => p.email).filter((v) => /^[^\s",()\\]+@[^\s",()\\]+\.[^\s",()\\]+$/.test(v || ""))),
  ];
  const byOrder = {};
  const byEmail = {};
  if (orderIds.length || emails.length) {
    const filters = [];
    if (orderIds.length) filters.push(`razorpay_order_id.in.(${orderIds.join(",")})`);
    if (emails.length) filters.push(`email.in.(${emails.map((e) => `"${e}"`).join(",")})`);
    const { data: profiles } = await supabase
      .from("profiles")
      .select("id, email, full_name, plan, billing_cycle, razorpay_order_id")
      .or(filters.join(","));
    for (const p of profiles || []) {
      if (p.razorpay_order_id) byOrder[p.razorpay_order_id] = p;
      if (p.email) byEmail[p.email.toLowerCase()] = p;
    }
  }

  const payments = items.map((p) => {
    const profile = byOrder[p.order_id] || byEmail[(p.email || "").toLowerCase()] || null;
    return {
      id: p.id,
      orderId: p.order_id,
      amount: p.amount / 100, // Razorpay returns the smallest currency unit
      currency: p.currency,
      status: p.status, // created | authorized | captured | failed (Razorpay's value)
      method: p.method,
      description: p.description,
      email: p.email || profile?.email || null,
      contact: p.contact || null,
      errorDescription: p.error_description || null,
      createdAt: p.created_at ? new Date(p.created_at * 1000).toISOString() : null,
      plan: p.notes?.plan || profile?.plan || null,
      billingCycle: p.notes?.billingCycle || profile?.billing_cycle || null,
      userId: p.notes?.userId || profile?.id || null,
      matched: Boolean(profile),
    };
  });

  const captured = payments.filter((p) => p.status === "captured");
  const failed = payments.filter((p) => p.status === "failed");
  const summary = {
    grossCaptured: captured.reduce((s, p) => s + p.amount, 0),
    capturedCount: captured.length,
    failedCount: failed.length,
    currency: payments[0]?.currency || process.env.RAZORPAY_CURRENCY || "USD",
    // Attempts that failed vs. attempts that went through. A high rate here is
    // lost revenue, not just noise.
    failureRate: payments.length ? Math.round((failed.length / payments.length) * 100) : 0,
  };

  // Captured revenue per day, for the trend chart.
  const byDay = new Map();
  for (const p of captured) {
    if (!p.createdAt) continue;
    const k = p.createdAt.slice(0, 10);
    byDay.set(k, (byDay.get(k) || 0) + p.amount);
  }
  const revenueTrend = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, amount]) => ({ date, amount: Math.round(amount * 100) / 100 }));

  // Failure triage: group by payer so a customer who tried repeatedly and
  // never succeeded stands out from a one-off decline.
  const triage = new Map();
  for (const p of failed) {
    const key = p.email || p.contact || p.id;
    const entry = triage.get(key) || {
      email: p.email,
      contact: p.contact,
      attempts: 0,
      amount: p.amount,
      reasons: new Set(),
      lastAttempt: null,
      recovered: false,
    };
    entry.attempts += 1;
    if (p.errorDescription) entry.reasons.add(p.errorDescription);
    if (!entry.lastAttempt || p.createdAt > entry.lastAttempt) entry.lastAttempt = p.createdAt;
    triage.set(key, entry);
  }
  // Did this payer eventually succeed? If so they need no follow-up.
  for (const p of captured) {
    const key = p.email || p.contact;
    if (key && triage.has(key)) triage.get(key).recovered = true;
  }
  const failedPayers = [...triage.values()]
    .map((e) => ({ ...e, reasons: [...e.reasons] }))
    .sort((a, b) => b.attempts - a.attempts || (b.lastAttempt > a.lastAttempt ? 1 : -1));

  return res.json({
    success: true,
    days,
    skip,
    hasMore: items.length === count,
    payments,
    summary,
    revenueTrend,
    failedPayers,
  });
});

// ---------------------------------------------------------------------------
// GET /api/admin/users — paginated, searchable user + subscription list.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// POST /api/admin/users — create an account for someone (team members,
// clients, people who can't sign up themselves). Unlike self sign-up, admins
// may use Indian (+91) as well as US numbers. The email counts as verified
// because an admin is vouching for it. With no password given, the person
// gets an email to set their own.
// ---------------------------------------------------------------------------
function siteUrl() {
  const first = (process.env.CORS_ORIGIN || "").split(",")[0].trim();
  return process.env.SITE_URL || (process.env.NODE_ENV === "production" ? "https://aifagenlabs.com" : first || "http://localhost:5173");
}

router.post("/users", async (req, res) => {
  const b = req.body || {};
  const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const first = text(b.first_name, 60);
  const last = text(b.last_name, 60);
  const email = text(b.email, 254).toLowerCase();
  const area = text(b.area_of_interest, 40);
  const password = typeof b.password === "string" ? b.password : "";
  const phone = toAdminE164(b.mobile);

  if (!first) return res.status(400).json({ success: false, message: "First name is required." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: "Enter a valid email address." });
  }
  if (!phone) {
    return res.status(400).json({ success: false, message: "Enter a US (+1) or Indian (+91) mobile number." });
  }
  if (area && !validArea(area)) {
    return res.status(400).json({ success: false, message: "Choose an area of interest from the list." });
  }
  if (password && password.length < 8) {
    return res.status(400).json({ success: false, message: "Password must be at least 8 characters, or leave it blank." });
  }
  // One account per mobile number (the database enforces it too, but its
  // error from account creation is unreadable).
  const { data: taken } = await supabase.from("profiles").select("id").eq("mobile", phone).limit(1);
  if (taken?.length) {
    return res.status(409).json({ success: false, message: "That mobile number is already on another account." });
  }

  const { data: created, error } = await supabase.auth.admin.createUser({
    email,
    password: password || crypto.randomBytes(24).toString("base64url"),
    email_confirm: true,
    user_metadata: {
      first_name: first,
      last_name: last,
      full_name: `${first} ${last}`.trim(),
      mobile: phone,
      area_of_interest: area,
    },
  });
  if (error) {
    const taken = /already|registered|exists/i.test(error.message);
    return res.status(taken ? 409 : 400).json({
      success: false,
      message: taken ? "An account with that email already exists." : error.message,
    });
  }
  const id = created.user.id;

  // The sign-up trigger creates the profile; make sure the mobile is the
  // normalized number either way.
  await supabase.from("profiles").update({ mobile: phone }).eq("id", id);

  let emailSent = false;
  if (!password) {
    const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: mailErr } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: `${siteUrl()}/?recovery=1`,
    });
    if (mailErr) console.error("Set-password email failed", mailErr.message);
    emailSent = !mailErr;
  }

  await logAudit(req, {
    action: "user.create",
    targetType: "user",
    targetId: id,
    detail: { targetEmail: email, mobile: phone, area_of_interest: area || null, setPasswordEmail: emailSent, passwordSetByAdmin: Boolean(password) },
  });

  return res.status(201).json({ success: true, user: { id, email, mobile: phone }, emailSent });
});

router.get("/users", async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 25));
  const search = (req.query.search || "").trim();
  const plan = (req.query.plan || "").trim();
  const status = (req.query.status || "").trim();
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabase
    .from("profiles")
    .select(
      "id, email, full_name, mobile, area_of_interest, plan, subscription_status, billing_cycle, current_period_end, created_at",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(from, to);

  if (search) {
    // Escape PostgREST's or() delimiters so a comma or paren can't break out
    // of the filter expression.
    const safe = search.slice(0, 100).replace(/[%,()*"'\\]/g, " ");
    query = query.or(`email.ilike.%${safe}%,full_name.ilike.%${safe}%,mobile.ilike.%${safe}%`);
  }
  // Plan and status filter server-side, across the whole table. Doing this in
  // the browser only ever filtered the 25 rows already on screen, so "show me
  // every past_due account" silently skipped everyone on another page.
  if (plan) query = query.eq("plan", plan);
  if (status) query = query.eq("subscription_status", status);

  const { data: profiles, error, count } = await query;
  if (error) return res.status(500).json({ success: false, message: error.message });

  // ai_usage count (last 30 days) per user, in one query rather than N.
  const userIds = (profiles || []).map((p) => p.id);
  const usageByUser = {};
  if (userIds.length) {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { data: usage, error: usageErr } = await supabase
      .from("ai_usage")
      .select("user_id")
      .in("user_id", userIds)
      .gte("used_at", since);
    if (!usageErr) {
      for (const row of usage || []) {
        usageByUser[row.user_id] = (usageByUser[row.user_id] || 0) + 1;
      }
    }
  }

  const suspensions = await Promise.all(userIds.map((uid) => suspensionOf(uid)));
  const users = (profiles || []).map((p, i) => ({
    ...p,
    aiUsage30d: usageByUser[p.id] || 0,
    suspended: suspensions[i],
  }));

  return res.json({
    success: true,
    users,
    page,
    pageSize,
    total: count ?? users.length,
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/admin/users/:id/plan — manual support override.
// Goes through the service-role client, which the billing-protection
// trigger on public.profiles exempts (see 0001_subscriptions.sql) — only
// the 'authenticated' role is blocked from writing these fields directly.
// ---------------------------------------------------------------------------
router.patch("/users/:id/plan", async (req, res) => {
  const { id } = req.params;
  const { plan, subscription_status, current_period_end, reason } = req.body || {};

  const update = {};
  if (plan !== undefined) {
    if (!PLAN_VALUES.includes(plan)) {
      return res.status(400).json({ success: false, message: `plan must be one of: ${PLAN_VALUES.join(", ")}` });
    }
    update.plan = plan;
  }
  if (subscription_status !== undefined) {
    if (!STATUS_VALUES.includes(subscription_status)) {
      return res.status(400).json({ success: false, message: `subscription_status must be one of: ${STATUS_VALUES.join(", ")}` });
    }
    update.subscription_status = subscription_status;
  }
  if (current_period_end !== undefined) {
    update.current_period_end = current_period_end || null;
  }

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ success: false, message: "Nothing to update." });
  }

  // Capture the prior values so the audit entry shows what actually changed.
  const { data: before } = await supabase
    .from("profiles")
    .select("plan, subscription_status, current_period_end")
    .eq("id", id)
    .maybeSingle();

  const { data, error } = await supabase
    .from("profiles")
    .update(update)
    .eq("id", id)
    .select("id, email, plan, subscription_status, current_period_end")
    .maybeSingle();

  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!data) return res.status(404).json({ success: false, message: "User not found." });

  // Granting paid access by hand is the single most sensitive thing this API
  // can do, so it is always attributable.
  await logAudit(req, {
    action: "user.plan_override",
    targetType: "user",
    targetId: id,
    detail: { before: before || null, after: update, targetEmail: data.email, reason: reason || null },
  });
  invalidatePlanCache(id);

  return res.json({ success: true, user: data });
});

// ---------------------------------------------------------------------------
// PATCH /api/admin/users/:id/details — the account's profile: name, email,
// mobile number, area of interest, headline and location.
// Users set these at sign-up but can't change them themselves; only admins
// can, and every change is audited.
// ---------------------------------------------------------------------------
router.patch("/users/:id/details", async (req, res) => {
  const { id } = req.params;
  const { mobile, area_of_interest, reason, first_name, last_name, headline, location, email } =
    req.body || {};

  const update = {};
  // Name: resume uploads are checked against it, so only admins can change it.
  if (first_name !== undefined || last_name !== undefined) {
    const first = typeof first_name === "string" ? first_name.trim().slice(0, 60) : "";
    const last = typeof last_name === "string" ? last_name.trim().slice(0, 60) : "";
    if (!first) return res.status(400).json({ success: false, message: "First name is required." });
    update.first_name = first;
    update.last_name = last || null;
    update.full_name = `${first} ${last}`.trim();
  }
  // Admins may enter US or Indian numbers.
  if (mobile !== undefined && mobile !== null && mobile !== "") {
    const e164 = toAdminE164(mobile);
    if (!e164) {
      return res.status(400).json({ success: false, message: "Enter a US (+1) or Indian (+91) mobile number." });
    }
    update.mobile = e164;
  } else if (mobile === "" || mobile === null) {
    update.mobile = null;
  }
  if (area_of_interest !== undefined) {
    if (area_of_interest != null && area_of_interest !== "" && !validArea(area_of_interest)) {
      return res.status(400).json({ success: false, message: "Choose an area of interest from the list." });
    }
    update.area_of_interest = area_of_interest || null;
  }
  for (const [key, value, max] of [["headline", headline, 160], ["location", location, 100]]) {
    if (value === undefined) continue;
    if (value != null && typeof value !== "string") {
      return res.status(400).json({ success: false, message: `${key} must be text.` });
    }
    update[key] = value?.trim().slice(0, max) || null;
  }

  const { data: before } = await supabase
    .from("profiles")
    .select("email, first_name, last_name, mobile, area_of_interest, headline, location")
    .eq("id", id)
    .maybeSingle();
  if (!before) return res.status(404).json({ success: false, message: "User not found." });

  // Email is the login, so it changes on the sign-in account first; the
  // profile copy follows. Confirmed straight away — an admin is vouching for it.
  if (email !== undefined) {
    const next = typeof email === "string" ? email.trim().toLowerCase().slice(0, 254) : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) {
      return res.status(400).json({ success: false, message: "Enter a valid email address." });
    }
    if (next !== (before.email || "").toLowerCase()) {
      const blocked = await staffSignInGuard(req, id);
      if (blocked) return res.status(403).json({ success: false, code: "ADMIN_PERMISSION", message: blocked });
      const { error: authErr } = await supabase.auth.admin.updateUserById(id, {
        email: next,
        email_confirm: true,
      });
      if (authErr) {
        const taken = /already|registered|exists/i.test(authErr.message);
        return res.status(taken ? 409 : 400).json({
          success: false,
          message: taken ? "Another account already uses that email." : authErr.message,
        });
      }
      update.email = next;
    }
  }

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ success: false, message: "Nothing to update." });
  }

  const { data, error } = await supabase
    .from("profiles")
    .update(update)
    .eq("id", id)
    .select("id, email, full_name, first_name, last_name, mobile, area_of_interest, headline, location")
    .maybeSingle();

  if (error?.code === "23505") {
    return res.status(409).json({ success: false, message: "That mobile number is already on another account." });
  }
  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!data) return res.status(404).json({ success: false, message: "User not found." });

  await logAudit(req, {
    action: "user.details_update",
    targetType: "user",
    targetId: id,
    detail: {
      before,
      after: update,
      targetEmail: data.email,
      reason: typeof reason === "string" ? reason.slice(0, 500) || null : null,
    },
  });

  return res.json({ success: true, user: data });
});

// ---------------------------------------------------------------------------
// POST /api/admin/users/:id/password — for someone locked out of their
// account. Either set a new password ({ password }) and tell the person, or
// email them a link to choose one ({ sendResetEmail: true }). Setting it
// signs the person out on every device. The password itself is never logged.
// Admins change their own password in Settings, which asks for the current one.
// ---------------------------------------------------------------------------
router.post("/users/:id/password", async (req, res) => {
  const { id } = req.params;
  const { password, sendResetEmail, reason } = req.body || {};
  const why = typeof reason === "string" ? reason.slice(0, 500) || null : null;

  if (id === req.user.id) {
    return res.status(400).json({ success: false, message: "Change your own password in Settings." });
  }

  const { data: profile } = await supabase.from("profiles").select("email").eq("id", id).maybeSingle();
  if (!profile) return res.status(404).json({ success: false, message: "User not found." });
  const blocked = await staffSignInGuard(req, id);
  if (blocked) return res.status(403).json({ success: false, code: "ADMIN_PERMISSION", message: blocked });

  if (sendResetEmail === true) {
    if (!profile.email) return res.status(400).json({ success: false, message: "This account has no email address." });
    const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await client.auth.resetPasswordForEmail(profile.email, {
      redirectTo: `${siteUrl()}/?recovery=1`,
    });
    if (error) {
      console.error("Admin reset email failed", error.message);
      return res.status(error.status === 429 ? 429 : 502).json({
        success: false,
        message: error.status === 429 ? "Too many emails sent. Wait a few minutes and try again." : "The email could not be sent.",
      });
    }
    await logAudit(req, {
      action: "user.password_reset_email",
      targetType: "user",
      targetId: id,
      detail: { targetEmail: profile.email, reason: why },
    });
    return res.json({ success: true, emailSent: true });
  }

  if (typeof password !== "string" || password.length < 8) {
    return res.status(400).json({ success: false, message: "Password must be at least 8 characters." });
  }
  if (password.length > 72) {
    return res.status(400).json({ success: false, message: "Password must be at most 72 characters." });
  }

  const { error } = await supabase.auth.admin.updateUserById(id, { password });
  if (error) return res.status(400).json({ success: false, message: error.message });

  await logAudit(req, {
    action: "user.password_set",
    targetType: "user",
    targetId: id,
    detail: { targetEmail: profile.email, reason: why },
  });
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Suspend / unsuspend a customer (admins with the Users section).
//
// Suspending bans the account in Supabase Auth, which refuses its sign-in,
// token refresh and every API call (code user_banned; the API answers
// ACCOUNT_SUSPENDED and the site shows a "your account is suspended" notice),
// at once, including tabs that are already open. Nothing is deleted: unsuspending lifts the ban
// and the customer signs in again as before. Who, when and why are kept on
// the account (app_metadata) and in the audit log. Staff accounts are refused.
// ---------------------------------------------------------------------------
const SUSPEND_FOR = "876000h"; // 100 years: until an admin lifts it

/** { at, reason, by } when the account is suspended, else null. */
async function suspensionOf(userId) {
  const { data, error } = await supabase.auth.admin.getUserById(userId);
  if (error || !data?.user) return null;
  const until = data.user.banned_until ? new Date(data.user.banned_until) : null;
  if (!until || until <= new Date()) return null;
  const m = data.user.app_metadata || {};
  return { at: m.suspended_at || null, reason: m.suspended_reason || null, by: m.suspended_by || null };
}

async function customerForStatusChange(req, res) {
  const { id } = req.params;
  if (id === req.user.id) {
    res.status(400).json({ success: false, message: "You can't suspend your own account." });
    return null;
  }
  const [{ data: isAdmin }, { data: isEmployee }, { data: profile, error }] = await Promise.all([
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
    supabase.from("employees").select("user_id").eq("user_id", id).maybeSingle(),
    supabase.from("profiles").select("id, email, full_name").eq("id", id).maybeSingle(),
  ]);
  if (isAdmin || isEmployee) {
    res.status(400).json({ success: false, message: "This is a staff account. Manage it under Employees or Admins instead." });
    return null;
  }
  if (error) {
    dbError(res, error);
    return null;
  }
  if (!profile) {
    res.status(404).json({ success: false, message: "Customer not found." });
    return null;
  }
  return profile;
}

router.post("/users/:id/suspend", async (req, res) => {
  const profile = await customerForStatusChange(req, res);
  if (!profile) return;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
  const { error } = await supabase.auth.admin.updateUserById(profile.id, {
    ban_duration: SUSPEND_FOR,
    app_metadata: { suspended_at: new Date().toISOString(), suspended_reason: reason || null, suspended_by: req.user.email || null },
  });
  if (error) return res.status(502).json({ success: false, message: "The account could not be suspended." });
  // Sessions are deliberately NOT ended: the ban already refuses every call
  // and refresh with user_banned, so an open tab gets ACCOUNT_SUSPENDED and
  // shows the notice at once. Ending them would turn that into a plain
  // "session expired" and the notice would only appear at the next sign-in.
  invalidatePlanCache(profile.id);
  await logAudit(req, {
    action: "user.suspend",
    targetType: "user",
    targetId: profile.id,
    detail: { targetEmail: profile.email, reason: reason || null },
  });
  return res.json({ success: true, suspended: await suspensionOf(profile.id) });
});

router.post("/users/:id/unsuspend", async (req, res) => {
  const profile = await customerForStatusChange(req, res);
  if (!profile) return;
  const { error } = await supabase.auth.admin.updateUserById(profile.id, {
    ban_duration: "none",
    app_metadata: { suspended_at: null, suspended_reason: null, suspended_by: null },
  });
  if (error) return res.status(502).json({ success: false, message: "The suspension could not be lifted." });
  await logAudit(req, {
    action: "user.unsuspend",
    targetType: "user",
    targetId: profile.id,
    detail: { targetEmail: profile.email },
  });
  return res.json({ success: true, suspended: null });
});

// ---------------------------------------------------------------------------
// DELETE /api/admin/users/:id — permanently delete a customer account.
//
// Super admins only, and the admin must type the customer's email to confirm.
// Staff accounts are refused (remove those under Employees / Admins).
// Deleting the auth user cascades in the database to the profile, resumes,
// saved jobs, applications, AI usage, support chat and its messages. Records
// the business must keep stay, with the link to the person cleared:
// manual_payments (payer name/email/phone are on the row), trial_claims (so a
// new account on the same phone gets no second free trial) and the audit log.
// Files in storage are not covered by the cascade, so they're removed first.
// ---------------------------------------------------------------------------
router.delete("/users/:id", async (req, res) => {
  const { id } = req.params;
  const { confirmEmail, reason } = req.body || {};
  const why = typeof reason === "string" ? reason.trim().slice(0, 500) || null : null;

  if (req.admin?.role !== "super_admin") {
    return res.status(403).json({ success: false, code: "ADMIN_PERMISSION", message: "Only a super admin can delete a customer." });
  }
  if (id === req.user.id) {
    return res.status(400).json({ success: false, message: "You can't delete your own account here." });
  }

  const [{ data: isAdmin }, { data: isEmployee }] = await Promise.all([
    supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle(),
    supabase.from("employees").select("user_id").eq("user_id", id).maybeSingle(),
  ]);
  if (isAdmin || isEmployee) {
    return res.status(400).json({
      success: false,
      message: "This is a staff account. Remove it under Employees or Admins instead.",
    });
  }

  const { data: profile, error: pErr } = await supabase
    .from("profiles")
    .select("id, email, full_name, plan, subscription_status, current_period_end")
    .eq("id", id)
    .maybeSingle();
  if (pErr) return dbError(res, pErr);
  if (!profile) return res.status(404).json({ success: false, message: "Customer not found." });

  const typed = String(confirmEmail || "").trim().toLowerCase();
  if (!typed || typed !== String(profile.email || "").trim().toLowerCase()) {
    return res.status(400).json({ success: false, message: "Type the customer's email address exactly to confirm." });
  }

  // Files first: once the user row is gone the paths can't be looked up.
  const [{ data: resumes }, { data: convs }] = await Promise.all([
    supabase.from("resumes").select("file_path").eq("user_id", id),
    supabase.from("chat_conversations").select("id").eq("customer_id", id),
  ]);
  const convIds = (convs || []).map((c) => c.id);
  let chatPaths = [];
  if (convIds.length) {
    const { data: msgs } = await supabase
      .from("chat_messages")
      .select("attachment")
      .in("conversation_id", convIds)
      .not("attachment", "is", null);
    chatPaths = (msgs || []).map((m) => m.attachment?.path).filter(Boolean);
  }
  const resumePaths = (resumes || []).map((r) => r.file_path).filter(Boolean);
  const fileErrors = [];
  const removeAll = async (bucket, paths) => {
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await supabase.storage.from(bucket).remove(paths.slice(i, i + 100));
      if (error) fileErrors.push(`${bucket}: ${error.message}`);
    }
  };
  await removeAll("resumes", resumePaths);
  await removeAll("avatars", [`${id}/avatar`]);
  await removeChatFiles(chatPaths);

  const { error: delErr } = await supabase.auth.admin.deleteUser(id);
  if (delErr) {
    console.error("Customer delete failed", delErr.message);
    return res.status(502).json({ success: false, message: "The account could not be deleted. Nothing else was changed except stored files." });
  }
  invalidatePlanCache(id);
  if (fileErrors.length) console.error("Customer delete: some files were not removed", fileErrors);

  await logAudit(req, {
    action: "user.delete",
    targetType: "user",
    targetId: id,
    detail: {
      targetEmail: profile.email,
      targetName: profile.full_name || null,
      plan: profile.plan || null,
      subscriptionStatus: profile.subscription_status || null,
      planEnds: profile.current_period_end || null,
      filesRemoved: resumePaths.length + chatPaths.length,
      fileErrors: fileErrors.length ? fileErrors : undefined,
      reason: why,
    },
  });
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Manual payments — cash, bank transfer, UPI etc. taken outside Razorpay.
// One row per agreed charge: total due, amount paid so far; the balance and
// status (unpaid / partial / paid) are computed by the database (0024).
// ---------------------------------------------------------------------------
const MANUAL_METHODS = ["cash", "bank_transfer", "upi", "cheque", "card", "other"];
const MANUAL_SELECT =
  "id, user_id, payer_name, payer_email, payer_phone, description, method, currency, total_amount, amount_paid, balance, status, due_date, paid_on, note, created_at, updated_at";

function manualPaymentRow(body, { partial = false } = {}) {
  const row = {};
  const text = (key, max) => {
    if (!(key in body)) return;
    const v = body[key];
    if (v != null && typeof v !== "string") throw new Error(`${key} must be text.`);
    row[key] = (v || "").trim().slice(0, max) || null;
  };
  const amount = (key) => {
    if (!(key in body)) return;
    const n = Number(body[key]);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${key.replace("_", " ")} must be a positive number.`);
    row[key] = Math.round(n * 100) / 100;
  };
  const date = (key) => {
    if (!(key in body)) return;
    const v = body[key];
    if (!v) return void (row[key] = null);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Error(`${key.replace("_", " ")} must be a date.`);
    row[key] = v;
  };

  text("payer_name", 120);
  text("payer_email", 254);
  text("payer_phone", 20);
  text("description", 200);
  text("note", 1000);
  amount("total_amount");
  amount("amount_paid");
  date("due_date");
  date("paid_on");
  if ("method" in body) {
    if (!MANUAL_METHODS.includes(body.method)) throw new Error("Choose a payment method from the list.");
    row.method = body.method;
  }
  if ("currency" in body) {
    const c = String(body.currency || "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw new Error("Currency must be a 3-letter code, e.g. USD.");
    row.currency = c;
  }
  if ("user_id" in body) row.user_id = body.user_id || null;

  if (!partial) {
    if (!row.payer_name) throw new Error("Payer name is required.");
    if (!(row.total_amount > 0)) throw new Error("Total amount must be more than 0.");
  }
  if (row.payer_name === null && partial) throw new Error("Payer name is required.");
  return row;
}

router.get("/manual-payments", async (req, res) => {
  const status = String(req.query.status || "");
  let query = supabase.from("manual_payments").select(MANUAL_SELECT).order("created_at", { ascending: false }).limit(500);
  if (["unpaid", "partial", "paid"].includes(status)) query = query.eq("status", status);
  const search = String(req.query.search || "").trim().slice(0, 100).replace(/[%,()*"'\\]/g, " ");
  if (search) query = query.or(`payer_name.ilike.%${search}%,payer_email.ilike.%${search}%,payer_phone.ilike.%${search}%`);

  const { data, error } = await query;
  if (error) {
    const missing = /manual_payments/.test(error.message);
    return res.status(missing ? 503 : 500).json({
      success: false,
      message: missing ? "Run supabase/migrations/0024_manual_payments.sql to enable manual payments." : error.message,
    });
  }
  const sum = (key) => Math.round(data.reduce((s, r) => s + Number(r[key] || 0), 0) * 100) / 100;
  return res.json({
    success: true,
    payments: data,
    summary: {
      count: data.length,
      totalDue: sum("total_amount"),
      collected: sum("amount_paid"),
      outstanding: sum("balance"),
      partialCount: data.filter((r) => r.status === "partial").length,
      unpaidCount: data.filter((r) => r.status === "unpaid").length,
    },
  });
});

router.post("/manual-payments", async (req, res) => {
  let row;
  try {
    row = manualPaymentRow(req.body || {});
  } catch (e) {
    return res.status(400).json({ success: false, message: e.message });
  }
  if ((row.amount_paid || 0) > row.total_amount) {
    return res.status(400).json({ success: false, message: "Amount paid can't be more than the total amount." });
  }
  const { data, error } = await supabase
    .from("manual_payments")
    .insert({ ...row, created_by: req.user.id })
    .select(MANUAL_SELECT)
    .single();
  if (error) return res.status(500).json({ success: false, message: error.message });
  await logAudit(req, {
    action: "manual_payment.create",
    targetType: "manual_payment",
    targetId: data.id,
    detail: { payer: data.payer_name, total: data.total_amount, paid: data.amount_paid, currency: data.currency, method: data.method },
  });
  return res.status(201).json({ success: true, payment: data });
});

router.patch("/manual-payments/:id", async (req, res) => {
  let row;
  try {
    row = manualPaymentRow(req.body || {}, { partial: true });
  } catch (e) {
    return res.status(400).json({ success: false, message: e.message });
  }
  if (Object.keys(row).length === 0) return res.status(400).json({ success: false, message: "Nothing to update." });

  const { data: before } = await supabase
    .from("manual_payments")
    .select(MANUAL_SELECT)
    .eq("id", req.params.id)
    .maybeSingle();
  if (!before) return res.status(404).json({ success: false, message: "Payment not found." });

  const total = row.total_amount ?? Number(before.total_amount);
  const paid = row.amount_paid ?? Number(before.amount_paid);
  if (!(total > 0)) return res.status(400).json({ success: false, message: "Total amount must be more than 0." });
  if (paid > total) return res.status(400).json({ success: false, message: "Amount paid can't be more than the total amount." });

  const { data, error } = await supabase
    .from("manual_payments")
    .update({ ...row, updated_at: new Date().toISOString() })
    .eq("id", req.params.id)
    .select(MANUAL_SELECT)
    .single();
  if (error) return res.status(500).json({ success: false, message: error.message });
  await logAudit(req, {
    action: "manual_payment.update",
    targetType: "manual_payment",
    targetId: data.id,
    detail: {
      payer: data.payer_name,
      before: { total: before.total_amount, paid: before.amount_paid, status: before.status },
      after: { total: data.total_amount, paid: data.amount_paid, status: data.status },
      changed: Object.keys(row),
    },
  });
  return res.json({ success: true, payment: data });
});

router.delete("/manual-payments/:id", async (req, res) => {
  const { data, error } = await supabase
    .from("manual_payments")
    .delete()
    .eq("id", req.params.id)
    .select("id, payer_name, total_amount, amount_paid, currency")
    .maybeSingle();
  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!data) return res.status(404).json({ success: false, message: "Payment not found." });
  await logAudit(req, {
    action: "manual_payment.delete",
    targetType: "manual_payment",
    targetId: data.id,
    detail: { payer: data.payer_name, total: data.total_amount, paid: data.amount_paid, currency: data.currency },
  });
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Internal jobs (postings the team adds by hand). The admin app used to write
// these straight to Supabase; it now only talks to this API.
// ---------------------------------------------------------------------------
function internalJobRow(body, { partial = false } = {}) {
  const row = {};
  const text = (key, max, { required = false } = {}) => {
    if (!(key in body)) {
      if (required && !partial) throw new Error(`${key} is required.`);
      return;
    }
    const v = body[key];
    if (v != null && typeof v !== "string") throw new Error(`${key} must be text.`);
    const clean = (v || "").trim().slice(0, max);
    if (required && !clean) throw new Error(`${key} is required.`);
    row[key] = clean || null;
  };
  text("title", 200, { required: true });
  text("description", 10000, { required: true });
  text("department", 120);
  text("location", 160);
  text("employment_type", 60);
  if ("apply_url" in body) {
    const v = body.apply_url;
    if (v) {
      let u;
      const bad = "Apply URL must be an https:// or mailto: link.";
      try {
        u = new URL(String(v).trim());
      } catch {
        throw new Error(bad);
      }
      if (!["https:", "http:", "mailto:"].includes(u.protocol)) throw new Error(bad);
      row.apply_url = u.href.slice(0, 2000);
    } else {
      row.apply_url = null;
    }
  }
  if ("skills" in body) {
    if (!Array.isArray(body.skills)) throw new Error("skills must be a list.");
    row.skills = body.skills
      .filter((s) => typeof s === "string")
      .map((s) => s.trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 40);
  }
  if ("is_active" in body) row.is_active = Boolean(body.is_active);
  return row;
}

router.get("/internal-jobs", async (req, res) => {
  const { data, error } = await supabase
    .from("internal_jobs")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) return res.status(500).json({ success: false, message: error.message });
  return res.json({ success: true, jobs: data || [] });
});

router.post("/internal-jobs", async (req, res) => {
  let row;
  try {
    row = internalJobRow(req.body || {});
  } catch (e) {
    return res.status(400).json({ success: false, message: e.message });
  }
  const { data, error } = await supabase
    .from("internal_jobs")
    .insert({ ...row, created_by: req.user.id })
    .select()
    .single();
  if (error) return res.status(500).json({ success: false, message: error.message });
  await logAudit(req, {
    action: "internal_job.create",
    targetType: "internal_job",
    targetId: data.id,
    detail: { title: data.title },
  });
  return res.status(201).json({ success: true, job: data });
});

router.patch("/internal-jobs/:id", async (req, res) => {
  let row;
  try {
    row = internalJobRow(req.body || {}, { partial: true });
  } catch (e) {
    return res.status(400).json({ success: false, message: e.message });
  }
  if (Object.keys(row).length === 0) {
    return res.status(400).json({ success: false, message: "Nothing to update." });
  }
  const { data, error } = await supabase
    .from("internal_jobs")
    .update({ ...row, updated_at: new Date().toISOString() })
    .eq("id", req.params.id)
    .select()
    .maybeSingle();
  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!data) return res.status(404).json({ success: false, message: "Posting not found." });
  await logAudit(req, {
    action: "internal_job.update",
    targetType: "internal_job",
    targetId: data.id,
    detail: { title: data.title, changed: Object.keys(row) },
  });
  return res.json({ success: true, job: data });
});

router.delete("/internal-jobs/:id", async (req, res) => {
  const { data, error } = await supabase
    .from("internal_jobs")
    .delete()
    .eq("id", req.params.id)
    .select("id, title")
    .maybeSingle();
  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!data) return res.status(404).json({ success: false, message: "Posting not found." });
  await logAudit(req, {
    action: "internal_job.delete",
    targetType: "internal_job",
    targetId: data.id,
    detail: { title: data.title },
  });
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// GET /api/admin/ai-usage — aggregate usage for monitoring/abuse detection.
// ---------------------------------------------------------------------------
router.get("/ai-usage", async (req, res) => {
  const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  // Migration 0016 adds provider/model/feature/cost. Ask for them, and fall
  // back to the original two columns if it hasn't been applied yet, so this
  // endpoint works either way.
  let rows;
  let hasAttribution = true;
  {
    const rich = await supabase
      .from("ai_usage")
      .select("user_id, used_at, provider, model, feature, input_tokens, output_tokens, cost_usd, success")
      .gte("used_at", since)
      .order("used_at", { ascending: false })
      .limit(20000);

    if (rich.error) {
      hasAttribution = false;
      const basic = await supabase
        .from("ai_usage")
        .select("user_id, used_at")
        .gte("used_at", since)
        .order("used_at", { ascending: false })
        .limit(20000);
      if (basic.error) return res.status(500).json({ success: false, message: basic.error.message });
      rows = basic.data || [];
    } else {
      rows = rich.data || [];
    }
  }

  // Daily totals for the trend chart.
  const dayKey = (iso) => iso.slice(0, 10);
  const byDay = new Map();
  for (const r of rows) {
    const k = dayKey(r.used_at);
    byDay.set(k, (byDay.get(k) || 0) + 1);
  }
  const trend = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, count]) => ({ date, count }));

  // Per-user totals, for a top-users table.
  const byUser = new Map();
  for (const r of rows) {
    byUser.set(r.user_id, (byUser.get(r.user_id) || 0) + 1);
  }
  const topUserIds = [...byUser.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);

  let topUsers = [];
  if (topUserIds.length) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("id, email, plan")
      .in("id", topUserIds.map(([id]) => id));
    const byId = Object.fromEntries((profiles || []).map((p) => [p.id, p]));
    topUsers = topUserIds.map(([id, count]) => ({
      id,
      email: byId[id]?.email || "(unknown)",
      plan: byId[id]?.plan || "none",
      count,
    }));
  }

  // Provider / feature / cost breakdown — empty until 0016 is applied and the
  // AI services start recording attribution.
  const tally = (key) => {
    const m = new Map();
    for (const r of rows) {
      const v = r[key];
      if (!v) continue;
      m.set(v, (m.get(v) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  };

  const totalCost = rows.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
  const failures = rows.filter((r) => r.success === false).length;
  // A call is "priced" only if we had a rate for its model. Reporting the
  // split stops a $0 total from reading as "these calls were free" when it
  // actually means "no rate configured for the model that served them".
  const attributed = rows.filter((r) => r.provider);
  const pricedCalls = rows.filter((r) => r.cost_usd != null).length;

  return res.json({
    success: true,
    days,
    total: rows.length,
    uniqueUsers: byUser.size,
    trend,
    topUsers,
    hasAttribution,
    byProvider: tally("provider"),
    byFeature: tally("feature"),
    byModel: tally("model"),
    totalCost: Math.round(totalCost * 10000) / 10000,
    pricedCalls,
    attributedCalls: attributed.length,
    failures,
    tokens: {
      input: rows.reduce((s, r) => s + (Number(r.input_tokens) || 0), 0),
      output: rows.reduce((s, r) => s + (Number(r.output_tokens) || 0), 0),
    },
  });
});

// ---------------------------------------------------------------------------
// GET /api/admin/collector-runs — job-engine run history (see
// job-engine/collectors/runLog.js, supabase/migrations/0015).
// ---------------------------------------------------------------------------
// One word for how a collector run went. "success" alone hid sources that ran
// fine but saved nothing (blocked, missing API key, empty feed).
function runStatus(r) {
  if (!r.finished_at) {
    return Date.now() - Date.parse(r.started_at) > 4 * 3600e3 ? "stalled" : "running";
  }
  if (r.success === false) return "failed";
  if (/^Skipped/i.test(r.error || "")) return "skipped";
  if (/^Blocked/i.test(r.error || "")) return "blocked";
  if (r.saved === 0) return "empty";
  return "ok";
}

router.get("/collector-runs", async (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));

  // "*" rather than a column list: new_jobs arrives with migration 0023 and
  // the page shouldn't break before it's applied.
  const { data: runs, error } = await jobsDb
    .from("collector_runs")
    .select("*")
    .order("started_at", { ascending: false })
    .limit(limit);

  if (error) return res.status(500).json({ success: false, message: error.message });

  const withStatus = (runs || []).map((r) => ({ ...r, status: runStatus(r) }));

  // Latest run per source, for a summary/health row per collector, plus how
  // many of that source's jobs were saved/refreshed in the last 24h — a real
  // number even for older runs that never recorded counts.
  const latestBySource = new Map();
  for (const r of withStatus) {
    if (!latestBySource.has(r.source)) latestBySource.set(r.source, r);
  }
  const since = isoDaysAgo(1);
  const stats = await jobSourceStats(since);
  // A count that still fails is null (unknown) rather than failing the page.
  const latest = await inBatches([...latestBySource.values()], 8, async (r) => {
    if (r.source === "cleanupExpiredJobs") return r;
    const seen24h = stats
      ? (stats.get(r.source)?.seen ?? 0)
      : await countRows("jobs", (q) => q.eq("source", r.source).gte("last_seen", since)).catch(() => null);
    const status = r.status === "ok" && seen24h === 0 ? "empty" : r.status;
    return { ...r, seen24h, status };
  });

  // When the collectors stop entirely (e.g. GitHub refuses to start the
  // scheduled runs), no run rows are written at all, so the per-source
  // statuses above still look fine. Say how long it has been instead.
  const lastRunAt = withStatus[0]?.started_at || null;
  const hoursSinceLastRun = lastRunAt ? Math.round((Date.now() - Date.parse(lastRunAt)) / 3600e3) : null;

  return res.json({
    success: true,
    runs: withStatus,
    latestBySource: latest,
    lastRunAt,
    hoursSinceLastRun,
  });
});

// ---------------------------------------------------------------------------
// GET /api/admin/jobs — search/moderate the scraped job pool.
//
// The pool is ~60k rows and had no admin surface at all: a junk or broken
// listing could only be found and removed through the Supabase SQL editor.
// ---------------------------------------------------------------------------
router.get("/jobs", async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 25));
  const search = (req.query.search || "").trim();
  const source = (req.query.source || "").trim();
  const status = (req.query.status || "").trim(); // active | inactive | ''
  const from = (page - 1) * pageSize;

  let query = jobsDb
    .from("jobs")
    .select("id, title, company, location, source, apply_url, salary, employment_type, is_active, posted_date, last_seen, created_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, from + pageSize - 1);

  if (search) {
    // Escape PostgREST's or() delimiters so a comma or paren in the search
    // term can't break out of the filter expression.
    const safe = search.slice(0, 100).replace(/[%,()*"'\\]/g, " ");
    query = query.or(`title.ilike.%${safe}%,company.ilike.%${safe}%`);
  }
  if (source) query = query.eq("source", source);
  if (status === "active") query = query.eq("is_active", true);
  if (status === "inactive") query = query.eq("is_active", false);

  const { data, error, count } = await query;
  if (error) return res.status(500).json({ success: false, message: error.message });

  return res.json({ success: true, jobs: data || [], page, pageSize, total: count ?? 0 });
});

// ---------------------------------------------------------------------------
// GET /api/admin/jobs/sources — per-source counts, for the moderation filter
// and for spotting a collector that has stopped contributing.
// ---------------------------------------------------------------------------
router.get("/jobs/sources", async (req, res) => {
  // PostgREST caps a result set at ~1000 rows no matter what .limit() says, so
  // scanning `jobs` for distinct sources silently returns only the handful
  // that appear in the newest 1000 rows. collector_runs has exactly one row
  // per collector run and is small, so it's the reliable list of source names;
  // the newest slice of `jobs` then catches anything that never logged a run.
  // The grouped stats already list every source in jobs; the newest-jobs
  // scan below is only needed when they're unavailable.
  const [runs, stats] = await Promise.all([
    jobsDb.from("collector_runs").select("source").limit(1000),
    jobSourceStats(isoDaysAgo(1)),
  ]);
  const recent = stats
    ? { data: [] }
    : await jobsDb.from("jobs").select("source").order("created_at", { ascending: false }).limit(1000);
  if (runs.error && recent.error) {
    return res.status(500).json({ success: false, message: runs.error.message });
  }

  const names = [
    ...new Set([...(runs.data || []), ...(recent.data || []), ...(stats ? [...stats.keys()].map((source) => ({ source })) : [])].map((r) => r.source).filter(Boolean)),
  ].sort();
  if (stats) {
    return res.json({
      success: true,
      sources: names.map((name) => ({ source: name, total: stats.get(name)?.total ?? 0, active: stats.get(name)?.active ?? 0 })),
    });
  }
  // A count that still fails is null (unknown) rather than failing the list.
  const safeCount = (apply) => countRows("jobs", apply).catch(() => null);
  const sources = await inBatches(names, 8, async (name) => ({
    source: name,
    total: await safeCount((q) => q.eq("source", name)),
    active: await safeCount((q) => q.eq("source", name).eq("is_active", true)),
  }));

  return res.json({ success: true, sources });
});

// ---------------------------------------------------------------------------
// PATCH /api/admin/jobs/:id — hide or restore a single listing.
// ---------------------------------------------------------------------------
router.patch("/jobs/:id", async (req, res) => {
  const { id } = req.params;
  const { is_active } = req.body || {};
  if (typeof is_active !== "boolean") {
    return res.status(400).json({ success: false, message: "is_active (boolean) is required." });
  }

  const { data, error } = await jobsDb
    .from("jobs")
    .update({ is_active })
    .eq("id", id)
    .select("id, title, company, is_active")
    .maybeSingle();

  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!data) return res.status(404).json({ success: false, message: "Job not found." });

  await logAudit(req, {
    action: is_active ? "job.activate" : "job.deactivate",
    targetType: "job",
    targetId: id,
    detail: { title: data.title, company: data.company },
  });

  return res.json({ success: true, job: data });
});

// ---------------------------------------------------------------------------
// POST /api/admin/jobs/bulk — deactivate several listings at once.
// ---------------------------------------------------------------------------
router.post("/jobs/bulk", async (req, res) => {
  const { ids, is_active } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, message: "ids must be a non-empty array." });
  }
  if (ids.length > 500) {
    return res.status(400).json({ success: false, message: "At most 500 jobs per request." });
  }
  if (typeof is_active !== "boolean") {
    return res.status(400).json({ success: false, message: "is_active (boolean) is required." });
  }

  const { data, error } = await jobsDb
    .from("jobs")
    .update({ is_active })
    .in("id", ids)
    .select("id");

  if (error) return res.status(500).json({ success: false, message: error.message });

  await logAudit(req, {
    action: is_active ? "job.bulk_activate" : "job.bulk_deactivate",
    targetType: "job",
    targetId: null,
    detail: { count: data?.length || 0, ids: ids.slice(0, 50) },
  });

  return res.json({ success: true, updated: data?.length || 0 });
});

// ---------------------------------------------------------------------------
// GET /api/admin/users/:id — everything about one account, for support.
// ---------------------------------------------------------------------------
router.get("/users/:id", async (req, res) => {
  const { id } = req.params;

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) return res.status(500).json({ success: false, message: error.message });
  if (!profile) return res.status(404).json({ success: false, message: "User not found." });

  const [resumes, applications, saved, preferences, aiUsage] = await Promise.all([
    supabase
      .from("resumes")
      .select("id, file_name, uploaded_at, extracted_skills, ai_analysis")
      .eq("user_id", id)
      .order("uploaded_at", { ascending: false })
      .limit(20),
    supabase
      .from("applications")
      .select("id, company, role, status, match_score, applied_at")
      .eq("user_id", id)
      .order("applied_at", { ascending: false })
      .limit(50),
    supabase.from("saved_jobs").select("job_id, created_at").eq("user_id", id).limit(50),
    supabase.from("user_job_preferences").select("*").eq("user_id", id).maybeSingle(),
    supabase
      .from("ai_usage")
      .select("used_at")
      .eq("user_id", id)
      .order("used_at", { ascending: false })
      .limit(200),
  ]);

  // Keep the response small: the analysis blob is large, so send only the
  // headline scores the support view actually shows.
  const resumeRows = (resumes.data || []).map((r) => ({
    id: r.id,
    file_name: r.file_name,
    uploaded_at: r.uploaded_at,
    skillCount: (r.extracted_skills || []).length,
    resume_score: r.ai_analysis?.resume_score ?? null,
    ats_score: r.ai_analysis?.ats_score ?? null,
  }));

  return res.json({
    success: true,
    profile: { ...profile, suspended: await suspensionOf(id) },
    resumes: resumeRows,
    applications: applications.data || [],
    savedJobs: saved.data || [],
    preferences: preferences.data || null,
    aiUsage: {
      total: (aiUsage.data || []).length,
      last30d: (aiUsage.data || []).filter((r) => r.used_at >= isoDaysAgo(30)).length,
      lastUsedAt: aiUsage.data?.[0]?.used_at || null,
    },
  });
});

// ---------------------------------------------------------------------------
// GET /api/admin/audit-log — who did what.
// ---------------------------------------------------------------------------
router.get("/audit-log", async (req, res) => {
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
  const action = (req.query.action || "").trim();

  let query = supabase
    .from("admin_audit_log")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (action) query = query.eq("action", action);

  const { data, error } = await query;
  if (error) {
    if (isMissingTable(error.message)) {
      return res.status(503).json({
        success: false,
        code: "MIGRATION_REQUIRED",
        message: "Run supabase/migrations/0016_admin_audit_and_ai_usage.sql to enable the audit log.",
      });
    }
    return res.status(500).json({ success: false, message: error.message });
  }

  return res.json({ success: true, entries: data || [] });
});

// ---------------------------------------------------------------------------
// GET /api/admin/subscriptions/expiring — renewals and silent lapses.
//
// current_period_end is only meaningful now that /verify stamps it (B5); this
// surfaces accounts about to expire, plus the ones already past their period
// end but still marked active — those are getting access they stopped paying
// for, and nothing else in the app reports them.
// ---------------------------------------------------------------------------
router.get("/subscriptions/expiring", async (req, res) => {
  const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30));
  const now = new Date().toISOString();
  const horizon = new Date(Date.now() + days * DAY_MS).toISOString();

  const [upcoming, lapsed] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, full_name, plan, billing_cycle, subscription_status, current_period_end")
      .in("subscription_status", ACTIVE_STATUSES)
      .gte("current_period_end", now)
      .lte("current_period_end", horizon)
      .order("current_period_end", { ascending: true }),
    supabase
      .from("profiles")
      .select("id, email, full_name, plan, billing_cycle, subscription_status, current_period_end")
      .in("subscription_status", ACTIVE_STATUSES)
      .lt("current_period_end", now)
      .order("current_period_end", { ascending: true }),
  ]);

  if (upcoming.error) return res.status(500).json({ success: false, message: upcoming.error.message });

  return res.json({
    success: true,
    days,
    upcoming: upcoming.data || [],
    lapsed: lapsed.data || [],
  });
});

// ---------------------------------------------------------------------------
// Admin accounts and roles (super admins only: see adminPermissions.js).
// A super admin reaches every section and manages admins; a sub-admin
// ("admin") reaches only the sections in `permissions`.
// ---------------------------------------------------------------------------
const ADMIN_ROLES = ["super_admin", "admin"];

async function adminRows() {
  let { data, error } = await supabase.from("admins").select("user_id, created_at, role, permissions");
  if (error && /role|permissions|column/i.test(error.message || "")) {
    ({ data, error } = await supabase.from("admins").select("user_id, created_at"));
  }
  return { data: data || [], error };
}

async function superAdminCount() {
  const { data } = await adminRows();
  return data.filter((a) => (a.role || "super_admin") === "super_admin").length;
}

router.get("/admins", async (req, res) => {
  const { data, error } = await adminRows();
  if (error) return res.status(500).json({ success: false, message: error.message });

  // Names and emails, including staff accounts that have no customer profile.
  let people = await staffDirectory().catch(() => new Map());
  if (data.some((a) => !people.has(a.user_id))) {
    clearStaffDirectory(); // someone was added outside this API process
    people = await staffDirectory().catch(() => new Map());
  }

  return res.json({
    success: true,
    sections: ASSIGNABLE_SECTIONS,
    admins: data.map((a) => ({
      user_id: a.user_id,
      created_at: a.created_at,
      role: a.role || "super_admin",
      permissions: cleanPermissions(a.permissions),
      email: people.get(a.user_id)?.email || "(unknown)",
      full_name: people.get(a.user_id)?.name || null,
      isSelf: a.user_id === req.user.id,
    })),
  });
});

// POST /api/admin/admins — make someone an admin. An existing account keeps
// its own password. A new email gets a staff account: they're emailed a link to
// create their password, or, when `password` is sent, they use that instead.
router.post("/admins", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: "Enter a valid email address." });
  }
  const role = req.body?.role || "admin";
  if (!ADMIN_ROLES.includes(role)) return res.status(400).json({ success: false, message: "Unknown role." });
  const permissions = role === "super_admin" ? [] : cleanPermissions(req.body?.permissions);

  const password = req.body?.password || null;
  const problem = password && adminPasswordProblem(password);
  if (problem) return res.status(400).json({ success: false, message: problem });

  let userId = await findAccountId(email);
  const created = !userId;
  if (created) {
    const account = await createStaffAccount(email, { password });
    if (account.error) return res.status(400).json({ success: false, message: account.error });
    userId = account.userId;
  }
  // An unconfirmed sign-up is treated like a new account (its password is replaced).
  let fresh = created;
  if (!created) {
    const { secured, error: secErr } = await secureUnconfirmedAccount(userId, password);
    if (secErr) return res.status(502).json({ success: false, message: secErr });
    fresh = secured;
  }
  const passwordSet = fresh && Boolean(password);

  const { error } = await supabase.from("admins").insert({ user_id: userId, role, permissions });
  if (error) {
    // Don't leave a usable login behind for someone who isn't an admin.
    if (created) await supabase.auth.admin.deleteUser(userId).catch(() => {});
    if (/duplicate key/i.test(error.message)) {
      return res.status(409).json({ success: false, message: "That user is already an admin." });
    }
    return res.status(500).json({ success: false, message: error.message });
  }
  const emailSent = fresh && !password ? (await sendStaffPasswordLink(email, "admin")).ok : null;

  await logAudit(req, {
    action: "admin.grant",
    targetType: "admin",
    targetId: userId,
    detail: { email, role, permissions, created, passwordSet, emailSent },
  });

  return res.json({ success: true, created, passwordSet, emailSent, admin: { user_id: userId, email, role, permissions } });
});

// The admin a sign-in change is aimed at, or null after answering. Your own
// password and authenticator are changed under your own profile instead.
async function otherAdmin(req, res) {
  const { id } = req.params;
  if (id === req.user.id) {
    res.status(400).json({ success: false, message: "You can't do this to your own account here. Ask another super admin." });
    return null;
  }
  const { data: row } = await supabase.from("admins").select("user_id").eq("user_id", id).maybeSingle();
  if (!row) {
    res.status(404).json({ success: false, message: "Not an admin." });
    return null;
  }
  const { data } = await supabase.auth.admin.getUserById(id);
  return { id, email: data?.user?.email || null };
}

// POST /api/admin/admins/:id/password — a new password for another admin.
// Signs them out everywhere; their authenticator app stays as it is.
router.post("/admins/:id/password", async (req, res) => {
  const problem = adminPasswordProblem(req.body?.password);
  if (problem) return res.status(400).json({ success: false, message: problem });
  const target = await otherAdmin(req, res);
  if (!target) return undefined;

  const { error } = await supabase.auth.admin.updateUserById(target.id, { password: req.body.password, email_confirm: true });
  if (error) return res.status(400).json({ success: false, message: error.message });
  await endSessions(target.id).catch((e) => console.error("Sign-out after password change failed", e.message));
  await logAudit(req, { action: "admin.password_set", targetType: "admin", targetId: target.id, detail: { email: target.email } });
  return res.json({ success: true });
});

// POST /api/admin/admins/:id/invite — email them a link to set a password.
router.post("/admins/:id/invite", async (req, res) => {
  const target = await otherAdmin(req, res);
  if (!target) return undefined;
  const sent = target.email ? await sendStaffPasswordLink(target.email, "admin") : { ok: false };
  if (!sent.ok) {
    return res.status(sent.limited ? 429 : 502).json({
      success: false,
      message: sent.limited ? "Too many emails sent. Wait a few minutes and try again." : "The email could not be sent.",
    });
  }
  await logAudit(req, { action: "admin.invite", targetType: "admin", targetId: target.id, detail: { email: target.email } });
  return res.json({ success: true });
});

// POST /api/admin/admins/:id/reset-mfa — lost or new phone. They set up an
// authenticator again at their next sign-in.
router.post("/admins/:id/reset-mfa", async (req, res) => {
  const target = await otherAdmin(req, res);
  if (!target) return undefined;
  const { removed, error } = await removeTwoStep(target.id);
  if (error) return res.status(502).json({ success: false, message: error });
  await logAudit(req, { action: "admin.reset_mfa", targetType: "admin", targetId: target.id, detail: { email: target.email, removed } });
  return res.json({ success: true, removed });
});

// PATCH /api/admin/admins/:id — change an admin's role or sections.
router.patch("/admins/:id", async (req, res) => {
  const { id } = req.params;
  const role = req.body?.role;
  if (!ADMIN_ROLES.includes(role)) return res.status(400).json({ success: false, message: "Unknown role." });
  const permissions = role === "super_admin" ? [] : cleanPermissions(req.body?.permissions);

  const { data: before } = await supabase.from("admins").select("role, permissions").eq("user_id", id).maybeSingle();
  if (!before) return res.status(404).json({ success: false, message: "Not an admin." });

  // Never leave the portal without a super admin, and don't let someone
  // demote themselves by accident (another super admin can).
  if ((before.role || "super_admin") === "super_admin" && role !== "super_admin") {
    if (id === req.user.id) {
      return res.status(400).json({ success: false, message: "You can't remove your own super admin role. Ask another super admin." });
    }
    if ((await superAdminCount()) <= 1) {
      return res.status(400).json({ success: false, message: "Can't demote the last super admin." });
    }
  }

  const { error } = await supabase.from("admins").update({ role, permissions }).eq("user_id", id);
  if (error) return res.status(500).json({ success: false, message: error.message });

  await logAudit(req, {
    action: "admin.update",
    targetType: "admin",
    targetId: id,
    detail: { before, after: { role, permissions } },
  });

  return res.json({ success: true, admin: { user_id: id, role, permissions } });
});

router.delete("/admins/:id", async (req, res) => {
  const { id } = req.params;

  // Refuse to remove yourself, and refuse to leave no super admin — either
  // one locks everybody out with no way back in but the SQL editor.
  if (id === req.user.id) {
    return res.status(400).json({ success: false, message: "You can't remove your own admin access." });
  }
  const { data: target } = await supabase.from("admins").select("role").eq("user_id", id).maybeSingle();
  if ((target?.role || "super_admin") === "super_admin" && (await superAdminCount()) <= 1) {
    return res.status(400).json({ success: false, message: "Can't remove the last super admin." });
  }

  const { error } = await supabase.from("admins").delete().eq("user_id", id);
  if (error) return res.status(500).json({ success: false, message: error.message });

  await logAudit(req, { action: "admin.revoke", targetType: "admin", targetId: id, detail: {} });

  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// POST /api/admin/collectors/trigger — kick the job-engine workflow.
//
// The collectors live in their own repo (github.com/aifagen196-git/collectors)
// and run on a schedule, so the only way to force a run was the GitHub UI.
// Needs GITHUB_TOKEN (a PAT with `actions: write` on that repo).
// ---------------------------------------------------------------------------
router.post("/collectors/trigger", async (req, res) => {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.COLLECTORS_REPO || "aifagen196-git/collectors";
  const workflow = process.env.COLLECTORS_WORKFLOW || "job-engine.yml";
  const ref = process.env.COLLECTORS_REF || "main";

  if (!token) {
    return res.status(503).json({
      success: false,
      message: "GITHUB_TOKEN is not set on the server — add a PAT with actions:write to trigger runs.",
    });
  }

  const url = `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`;
  let ghRes;
  try {
    ghRes = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref }),
    });
  } catch (e) {
    return res.status(502).json({ success: false, message: `Could not reach GitHub: ${e.message}` });
  }

  if (!ghRes.ok) {
    const body = await ghRes.text().catch(() => "");
    return res.status(502).json({
      success: false,
      message: `GitHub refused the dispatch (${ghRes.status}). ${body.slice(0, 300)}`,
    });
  }

  await logAudit(req, {
    action: "collectors.trigger",
    targetType: "workflow",
    targetId: `${repo}/${workflow}`,
    detail: { ref },
  });

  return res.json({ success: true, message: `Dispatched ${workflow} on ${repo}@${ref}.` });
});

// ---------------------------------------------------------------------------
// GET /api/admin/system-health — which integrations are actually configured.
//
// Keys are reported as configured/absent only; no key material is returned.
// ---------------------------------------------------------------------------
router.get("/system-health", async (req, res) => {
  const present = (v) => Boolean(v && v.trim());
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  const checks = [
    {
      name: "Supabase",
      ok: present(process.env.SUPABASE_URL) && present(process.env.SUPABASE_SERVICE_ROLE_KEY),
      detail: present(process.env.SUPABASE_URL) ? process.env.SUPABASE_URL : "SUPABASE_URL not set",
    },
    {
      name: "Razorpay keys",
      ok: present(process.env.RAZORPAY_KEY_ID) && present(process.env.RAZORPAY_KEY_SECRET),
      detail: present(process.env.RAZORPAY_KEY_ID)
        ? `${process.env.RAZORPAY_KEY_ID.startsWith("rzp_live") ? "LIVE" : "test"} mode`
        : "not configured",
    },
    {
      name: "Razorpay webhook secret",
      ok: present(webhookSecret) && webhookSecret !== "REPLACE_WITH_RAZORPAY_WEBHOOK_SECRET",
      detail:
        !present(webhookSecret) || webhookSecret === "REPLACE_WITH_RAZORPAY_WEBHOOK_SECRET"
          ? "placeholder — webhook events are rejected"
          : "configured",
    },
    {
      name: "Claude (Anthropic)",
      ok: present(process.env.ANTHROPIC_API_KEY),
      detail: present(process.env.ANTHROPIC_API_KEY) ? "configured" : "not set — falls through to Groq",
    },
    {
      name: "Groq",
      ok: present(process.env.GROQ_API_KEY),
      detail: present(process.env.GROQ_API_KEY)
        ? `model: ${process.env.GROQ_MODEL || `${GROQ_DEFAULT_MODEL} (default)`}`
        : "not set",
    },
    {
      name: "Gemini",
      ok: present(process.env.GEMINI_API_KEY),
      detail: present(process.env.GEMINI_API_KEY) ? "configured" : "not set",
    },
    {
      name: "Embeddings (OpenAI)",
      ok: present(process.env.EMBEDDINGS_API_KEY),
      detail: present(process.env.EMBEDDINGS_API_KEY) ? "configured" : "disabled — semantic ranking off",
    },
  ];

  // Is the audit table actually there? A HEAD request answers 204 with no
  // error even when the table is missing, so this has to be a real select.
  const { error: auditErr } = await supabase.from("admin_audit_log").select("id").limit(1);
  checks.push({
    name: "Audit log table",
    ok: !auditErr,
    detail: auditErr
      ? "missing — run supabase/migrations/0016 to enable audit logging"
      : "ready",
  });

  return res.json({
    success: true,
    env: process.env.NODE_ENV || "development",
    checks,
    aiChain: ["Claude", "Groq", "Gemini"].filter((_, i) =>
      [process.env.ANTHROPIC_API_KEY, process.env.GROQ_API_KEY, process.env.GEMINI_API_KEY][i],
    ),
  });
});

export default router;
