import "./setup.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  eduRank, jobIsRemote, candidateWorkStatus, jobNeedsCitizenship, gateJob, softCap, scoreMatch, inferRoleFamily,
} from "../src/services/matching/scoreMatch.js";
import { dedupeJobs } from "../src/services/jobs/matching.service.js";

test("education: the collectors' spelling ranks like the resume's", () => {
  assert.equal(eduRank("bachelor"), eduRank("bachelors"));
  assert.equal(eduRank("master"), eduRank("masters"));
  assert.equal(eduRank("none"), 0);
  const cand = { education_level: "bachelors", role_family: "data-analytics", years: 3, seniority: "mid", skills: [] };
  const needsMaster = { title: "Data Analyst", location: "Remote, United States", education_min: "master" };
  const needsBachelor = { ...needsMaster, education_min: "bachelor" };
  assert.ok(scoreMatch(cand, needsMaster).breakdown.education < 1);
  assert.equal(scoreMatch(cand, needsBachelor).breakdown.education, 1);
});

test("remote comes from the location, not a description scan", () => {
  assert.equal(jobIsRemote({ location: "Remote - US" }), true);
  assert.equal(jobIsRemote({ location: "Hawthorne, CA", is_remote_us: true, profile: { work_mode: "remote" } }), false);
  assert.equal(jobIsRemote({ location: "United States", is_remote_us: true }), true);
  assert.equal(jobIsRemote({ location: "", profile: { work_mode: "remote" } }), true);
  assert.equal(jobIsRemote({ location: "Austin, TX (Hybrid)", is_remote_us: true }), false);
});

test("work status is read from the resume's wording", () => {
  assert.equal(candidateWorkStatus({ work_auth: "US Citizen" }), "citizen");
  assert.equal(candidateWorkStatus({ work_auth: "Non-US citizen, H-1B" }), "sponsorship");
  assert.equal(candidateWorkStatus({ work_auth: "Green Card holder" }), "permanent");
  assert.equal(candidateWorkStatus({ work_auth: "F-1 OPT" }), "sponsorship");
  assert.equal(candidateWorkStatus({ work_auth: "" }), "");
});

test("clearance jobs: hidden from known non-citizens, capped when unknown, open to citizens", () => {
  const job = { title: "DevSecOps Engineer - Active TS/SCI with CI Poly", location: "Chantilly, VA", country: "US" };
  assert.ok(jobNeedsCitizenship(job));
  const base = { role_family: "devops", years: 4, seniority: "mid", skills: [] };
  assert.match(gateJob({ ...base, work_auth: "H-1B" }, job) || "", /citizenship/);
  assert.match(gateJob({ ...base, work_auth: "Green card" }, job) || "", /citizenship/);
  assert.equal(gateJob({ ...base, work_auth: "US Citizen" }, job), null);
  assert.equal(gateJob(base, job), null);
  assert.equal(softCap(base, job)?.cap, 50);
  assert.equal(softCap({ ...base, work_auth: "US Citizen" }, job), null);
});

test("no-sponsorship jobs are capped only for people who need a visa", () => {
  const job = { title: "Data Engineer", location: "Remote", work_auth_required: true };
  const base = { role_family: "data-engineering", years: 4, seniority: "mid", skills: [] };
  assert.equal(softCap({ ...base, work_auth: "H-1B" }, job)?.cap, 45);
  assert.equal(softCap({ ...base, work_auth: "US Citizen" }, job), null);
  assert.equal(softCap(base, job), null);
});

test("two seniority levels apart is capped", () => {
  const junior = { role_family: "ai-ml", years: 0, seniority: "junior", skills: [] };
  const cap = softCap(junior, { title: "Data Scientist, Senior", location: "Remote" });
  assert.equal(cap?.cap, 60);
  assert.equal(cap?.reason, "More senior than your experience");
  assert.equal(softCap(junior, { title: "Junior Data Scientist", location: "Remote" }), null);
});

test("pre-sales engineers are not software engineering", () => {
  assert.equal(inferRoleFamily("Sales Solutions Engineer"), "sales-engineering");
  assert.equal(inferRoleFamily("Enterprise Sales Engineer - Public Sector"), "sales-engineering");
  assert.equal(inferRoleFamily("Solutions Engineer"), "software-engineering");
});

test("the same opening from several sources is shown once", () => {
  const list = [
    { company: "Acme", title: "Senior Data Analyst", location: "Remote, US", source: "greenhouse", score: 90 },
    { company: "ACME", title: "Senior  Data Analyst", location: "Remote", source: "remotelanders", score: 90 },
    { company: "Acme", title: "Senior Data Analyst", location: "Austin, TX", source: "greenhouse", score: 80 },
  ];
  const out = dedupeJobs(list);
  assert.equal(out.length, 2);
  assert.equal(out[0].source, "greenhouse");
  // The aggregator copy goes even when it ranks first under another location.
  const mirrored = dedupeJobs([
    { company: "Acme", title: "Software Engineer (PDLC)", location: "Remote", source: "remotelanders", score: 86 },
    { company: "Acme", title: "Software Engineer (PDLC)", location: "San Francisco, CA", source: "greenhouse", score: 85 },
  ]);
  assert.deepEqual(mirrored.map((j) => j.source), ["greenhouse"]);
  // Unknown employers are never merged.
  const hidden = dedupeJobs([
    { company: "", title: "Software Engineer", location: "Remote", source: "dailyremote", score: 80 },
    { company: "", title: "Software Engineer", location: "Remote", source: "dailyremote", score: 79 },
  ]);
  assert.equal(hidden.length, 2);
});

test("cleared roles count as clearance jobs", () => {
  assert.ok(jobNeedsCitizenship({ title: "Cleared Full Stack Developer" }));
});
