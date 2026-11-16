import "./setup.js";
import test from "node:test";
import assert from "node:assert/strict";
import { supabase } from "../src/config/supabase.js";
import { jobsDb, dbFor, jobsDbIsSeparate } from "../src/config/jobsDb.js";
import { toSnapshot, SNAPSHOT_COLUMNS, SNAPSHOT_DESCRIPTION_CHARS } from "../src/services/jobs/jobSnapshot.js";

test("without JOBS_DB_URL the jobs tables are read from Supabase", () => {
  assert.equal(jobsDbIsSeparate, false);
  assert.equal(jobsDb, supabase);
  assert.equal(dbFor("jobs"), supabase);
});

test("dbFor sends only jobs and collector_runs to the jobs database", () => {
  assert.equal(dbFor("jobs"), jobsDb);
  assert.equal(dbFor("collector_runs"), jobsDb);
  for (const t of ["profiles", "saved_jobs", "applications", "resumes", "internal_jobs"]) {
    assert.equal(dbFor(t), supabase, t);
  }
});

test("a job snapshot keeps the listed columns and a shortened description", () => {
  const job = {
    id: "00000000-0000-0000-0000-000000000001",
    title: "Data Engineer",
    company: "Acme",
    description: "x".repeat(SNAPSHOT_DESCRIPTION_CHARS + 500),
    embedding: [0.1, 0.2],
    profile: { big: true },
  };
  const snap = toSnapshot(job);
  assert.deepEqual(Object.keys(snap).sort(), [...SNAPSHOT_COLUMNS].sort());
  assert.equal(snap.description.length, SNAPSHOT_DESCRIPTION_CHARS);
  assert.equal(snap.title, "Data Engineer");
  assert.equal(snap.location, null);
  assert.equal("embedding" in snap, false);
  assert.equal("profile" in snap, false);
});

test("the migration backfill builds the same snapshot columns", async () => {
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile(new URL("../../supabase/migrations/0033_saved_jobs_keep_copy.sql", import.meta.url), "utf8");
  const keys = [...sql.matchAll(/^\s*'([a-z_]+)',/gm)].map((m) => m[1]);
  assert.deepEqual(keys.sort(), [...SNAPSHOT_COLUMNS].sort());
  assert.match(sql, new RegExp(`left\\(j\\.description, ${SNAPSHOT_DESCRIPTION_CHARS}\\)`));
});
