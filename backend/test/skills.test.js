import test from "node:test";
import assert from "node:assert/strict";
import { extractSkills, normalizeSkills } from "../src/knowledge/skills.js";

test("skills from the site's other areas are detected", () => {
  const text =
    "Help desk technician: support Windows Server, Active Directory and Microsoft 365, tickets in ServiceNow. " +
    "SAP ABAP and Fiori developer. Salesforce Apex, SOQL and Lightning Web Components. " +
    "Snowflake, Databricks and Informatica ETL, reports in SSRS. Cypress and Playwright tests. " +
    "Okta SSO, CrowdStrike EDR, NIST and SOC 2. iOS and Kotlin apps.";
  const found = new Set(extractSkills(text));
  for (const s of ["Help Desk", "Windows Server", "Active Directory", "Microsoft 365", "ServiceNow",
    "ABAP", "Fiori", "Salesforce", "Apex", "SOQL", "Lightning Web Components", "Snowflake",
    "Databricks", "Informatica", "ETL", "SSRS", "Cypress", "Playwright", "Okta", "SSO",
    "CrowdStrike", "EDR", "NIST", "SOC 2", "iOS", "Kotlin"]) {
    assert.ok(found.has(s), s);
  }
});

test("everyday words are not read as skills", () => {
  const found = extractSkills(
    "I am at the helm of a hive of activity; the rag was in the sketch. We go to market fast. Contact the cisco ios team.",
  );
  for (const s of ["IAM", "Helm", "Hive", "RAG", "Sketch", "Go", "iOS"]) assert.ok(!found.includes(s), s);
});

test("new aliases collapse to one skill", () => {
  assert.deepEqual(normalizeSkills(["Office 365", "M365"]), normalizeSkills(["Microsoft 365"]));
  assert.deepEqual(normalizeSkills(["PLSQL"]), normalizeSkills(["PL/SQL"]));
  assert.deepEqual(normalizeSkills(["vSphere"]), normalizeSkills(["VMware"]));
});
