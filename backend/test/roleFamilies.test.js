import test from "node:test";
import assert from "node:assert/strict";
import { inferRoleFamily, inferRoleFamilyFromResume, TITLE_ONLY_FAMILIES } from "../src/services/matching/scoreMatch.js";

// Real titles from the live job pool (2026-11-17), grouped by the family the
// feed must put them in.
const CASES = {
  "it-support": ["IT Help Desk Technician", "Desktop Support", "Support Engineer 2", "IT Field Technician - On Call - Eugene, OR", "Senior Technical Support Engineer"],
  "data-center": ["Data Center Technician - Sandusky, OH", "Data Center Operations Manager", "Lead Data Center Support Services Technician"],
  "systems-administration": ["Senior Systems Administrator", "Senior IT Systems Engineer", "CommVault Systems Engineer", "Linux Administrator"],
  "database-administration": ["Oracle DBA", "Senior SQL Server DBA", "Database Administrator", "MongoDB Developer"],
  sap: ["Sr SAP ABAP Developer", "SAP Basis Administrator (Hybrid)", "SAP S/4HANA FSCM Senior Consultant"],
  salesforce: ["Salesforce Technical Architect", "Senior Salesforce Engineer (Hybrid)"],
  servicenow: ["ServiceNow Developer", "ServiceNow Technical Architect"],
  workday: ["Workday Integrations Developer"],
  erp: ["NETSUITE DEVELOPER", "Peoplesoft Application Developer", "Sr Dynamics 365 App Developer (remote)"],
  "project-management": ["Scrum Master", "Senior Technical Program Manager, Data Center Infrastructure", "IT Project Coordinator", "Software Project Manager"],
  "product-management": ["Senior Product Manager, Developer Experience", "Software Product Manager"],
  "qa-testing": ["QA Automation Engineer", "Manual QA tester", "Senior Software Quality Engineer (Rest Assured or Karate)", "Software Developer in Test/ Test Automation Engineer"],
  "software-engineering": ["Java Developer", "Sr. C# .NET Developer", "iOS Developer", "Software Development Engineer III, MuleSoft", "Senior Software  Engineer, Core Infrastructure", "Software Engineering Manager", "Solution Architect", "AI Software Engineer", "Staff Software Engineer, Identity & Access Management", "Software Engineer, Cloud Infrastructure"],
  "embedded-engineering": ["Embedded Software Engineer", "Firmware Engineer"],
  "security-engineering": ["Cybersecurity Analyst I", "Senior Cybersecurity Engineer", "Cybersecurity Software Engineer"],
  devops: ["Mid-Level DevSecOps Engineer", "Sr. Site Reliability Engineer, Data Center Infrastructure"],
  "cloud-engineering": ["Cloud Systems Architect", "Senior Cloud Deployment Engineer"],
  "ai-ml": ["AI Evaluation Engineer", "AI Enablement Engineer", "Machine Learning Engineer"],
  design: ["Senior Product Designer - Mobile/iOS"],
  sales: ["NetSuite - Regional Sales Director - Software vertical - East", "Account Executive - Cybersecurity", "Senior Account Manager, Fulfillment"],
};

for (const [family, titles] of Object.entries(CASES)) {
  test(`job titles -> ${family}`, () => {
    for (const t of titles) assert.equal(inferRoleFamily(t), family, t);
  });
}

test("non-IT and ambiguous titles stay unresolved", () => {
  for (const t of [
    "Electrical Design Engineer - Data Centers",
    "Project Manager - Data Center Construction",
    "QA/QC MEP Construction Project Manager - Data Centers",
    "Principal Compensation Analyst – Market Intelligence & Analytics, Data Centers",
    "Lead Principal Cost Controller, Data Centers",
    "RF Test & Integration Engineer",
    "Ground Support Engineer",
    "2027 Process Support Engineer, New College Grad",
    "Senior Systems Engineer",
  ]) {
    assert.equal(inferRoleFamily(t), "", t);
  }
});

test("technical account managers are not sales", () => {
  assert.notEqual(inferRoleFamily("Technical Account Manager"), "sales");
});

test("a resume headline can name a family the classifier cannot", () => {
  const fam = inferRoleFamilyFromResume("Jane Doe\nIT Help Desk Technician with 4 years of desktop support");
  assert.equal(fam, "it-support");
  assert.ok(TITLE_ONLY_FAMILIES.has(fam));
  assert.equal(inferRoleFamilyFromResume("Data Analyst with SAP reporting experience"), "data-analytics");
  // A later mention must not outrank the headline.
  assert.equal(
    inferRoleFamilyFromResume("Jane Doe\nData Analyst, 5 years\nWorked with the project manager and the help desk team"),
    "data-analytics",
  );
});
