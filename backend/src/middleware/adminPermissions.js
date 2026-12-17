// Admin roles (migration 0036): a super admin reaches everything, including
// managing other admins; a sub-admin ("admin") only the sections in their
// `permissions` list, plus the ones every admin has (ALWAYS_SECTIONS).
// requireAdmin puts { role, permissions } on req.admin.

export const ADMIN_SECTIONS = [
  "dashboard",
  "users",
  "payments",
  "jobs",
  "internal_jobs",
  "collectors",
  "ai_usage",
  "audit_log",
  "system",
  "employees",
  "attendance",
  "assignments",
  "support",
  "announcements",
];

// Every admin manages employees, whatever else they were given.
export const ALWAYS_SECTIONS = ["employees"];

// What a super admin can choose to give a sub-admin.
export const ASSIGNABLE_SECTIONS = ADMIN_SECTIONS.filter((s) => !ALWAYS_SECTIONS.includes(s));

// Route path (inside /api/admin) -> section. First match wins. A path that
// matches nothing is super-admin only, so a new route is closed by default
// until it is given a section here.
const ROUTE_SECTIONS = [
  [/^\/me$/, "*"],
  [/^\/admins(\/|$)/, "super_admin"],
  [/^\/overview$/, "dashboard"],
  [/^\/(payments|manual-payments|subscriptions)(\/|$)/, "payments"],
  [/^\/users(\/|$)/, "users"],
  [/^\/internal-jobs(\/|$)/, "internal_jobs"],
  [/^\/jobs(\/|$)/, "jobs"],
  [/^\/(collector-runs|collectors)(\/|$)/, "collectors"],
  [/^\/ai-usage(\/|$)/, "ai_usage"],
  [/^\/audit-log(\/|$)/, "audit_log"],
  [/^\/system-health(\/|$)/, "system"],
  [/^\/employees(\/|$)/, "employees"],
  [/^\/attendance(\/|$)/, "attendance"],
  [/^\/assignments(\/|$)/, "assignments"],
  [/^\/support(\/|$)/, "support"],
  [/^\/announcements(\/|$)/, "announcements"],
];

export function sectionFor(path) {
  for (const [re, section] of ROUTE_SECTIONS) if (re.test(path)) return section;
  return "super_admin";
}

export function adminCan(admin, section) {
  if (!admin) return false;
  if (admin.role === "super_admin") return true;
  if (section === "*" || ALWAYS_SECTIONS.includes(section)) return true;
  if (section === "super_admin") return false;
  return Array.isArray(admin.permissions) && admin.permissions.includes(section);
}

/** Router-level guard: checks the requested path's section for req.admin. */
export function requireAdminSection(req, res, next) {
  const section = sectionFor(req.path);
  if (adminCan(req.admin, section)) return next();
  return res.status(403).json({
    success: false,
    code: "ADMIN_PERMISSION",
    message:
      section === "super_admin"
        ? "Only a super admin can do this."
        : "Your admin role doesn't include this section. Ask a super admin for access.",
  });
}

/** Keeps only sections that can be given, without duplicates. */
export function cleanPermissions(list) {
  return [...new Set((Array.isArray(list) ? list : []).filter((s) => ASSIGNABLE_SECTIONS.includes(s)))];
}
