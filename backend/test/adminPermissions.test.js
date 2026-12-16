import test from "node:test";
import assert from "node:assert/strict";
import { sectionFor, adminCan, cleanPermissions, requireAdminSection } from "../src/middleware/adminPermissions.js";

const superAdmin = { role: "super_admin", permissions: [] };
const support = { role: "admin", permissions: ["users", "jobs"] };

test("routes map to their portal section", () => {
  assert.equal(sectionFor("/overview"), "dashboard");
  assert.equal(sectionFor("/users/abc/password"), "users");
  assert.equal(sectionFor("/manual-payments/1"), "payments");
  assert.equal(sectionFor("/subscriptions/expiring"), "payments");
  assert.equal(sectionFor("/collectors/trigger"), "collectors");
  assert.equal(sectionFor("/admins/abc"), "super_admin");
  assert.equal(sectionFor("/support/conversations"), "support");
  assert.equal(sectionFor("/support"), "support");
  assert.equal(sectionFor("/assignments"), "assignments");
  assert.equal(sectionFor("/employees/abc/reset-mfa"), "employees");
  // A route nobody mapped is closed to sub-admins.
  assert.equal(sectionFor("/something-new"), "super_admin");
});

test("super admins reach everything, sub-admins only their sections", () => {
  for (const s of ["dashboard", "payments", "users", "super_admin"]) assert.ok(adminCan(superAdmin, s), s);
  assert.ok(adminCan(support, "users"));
  assert.ok(adminCan(support, "jobs"));
  assert.ok(!adminCan(support, "payments"));
  assert.ok(!adminCan(support, "super_admin"));
  assert.ok(adminCan(support, "*"));
  // Every admin manages employees; that needs no tick.
  assert.ok(adminCan({ role: "admin", permissions: [] }, "employees"));
  assert.ok(!adminCan({ role: "admin", permissions: [] }, "attendance"));
  assert.ok(!adminCan(null, "employees"));
  assert.ok(!adminCan(null, "users"));
});

test("unknown section names are dropped", () => {
  assert.deepEqual(cleanPermissions(["users", "users", "root", "employees", "payments"]), ["users", "payments"]);
  assert.deepEqual(cleanPermissions("users"), []);
});

test("the guard answers 403 with a reason", () => {
  let status = 0, body = null, nextCalled = false;
  const res = { status(c) { status = c; return this; }, json(b) { body = b; return this; } };
  requireAdminSection({ path: "/payments", admin: support }, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(status, 403);
  assert.equal(body.code, "ADMIN_PERMISSION");
  requireAdminSection({ path: "/users", admin: support }, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
