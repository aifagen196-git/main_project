import express from "express";
import { supabase } from "../config/supabase.js";
import { jobsDb } from "../config/jobsDb.js";
import { dbError } from "../utils/dbError.js";
import { scoreJobsForUser } from "../services/jobs/matching.service.js";
import { SNAPSHOT_COLUMNS, toSnapshot } from "../services/jobs/jobSnapshot.js";

const router = express.Router();

// saved_jobs is on Supabase and the jobs are in the jobs database, so there is
// no join between them. Each saved row keeps a copy of the job
// (job_snapshot); the live row is used while the job is still listed, and the
// copy once it has been removed.

// Ids per request: keeps the PostgREST URL well under common length limits.
const ID_PAGE = 200;

async function fetchJobsByIds(ids) {
  const byId = new Map();
  for (let i = 0; i < ids.length; i += ID_PAGE) {
    const { data, error } = await jobsDb
      .from("jobs")
      .select("*")
      .in("id", ids.slice(i, i + ID_PAGE));
    if (error) throw error;
    for (const job of data || []) byId.set(job.id, job);
  }
  return byId;
}

// List saved jobs, newest first. The stored `match_score` on a job row is 0
// (written by the collector), so each one is re-scored against the user's
// current profile.
router.get("/", async (req, res) => {
  const { data, error } = await supabase
    .from("saved_jobs")
    .select("job_id, created_at, job_snapshot")
    .eq("user_id", req.user.id)
    .order("created_at", { ascending: false });

  if (error) return dbError(res, error);
  const saved = data || [];

  let live = new Map();
  try {
    live = await fetchJobsByIds(saved.map((r) => r.job_id));
  } catch (e) {
    // The stored copies are enough to show the list.
    console.error("Saved jobs: live lookup failed, showing stored copies", e.message);
  }

  const rows = saved
    .map((r) => {
      const job = live.get(r.job_id);
      if (job) return job;
      if (!r.job_snapshot) return null;
      return { ...r.job_snapshot, id: r.job_id, is_active: false, no_longer_listed: true };
    })
    .filter(Boolean);

  try {
    const scored = await scoreJobsForUser(req.user.id, rows);
    return res.json({ success: true, jobs: scored });
  } catch (e) {
    // Scoring needs a resume profile; if there's none yet (or it fails),
    // still return the saved jobs, just without a computed match score.
    console.error("Saved-jobs scoring failed, returning unscored", e.message);
    return res.json({
      success: true,
      jobs: rows.map(({ match_score, description, embedding, profile, ...rest }) => rest),
    });
  }
});

// Just the saved job ids (for bookmark state).
router.get("/ids", async (req, res) => {
  const { data, error } = await supabase
    .from("saved_jobs")
    .select("job_id")
    .eq("user_id", req.user.id);

  if (error) return dbError(res, error);
  return res.json({ success: true, ids: (data || []).map((r) => r.job_id) });
});

router.post("/", async (req, res) => {
  const { job_id } = req.body;
  if (!job_id) return res.status(400).json({ success: false, message: "job_id required" });

  // A generous cap so one account can't fill the database.
  const { count } = await supabase
    .from("saved_jobs")
    .select("job_id", { count: "exact", head: true })
    .eq("user_id", req.user.id);
  if (count >= 1000) {
    return res.status(409).json({ success: false, message: "You can save up to 1,000 jobs. Remove some to save more." });
  }

  // The job must exist (there is no foreign key across the two databases),
  // and its details are copied onto the saved row.
  const { data: job, error: jobErr } = await jobsDb
    .from("jobs")
    .select(SNAPSHOT_COLUMNS.join(","))
    .eq("id", job_id)
    .maybeSingle();
  if (jobErr) return dbError(res, jobErr);
  if (!job) return res.status(404).json({ success: false, message: "This job is no longer listed." });

  const { error } = await supabase
    .from("saved_jobs")
    .upsert({ user_id: req.user.id, job_id, job_snapshot: toSnapshot(job) });

  if (error) return dbError(res, error);
  return res.json({ success: true });
});

router.delete("/:jobId", async (req, res) => {
  const { error } = await supabase
    .from("saved_jobs")
    .delete()
    .eq("user_id", req.user.id)
    .eq("job_id", req.params.jobId);

  if (error) return dbError(res, error);
  return res.json({ success: true });
});

export default router;
