// Saved jobs keep a copy of the job (saved_jobs.job_snapshot), because the
// jobs live in a different database and are deleted once they stop being
// listed. Keep this column list in step with migration 0033's backfill.
export const SNAPSHOT_COLUMNS = [
  "id",
  "title",
  "company",
  "location",
  "remote",
  "employment_type",
  "salary",
  "source",
  "source_publisher",
  "apply_url",
  "skills",
  "skills_required",
  "skills_preferred",
  "role_family",
  "min_years",
  "is_remote_us",
  "country",
  "state",
  "posted_date",
  "work_auth_required",
  "description",
];

// Enough of the description for scoring and a preview, without storing
// thousands of characters per saved job.
export const SNAPSHOT_DESCRIPTION_CHARS = 2000;

export function toSnapshot(job) {
  const snap = {};
  for (const col of SNAPSHOT_COLUMNS) snap[col] = job[col] ?? null;
  if (typeof snap.description === "string") {
    snap.description = snap.description.slice(0, SNAPSHOT_DESCRIPTION_CHARS);
  }
  return snap;
}
