import { createClient } from "@supabase/supabase-js";
import { supabase } from "./supabase.js";

// The `jobs` and `collector_runs` tables live in their own database (our
// server's Postgres behind PostgREST, see jobs-db/README.md). Everything
// else stays on Supabase.
//
// JOBS_DB_URL is the PostgREST base without /rest/v1
// (e.g. https://jobsdb.aifagenlabs.com), and JOBS_DB_SERVICE_KEY the key
// printed by jobs-db/make-key.mjs. With neither set, the jobs tables are read
// from Supabase as before, so this code can ship before the switch.
const url = process.env.JOBS_DB_URL;
const key = process.env.JOBS_DB_SERVICE_KEY;

if (Boolean(url) !== Boolean(key)) {
  throw new Error("Set both JOBS_DB_URL and JOBS_DB_SERVICE_KEY, or neither.");
}

export const jobsDbIsSeparate = Boolean(url);

export const jobsDb = jobsDbIsSeparate
  ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  : supabase;

const JOBS_DB_TABLES = new Set(["jobs", "collector_runs"]);

/** The client that holds `table`. */
export function dbFor(table) {
  return JOBS_DB_TABLES.has(table) ? jobsDb : supabase;
}
