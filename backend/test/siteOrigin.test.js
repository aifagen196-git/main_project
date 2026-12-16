import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { siteOrigin, staffPortalFor } from "../src/utils/siteOrigin.js";

const KEYS = ["NODE_ENV", "CORS_ORIGIN", "TEAM_PORTAL_URL", "ADMIN_PORTAL_URL", "SITE_URL"];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  process.env.NODE_ENV = "production";
  process.env.CORS_ORIGIN = "https://aifagenlabs.com,https://www.aifagenlabs.com";
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("email links: customers go back to the website they used", () => {
  assert.equal(siteOrigin("https://www.aifagenlabs.com"), "https://www.aifagenlabs.com");
});

test("email links: employees go back to the portal, with or without TEAM_PORTAL_URL", () => {
  assert.equal(siteOrigin("https://team.aifagenlabs.com"), "https://team.aifagenlabs.com");
  process.env.TEAM_PORTAL_URL = "https://staff.example.org/";
  assert.equal(siteOrigin("https://staff.example.org"), "https://staff.example.org");
  assert.equal(siteOrigin("https://team.aifagenlabs.com"), "https://aifagenlabs.com");
});

test("email links: any other site, or none, falls back to the website", () => {
  assert.equal(siteOrigin("https://evil.example"), "https://aifagenlabs.com");
  assert.equal(siteOrigin("https://team.aifagenlabs.com.evil.example"), "https://aifagenlabs.com");
  assert.equal(siteOrigin("http://localhost:5175"), "https://aifagenlabs.com");
  assert.equal(siteOrigin(undefined), "https://aifagenlabs.com");
});

test("email links: admins go back to the admin console", () => {
  assert.equal(siteOrigin("https://admin.aifagenlabs.com"), "https://admin.aifagenlabs.com");
  assert.equal(staffPortalFor("https://admin.aifagenlabs.com"), "admin");
  assert.equal(staffPortalFor("https://team.aifagenlabs.com"), "team");
  assert.equal(staffPortalFor("https://aifagenlabs.com"), null);
  assert.equal(staffPortalFor("http://localhost:5174"), null); // production
});
