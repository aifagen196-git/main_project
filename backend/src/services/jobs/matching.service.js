// backend/src/services/jobs/matching.service.js
//
// The full matching funnel, server-side and authoritative:
//   1. Load the candidate's structured profile (from the latest resume).
//   2. Fetch active, non-expired jobs.
//   3. GATE + weighted-score every job cheaply (no LLM).
//   4. Send the top-N survivors to the Claude judge for calibrated scoring.
//   5. Blend and return the exact shape the UI renders.

import { supabase } from "../../config/supabase.js";
import { jobsDb } from "../../config/jobsDb.js";
import { scoreMatch, gateJob, computeDescSkillScores, inferRoleFamilyFromResume, inferCandidateSeniority, TITLE_ONLY_FAMILIES, jobIsRemote } from "../matching/scoreMatch.js";
import { completeJson } from "../ai/anthropic.service.js";
import { JUDGE_SYSTEM, buildJudgePrompt } from "../../prompts/prompts.js";
import {
  embeddingsEnabled,
  embedTexts,
  resumeEmbeddingText,
  jobEmbeddingText,
  cosine,
  cosineToComponent,
} from "../matching/embeddings.service.js";
import { applyFeedbackRerank } from "../matching/feedbackRanker.js";

// Cost/rate-limit tuning. The judge is the dominant recurring AI cost
// (~$0.0019/call), so we judge fewer finalists and cache the result longer.
const JUDGE_TOP_N = Number(process.env.MATCH_JUDGE_TOP_N || 8);
// The judge is a bounded scoring task — Haiku is fast, cheap, and has much
// higher rate limits than Opus, which matters because we judge many jobs.
const JUDGE_MODEL =
  process.env.ANTHROPIC_JUDGE_MODEL || "claude-haiku-4-5-20251001";
// Cap concurrent Claude calls so we stay under the org's requests-per-minute
// limit (the SDK also retries 429s once).
const JUDGE_CONCURRENCY = Number(process.env.MATCH_JUDGE_CONCURRENCY || 4);
// The collectors add jobs every 6 hours, so results this old are still current;
// a new resume clears them at once (invalidateMatches).
const CACHE_MS = Number(process.env.MATCH_CACHE_MINUTES || 240) * 60 * 1000;
// How recently a collector must have SEEN a posting for it to count as live,
// independent of the expires_at stamp. See fetchAllLiveJobs().
const FRESH_DAYS = Number(process.env.MATCH_FRESH_DAYS || 30);

// Run async tasks with a bounded worker pool.
async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (i < items.length) {
        const idx = i++;
        results[idx] = await fn(items[idx], idx);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

// Small in-process cache keyed by user (avoids re-running the funnel + judge on
// every page visit). Fine for a single backend instance; swap for a table if
// you scale horizontally.
const cache = new Map(); // userId -> { jobs, expiresAt }

// The candidate profile is derived ONLY from the latest resume. Settings →
// Job Preferences are stored but deliberately do NOT feed the matcher: an
// earlier attempt to merge them (target_role overriding the resume's
// role_family, preferred_location forcing open_to_relocate=false) changed
// ranking behaviour, and match accuracy takes priority over that feature.
// Re-wire it only with a test that relevant jobs still outrank irrelevant ones.
//
// One narrow exception: work authorization (Settings → Work authorization,
// profiles.work_status). It only decides the visa/clearance rules in
// scoreMatch.js (candidateWorkStatus); it never touches role, skills or
// location, so ranking otherwise stays exactly as the resume makes it.
async function getCandidateProfile(userId) {
  const [{ data }, { data: owner }] = await Promise.all([
    supabase
      .from("resumes")
      .select("id, profile, extracted_skills, extracted_text, embedding")
      .eq("user_id", userId)
      .order("uploaded_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from("profiles").select("work_status").eq("id", userId).maybeSingle(),
  ]);

  const profile =
    data?.profile && typeof data.profile === "object"
      ? { ...data.profile }
      : {
          skills: data?.extracted_skills || [],
          years: 0,
          role_family: "other",
          country: "USA",
          open_to_relocate: true,
          target_locations: [],
          work_auth: null,
          education_level: "",
          seniority: "mid",
          certifications: [],
        };

  // Backstop for extraction misses: the backup AI providers (Groq/Gemini)
  // sometimes return role_family "other" for a clearly-titled resume, which
  // both disables the strict role gate AND (before the domainScore fix) made
  // every unclassifiable job look on-domain. The resume headline/summary
  // almost always names the role — infer from the text when the model failed.
  if (!profile.role_family || profile.role_family === "other") {
    const head = (data?.extracted_text || "").slice(0, 1500);
    const inferred = inferRoleFamilyFromResume(head);
    if (inferred) profile.role_family = inferred;
  }

  // Some job families have no counterpart in the resume classifier's list
  // (IT support, data center, SAP, Salesforce, DBA, project management …), so
  // an IT support resume comes back as e.g. "network-engineering" and a
  // project manager as "product-management". When the resume's own headline
  // names one of those families first, use it.
  const headline = (data?.extracted_text || "").slice(0, 600);
  const fromHeadline = inferRoleFamilyFromResume(headline);
  if (TITLE_ONLY_FAMILIES.has(fromHeadline) && !TITLE_ONLY_FAMILIES.has(profile.role_family)) {
    profile.role_family = fromHeadline;
  }

  // Same backstop for years: a 0 from the extractor false-gates the candidate
  // on every job that states a minimum. The resume almost always says
  // "X+ years" up top — recover it when the model returned nothing.
  if (!profile.years) {
    const yrs = inferYearsFromResume(data?.extracted_text || "");
    if (yrs) profile.years = yrs;
  }

  // Seniority backstop: the backup models return "mid" for everyone. Recover
  // the real level from years + the resume's title line so the seniority gate
  // and ranking work (a 5-year Senior BA shouldn't read as mid-level).
  if (!profile.seniority || profile.seniority === "mid") {
    profile.seniority = inferCandidateSeniority(data?.extracted_text || "", profile.years);
  }

  // Before migration 0044 the column doesn't exist and owner is null: unset.
  profile.work_status = owner?.work_status || null;

  // Carried for the semantic stage (non-enumerable-ish, stripped before UI).
  profile.__resume_id = data?.id || null;
  profile.__resume_text = data?.extracted_text || "";
  profile.__embedding = Array.isArray(data?.embedding) ? data.embedding : null;

  return profile;
}

// ---- Stage 2b: semantic component (pgvector, fails soft) --------------------
//
// Sets job.__semantic (0..1) on gated survivors when embeddings are enabled.
// Uses stored vectors where present; embeds + persists a bounded number of
// missing ones per run so the pool warms up incrementally without a big-bang
// backfill. Any failure leaves __semantic unset and the scorer runs without it.
const EMBED_BACKFILL_PER_RUN = Number(process.env.MATCH_EMBED_BACKFILL || 80);

async function attachSemanticScores(candidate, survivors) {
  if (!embeddingsEnabled() || !survivors.length) return;

  try {
    // Candidate vector: stored, or embed once and persist on the resume row.
    let cVec = candidate.__embedding;
    if (!cVec) {
      const [vec] = await embedTexts([
        resumeEmbeddingText(candidate, candidate.__resume_text),
      ]);
      if (!vec) return;
      cVec = vec;
      if (candidate.__resume_id) {
        supabase
          .from("resumes")
          .update({ embedding: vec })
          .eq("id", candidate.__resume_id)
          .then(() => {}, (e) => console.error("Resume embedding persist failed:", e.message));
      }
    }

    // Job vectors: prefer stored; backfill a bounded batch of missing ones.
    const missing = survivors
      .filter((s) => !Array.isArray(s.row.embedding))
      .slice(0, EMBED_BACKFILL_PER_RUN);
    if (missing.length) {
      const vecs = await embedTexts(missing.map((s) => jobEmbeddingText(s.job)));
      missing.forEach((s, i) => {
        if (!vecs[i]) return;
        s.row.embedding = vecs[i];
        jobsDb
          .from("jobs")
          .update({ embedding: vecs[i] })
          .eq("id", s.row.id)
          .then(() => {}, (e) => console.error("Job embedding persist failed:", e.message));
      });
    }

    for (const s of survivors) {
      const jVec = s.row.embedding;
      if (Array.isArray(jVec)) {
        s.job.__semantic = cosineToComponent(cosine(cVec, jVec));
      }
    }
  } catch (e) {
    console.error("Semantic stage failed (continuing without it):", e.message);
  }
}

// Pull "N+ years" of experience from the resume summary. Takes the LARGEST of
// the first few mentions (a summary line "6+ years" beats a project's "2 years
// of React"), capped so a stray "20 years of combined team experience" doesn't
// dominate.
export function inferYearsFromResume(text = "") {
  const head = text.slice(0, 1200);
  const matches = [...head.matchAll(/(\d{1,2})\s*\+?\s*years?/gi)].map((m) => Number(m[1]));
  if (!matches.length) return 0;
  return Math.min(Math.max(...matches), 30);
}

function jobView(job) {
  const p = job.profile && typeof job.profile === "object" ? job.profile : {};
  return {
    ...job,
    skills_required:
      p.skills_required ?? job.skills_required ?? job.skills ?? [],
    skills_preferred: p.skills_preferred ?? job.skills_preferred ?? [],
    min_years: p.min_years ?? job.min_years ?? 0,
    role_family: p.role_family ?? job.role_family ?? "other",
    country: p.country ?? job.country ?? null,
    is_remote_us: p.is_remote_us ?? job.is_remote_us ?? false,
    work_auth_required: p.work_auth_required ?? job.work_auth_required ?? null,
    education_min: p.education_min ?? job.education_min ?? "",
    seniority: p.seniority ?? job.seniority ?? "mid",
  };
}

async function judge(candidate, job, baseline) {
  try {
    const res = await completeJson(
      buildJudgePrompt(candidate, job, baseline),
      JUDGE_SYSTEM,
      900,
      JUDGE_MODEL,
    );
    if (res && typeof res === "object" && typeof res.score === "number")
      return res;
  } catch (e) {
    console.error("Judge failed for", job.title, e.status || "", e.message);
  }
  return null;
}

// Every column the gate + scorer + UI + semantic stage needs EXCEPT
// `description`. Descriptions average ~9KB, so pulling them for the whole pool
// would move tens of MB per match run; they're fetched separately for the
// handful of gate survivors.
//
// NOTE: seniority / work_auth_required / education_min are NOT table columns —
// they live inside the `profile` jsonb and are unpacked by jobView(). Listing
// them here makes PostgREST reject the whole query (silently yielding an empty
// feed), so keep this list in sync with the real schema.
//
// `embedding` is fetched ONLY when the semantic stage is switched on. It is a
// 1536-float vector per row; dragging it across ~29k rows on every cold load
// costs seconds for nothing while embeddings are disabled.
const JOB_COLS_BASE =
  "id, title, company, location, remote, salary, employment_type, skills, skills_required, skills_preferred, role_family, min_years, country, state, is_remote_us, apply_url, posted_date, created_at, match_score, source, profile";
const jobCols = () =>
  embeddingsEnabled() ? `${JOB_COLS_BASE}, embedding` : JOB_COLS_BASE;

/**
 * Fetch ALL live jobs, paginated.
 *
 * PostgREST caps an unbounded select at 1000 rows. The pool is several
 * thousand, so the un-paginated query silently scored only the first ~1000
 * jobs — every feed was drawn from a fraction of the database. Page through
 * explicitly with .range() so the matcher sees the whole pool.
 */
// The live job pool is IDENTICAL for every user, but each match run was
// re-fetching all ~12k rows (~8s). Cache it process-wide for a few minutes so
// only the first run after expiry pays the fetch. Per-user match results have
// their own longer cache; this one just stops repeated full-table transfers.
let poolCache = { jobs: null, expiresAt: 0 };
// One reload downloads ~12.5 MB (52,700 jobs, compressed, 2026-12-15) and the
// database's free plan allows 5 GB a month. Every 10 minutes that was ~18 GB a
// month at 8 busy hours a day; every 4 hours it is at most ~2.3 GB. The jobs
// themselves only change when the collectors run, every 6 hours.
const POOL_TTL_MS = Number(process.env.MATCH_POOL_TTL_MINUTES || 240) * 60 * 1000;
const MAX_POSTING_AGE_DAYS = Number(process.env.MAX_POSTING_AGE_DAYS || 180);

// In-flight de-dup: the cold pool load takes 30-60s. Without this, the
// startup warm-up and the first real user request (and any concurrent
// requests during the window) each kick off their own full-table scan —
// multiplying DB load and making every one of them slower. They should all
// await the SAME load.
let poolLoadInFlight = null;

/** Drop the shared pool cache (call after a collector run imports new jobs). */
export function invalidateJobPool() {
  poolCache = { jobs: null, expiresAt: 0 };
}

// A page query can itself trip Postgres' statement_timeout once the pool is
// large (~69k rows) — reproduced live: a full cold-load run failed after 37s
// on `canceling statement due to statement timeout` from one page's SELECT.
// Retry that specific, known-transient failure with backoff; anything else
// (a real query error, a bad filter) surfaces immediately, unretried.
async function withStatementTimeoutRetry(fn, { retries = 2, baseDelayMs = 500 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fn();
    const isTimeout = res.error?.code === "57014";
    if (!isTimeout || attempt >= retries) return res;
    await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt));
  }
}

async function fetchAllLiveJobs() {
  if (poolCache.jobs && poolCache.expiresAt > Date.now()) return poolCache.jobs;
  const stale = poolCache.jobs;
  // Expired but present: answer from the previous pool and reload behind it.
  // The reload takes ~11s; making the customer who happens to arrive after
  // expiry wait for it bought them jobs at most a few minutes fresher.
  if (stale) {
    reloadPool(stale);
    return stale;
  }
  // Nothing loaded yet (startup): everyone waits for the same first load.
  return reloadPool(null);
}

function reloadPool(stale) {
  // Someone is already loading the pool — share their load instead of
  // starting a second full scan.
  if (poolLoadInFlight) return poolLoadInFlight;
  poolLoadInFlight = loadLiveJobsUncached()
    .catch((e) => {
      // A reload that fails (e.g. a query timing out while the collectors
      // are writing heavily) keeps serving the last good pool rather than
      // failing every match request. Retried on the next request.
      if (!stale) throw e;
      console.error("Job pool reload failed, serving the previous pool:", e.message || e);
      return stale;
    })
    .finally(() => {
      poolLoadInFlight = null;
    });
  return poolLoadInFlight;
}

// The pool is read in slices of the id space (ids are random UUIDs, so each
// slice holds about the same number of jobs), each paged by id. Every page is
// a short walk along the primary key from where the last one stopped, so it
// costs the same however deep it is. The old offset paging (.range) made
// Postgres step over every earlier row, so the deep pages hit
// statement_timeout under collector write load (2026-11-16: 14 failed pages
// in 15 minutes, and one failure failed the whole feed); without an ORDER BY
// it could also skip or repeat rows between pages.
const POOL_SLICES = "02468ace".split("").map((h, i, all) => ({
  from: `${h}0000000-0000-0000-0000-000000000000`,
  to: i + 1 < all.length ? `${all[i + 1]}0000000-0000-0000-0000-000000000000` : null,
}));

async function loadLiveJobsUncached() {
  const now = new Date().toISOString();
  // A job counts as live when a collector CONFIRMED it recently, even if an
  // old expires_at stamp has lapsed. expires_at is written once at insert
  // (originally +7d), so any job not re-scraped since silently disappeared
  // from matching — 9,545 of 12,247 active jobs were hidden this way while
  // still being open. last_seen is the truth: it updates every time a
  // collector sees the posting.
  const freshCutoff = new Date(
    Date.now() - FRESH_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  // NOTE: filtering by role_family in SQL was tried and removed — it saved
  // nothing, because ~97% of rows are stored as "other" (collector-side LLM
  // extraction is off, so the heuristic can't classify them and the real family
  // is inferred from the title at runtime).
  // No COUNT(*) up front: an exact count over this OR filter failed outright
  // once the table was large, and paging finds the end on its own.
  const PAGE = 500;
  const LIVE_FILTER = `expires_at.is.null,expires_at.gt.${now},last_seen.gt.${freshCutoff}`;
  const MAX_PAGES_PER_SLICE = 2000; // ~1M rows per slice; never realistically hit

  const loadSlice = async ({ from, to }) => {
    const rows = [];
    let after = null;
    for (let page = 0; page < MAX_PAGES_PER_SLICE; page++) {
      const { data, error } = await withStatementTimeoutRetry(() => {
        // A fresh query builder per page (builders are single-use).
        let q = jobsDb
          .from("jobs")
          .select(jobCols())
          .eq("is_active", true)
          .or(LIVE_FILTER);
        q = after ? q.gt("id", after) : q.gte("id", from);
        if (to) q = q.lt("id", to);
        return q.order("id", { ascending: true }).limit(PAGE);
      });
      if (error) throw error;
      const batch = data || [];
      rows.push(...batch);
      if (batch.length < PAGE) break;
      after = batch[batch.length - 1].id;
    }
    return rows;
  };

  const results = await Promise.all(POOL_SLICES.map(loadSlice));

  // last_seen keeps "evergreen" requisitions alive for years (one kforce
  // posting showed "196 weeks ago"). Drop postings whose own date is too old
  // to be a real opening; undated rows are kept.
  const postedCutoff = Date.now() - MAX_POSTING_AGE_DAYS * 24 * 60 * 60 * 1000;
  const out = results.flat().filter((j) => {
    const t = j.posted_date ? Date.parse(j.posted_date) : NaN;
    return Number.isNaN(t) || t >= postedCutoff;
  });
  poolCache = { jobs: out, expiresAt: Date.now() + POOL_TTL_MS };
  return out;
}

/**
 * Pre-populate poolCache so the FIRST real request after server start (or
 * after a nodemon reload) doesn't pay the full cold-load cost. Verified
 * live: a cold fetchAllLiveJobs() run over the current ~69k-row pool takes
 * 40-65s; the frontend's own fetch timeout is 20s (api.js), so without this
 * the very next user to open the matches page after a restart gets a
 * timeout in the browser even though the backend would have succeeded.
 * Call once from server.js at startup — fire-and-forget, never blocks boot.
 */
export async function warmJobPoolCache() {
  try {
    const t0 = Date.now();
    const jobs = await fetchAllLiveJobs();
    console.log(`Job pool cache warmed: ${jobs.length} jobs in ${Date.now() - t0}ms`);
  } catch (e) {
    // Non-fatal — the next real request will just pay the cold-load cost
    // itself instead. Server startup must never depend on this succeeding.
    console.error("Job pool warm-up failed (will retry on first real request):", e.message || e);
  }
}

// Descriptions already downloaded, shared by every customer: people in the same
// field are matched against mostly the same jobs, and 1,500 descriptions are
// ~2.5 MB of the plan's monthly traffic. Bounded; oldest entries go first.
const descCache = new Map(); // job id -> description
const DESC_CACHE_MAX = Number(process.env.MATCH_DESC_CACHE_JOBS || 12000);

function rememberDescription(id, text) {
  if (descCache.size >= DESC_CACHE_MAX) descCache.delete(descCache.keys().next().value);
  descCache.set(id, text);
}

/** Attach descriptions to the (few) gate survivors, for IDF skill scanning. */
async function attachDescriptions(survivors) {
  if (!survivors.length) return;
  const byId = new Map();
  for (const { row } of survivors) {
    if (descCache.has(row.id)) byId.set(row.id, descCache.get(row.id));
  }
  const ids = survivors.map((s) => s.row.id).filter((id) => !byId.has(id));
  const PAGE = 300;
  const pages = [];
  for (let i = 0; i < ids.length; i += PAGE) pages.push(ids.slice(i, i + PAGE));
  // Primary-key lookups, three at a time: one after another they were most
  // of the scoring time (up to 5 round trips for 1,500 survivors).
  await mapPool(pages, 3, async (page) => {
    const { data, error } = await jobsDb
      .from("jobs")
      .select("id, description")
      .in("id", page);
    if (error) throw error;
    for (const r of data || []) {
      byId.set(r.id, r.description);
      rememberDescription(r.id, r.description);
    }
  });
  for (const s of survivors) {
    const d = byId.get(s.row.id) || "";
    s.row.description = d;
    s.job.description = d;
  }
}

// Hard ceiling on how many gate survivors get the full (description fetch +
// IDF + semantic + weighted score) treatment. The strict role gate is
// SKIPPED when the candidate's own role_family can't be resolved
// (scoreMatch.js: `if (cf && cf !== "other")`) — a scanned/garbled resume
// resolves to "other", so nearly the whole US pool "survives", every
// description is fetched, and the response balloons to 100+ MB after minutes
// of work (B2). Even a legitimately thin-family candidate matching thousands
// of jobs would hit this. Cap it; rank the overflow cheaply first so the cap
// keeps the most promising rows.
const MAX_SURVIVORS = Number(process.env.MATCH_MAX_SURVIVORS || 1500);

// No-description skill overlap: how many of the candidate's skills appear in
// the job's own skills array. Cheap enough to run across the whole pool.
function cheapSkillOverlap(candidateSkillSet, job) {
  const js = job.skills_required?.length ? job.skills_required : job.skills || [];
  if (!Array.isArray(js) || !js.length) return 0;
  let n = 0;
  for (const s of js) {
    if (candidateSkillSet.has(String(s).toLowerCase().trim())) n++;
  }
  return n;
}

// Fast, no-LLM pass: gate + weighted score + sort. Returns the internal scored
// list (with _job attached) so the background judge can enrich it. Exported
// for diagnostics (scripts that inspect a user's feed without the AI judge).
export async function computeScored(userId) {
  const candidate = await getCandidateProfile(userId);

  const jobs = await fetchAllLiveJobs();

  // Gate first (cheap — no text scanning), then IDF-score the survivors'
  // descriptions against the candidate's skills, then run the weighted scorer.
  let survivors = (jobs || [])
    .map((row) => ({ row, job: jobView(row) }))
    .filter(({ job }) => !gateJob(candidate, job));

  if (survivors.length > MAX_SURVIVORS) {
    console.warn(
      `Match: ${survivors.length} gate survivors for user ${userId} ` +
        `(role_family="${candidate.role_family}") — capping to ${MAX_SURVIVORS}`,
    );
    const candSkillSet = new Set(
      (candidate.skills || []).map((s) => String(s).toLowerCase().trim()),
    );
    survivors = survivors
      .map((s) => ({ s, ov: cheapSkillOverlap(candSkillSet, s.job) }))
      .sort((a, b) => b.ov - a.ov)
      .slice(0, MAX_SURVIVORS)
      .map(({ s }) => s);
  }

  await attachDescriptions(survivors);

  computeDescSkillScores(candidate, survivors.map((s) => s.job));
  await attachSemanticScores(candidate, survivors);

  const scored = dedupeJobs(
    survivors
      .map(({ row, job }) => {
        const m = scoreMatch(candidate, job);
        return { ...row, _job: job, ...m };
      })
      .sort(byScoreThenSource),
  );

  return { candidate, scored };
}

// The same opening often arrives from several sources: the employer's own
// board plus aggregators that copy it (remotelanders mirrors Greenhouse;
// findwork and weworkremotely list the same postings). Show it once, from the
// employer's own careers site where there is one.
const AGGREGATOR_SOURCES = new Set([
  "remotelanders", "findwork", "weworkremotely", "jooble", "postjobfree", "jobvertise",
  "dailyremote", "remoteok", "remotive", "workingnomads", "jobicy", "himalayas",
  "arbeitnow", "hackernews", "builtin", "simplyhired", "dice", "linkedin", "indeed",
  "careerjet", "adzuna", "jsearch", "authenticjobs", "web3career",
]);
function byScoreThenSource(a, b) {
  return (
    b.score - a.score ||
    Number(AGGREGATOR_SOURCES.has(a.source)) - Number(AGGREGATOR_SOURCES.has(b.source))
  );
}
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const roleKey = (j) => `${norm(j.company)}|${norm(j.title)}`;
// Keeps the first of each duplicate, so sort best-first before calling.
// An aggregator's copy is dropped whenever the employer's own board lists
// the same company + title (aggregators rewrite the location, e.g. "Remote"
// for a city, so the location can't be part of that check). Postings from
// the employer's own board for different cities are separate openings.
export function dedupeJobs(list) {
  const direct = new Set(list.filter((j) => !AGGREGATOR_SOURCES.has(j.source) && norm(j.company)).map(roleKey));
  const seen = new Set();
  return list.filter((j) => {
    // No company (DailyRemote hides it): two "Software Engineer" postings
    // from unknown employers are not known to be the same job.
    if (!norm(j.company)) return true;
    if (AGGREGATOR_SOURCES.has(j.source) && direct.has(roleKey(j))) return false;
    const k = `${roleKey(j)}|${norm(String(j.location || "").split(",")[0])}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function toUiJobs(scored) {
  return scored
    .map(({
      _job, gated, gateReason, score, label, capReason,
      match_score: _stale, description: _desc, embedding: _emb,
      // m5: these were all shipped to the browser and never read there —
      // `breakdown` was duplicated as `match_breakdown`, `profile` is the
      // whole jsonb the scorer already unpacked, and the raw skill arrays are
      // superseded by the card's own `skills`. On the B2 path (thousands of
      // rows) this padding was a meaningful share of a 100+ MB response.
      breakdown, profile: _prof,
      skills_required: _sr, skills_preferred: _sp,
      ...rest
    }) => ({
      ...rest,
      // The card's Remote badge reads this; send the location-based answer,
      // not the description scan stored on the row.
      is_remote_us: jobIsRemote(_job),
      // ALWAYS use the computed heuristic score here. The jobs table has a
      // stored match_score column (0 from the collector) which would otherwise
      // shadow the real score via `rest.match_score ?? score`.
      match_score: score,
      match_breakdown: breakdown,
      // Soft-cap transparency: "capped: needs 8y, you have 4y" on the card.
      cap_reason: capReason || null,
    }))
    .sort((a, b) => b.match_score - a.match_score);
}

// The judge's text is shown on every match card, and models don't always
// respect the length rules in the prompt — so trim here too. Whole sentences
// are kept where possible, and any sentence about the internal scoring
// ("baseline", "heuristic", "scorer") is dropped: it means nothing to the user.
const INTERNAL = /\b(baseline|heuristic|scorer)\b/i;
function shortText(text, maxWords) {
  const sentences = String(text || "")
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s && !INTERNAL.test(s));
  const out = [];
  let words = 0;
  for (const s of sentences) {
    const n = s.split(/\s+/).length;
    if (out.length && words + n > maxWords) break;
    out.push(s);
    words += n;
  }
  const joined = out.join(" ");
  const all = joined.split(/\s+/);
  return all.length > maxWords ? `${all.slice(0, maxWords).join(" ")}…` : joined;
}
function shortList(items, max = 3) {
  return (Array.isArray(items) ? items : [])
    .filter((s) => typeof s === "string" && !INTERNAL.test(s))
    .slice(0, max)
    .map((s) => shortText(s, 18));
}

// Runs after the response is sent: judges the shortlist, then builds a FRESH
// jobs array and swaps it into the cache atomically. It must never mutate the
// objects already handed to in-flight responses — doing so serves callers a
// half-updated, mis-ordered snapshot (the "0% in the middle of the list" bug).
async function judgeInBackground(userId, candidate, scored, entry) {
  const finalists = scored.slice(0, JUDGE_TOP_N);
  const verdicts = new Map(); // job id -> verdict

  await mapPool(finalists, JUDGE_CONCURRENCY, async (j) => {
    // Heuristic baseline goes into the prompt as a calibration anchor
    // (JustHireMe pattern) — the judge must justify deviating >20 points.
    const verdict = await judge(candidate, j._job, {
      score: j.score,
      breakdown: j.breakdown,
    });
    if (verdict) verdicts.set(j.id, { verdict, heuristic: j.score });
  });

  let enriched = entry.jobs.map((ui) => {
    const hit = verdicts.get(ui.id);
    if (!hit) return ui;
    const { verdict, heuristic } = hit;
    return {
      ...ui,
      match_score: Math.round(0.7 * verdict.score + 0.3 * heuristic),
      match_reasons: shortList(verdict.matched),
      gaps: shortList(verdict.gaps),
      // Deal-breaker subset of gaps, surfaced separately for a 🚩 treatment.
      red_flags: shortList(verdict.red_flags),
      match_verdict: shortText(verdict.verdict, 12),
      match_reasoning: shortText(verdict.reasoning, 45),
    };
  });

  enriched = enriched.sort((a, b) => b.match_score - a.match_score);
  entry.jobs = await applyFeedbackRerank(userId, enriched);
  entry.judged = true;
}

export async function getMatchedJobs(userId) {
  const hit = cache.get(userId);
  if (hit && hit.expiresAt > Date.now()) return hit.jobs;

  // No resume, no matches. Without one every job passes the gates and the
  // feed fills with unrelated roles (and the judge spends AI calls on them).
  // The Job Matches page already asks for a resume when this is empty.
  const { count, error } = await supabase
    .from("resumes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  if (!error && !count) return [];

  // Return heuristic matches immediately (fast, never times out)…
  const { candidate, scored } = await computeScored(userId);
  const uiJobs = await applyFeedbackRerank(userId, toUiJobs(scored));
  const entry = { jobs: uiJobs, judged: false, expiresAt: Date.now() + CACHE_MS };
  cache.set(userId, entry);

  // …and enrich with the LLM judge in the background (updates the cache).
  judgeInBackground(userId, candidate, scored, entry).catch((e) =>
    console.error("Background judge failed:", e.message),
  );

  return entry.jobs;
}

/**
 * Keyword search over the WHOLE active jobs database, scored against the user's
 * profile. Unlike the personalized matches feed, search does NOT apply the hard
 * gates — a job that the feed filters out (e.g. non-US) must still be findable
 * when the user explicitly searches for it. Such jobs are returned with an
 * `outside_criteria` flag + `gate_reason` so the UI can label them.
 *
 * Searches title, company AND description, so nothing is missed. Fast (no LLM
 * judge) so it can back a live search box.
 */
export async function searchJobs(userId, q, limit = 100) {
  const term = String(q || "").trim().slice(0, 100);
  if (term.length < 2) return [];

  // Sanitize for the PostgREST `or(...ilike...)` filter — commas/parens/*,
  // quotes, backslashes and % would break or widen the pattern.
  const safe = term.replace(/[%,()*"'\\_]/g, " ").replace(/\s+/g, " ").trim();
  if (!safe) return [];

  const candidate = await getCandidateProfile(userId);

  const { data: jobs, error } = await jobsDb
    .from("jobs")
    .select("*")
    .eq("is_active", true)
    // Title and company match any part of the text (trigram indexes);
    // descriptions must contain all the words, through the full-text index
    // from migration 0031 (which replaced the much larger description trigram
    // index). Not a phrase match: the index stores no word positions, so a
    // phrase check re-reads every candidate and "data engineer" timed out;
    // all-words takes 1-2s.
    .or(`title.ilike.%${safe}%,company.ilike.%${safe}%,description.wfts(english).${safe}`)
    .limit(600);
  if (error) throw error;

  const all = (jobs || []).map((row) => ({ row, job: jobView(row) }));
  computeDescSkillScores(candidate, all.map((s) => s.job));

  const ranked = all.map(({ row, job }) => {
    // ignoreGate: score every job; flag (don't drop) the ones outside criteria.
    const m = scoreMatch(candidate, job, undefined, { ignoreGate: true });
    return { ...row, _job: job, ...m };
  });

  // Reserve slots for out-of-criteria jobs so a flood of in-criteria matches
  // can never hide them — the whole point of searching the DB directly.
  //
  // The reservation is a FLOOR, not a cap (M1): give out-of-criteria at least
  // 25% of the limit, but if the in-criteria list is short, let out-of-criteria
  // fill the rest of the page rather than leaving slots empty. Someone
  // searching entirely outside their own role family (all results
  // out-of-criteria) should get a full page, not exactly 25.
  const inCriteria = dedupeJobs(ranked.filter((j) => !j.gateReason).sort(byScoreThenSource));
  const outside = dedupeJobs(ranked.filter((j) => j.gateReason).sort(byScoreThenSource));

  const minOutside = Math.round(limit * 0.25);
  const inCount = Math.min(inCriteria.length, Math.max(limit - minOutside, limit - outside.length));
  const outCount = Math.min(outside.length, limit - inCount);
  const scored = [
    ...inCriteria.slice(0, inCount),
    ...outside.slice(0, outCount),
  ];

  return scored.map(
    ({
      _job, gated, gateReason, score, label, capReason,
      match_score: _stale, description: _d, embedding: _emb,
      breakdown, profile: _prof, skills_required: _sr, skills_preferred: _sp,
      ...rest
    }) => ({
      ...rest,
      is_remote_us: jobIsRemote(_job),
      match_score: score,
      match_breakdown: breakdown,
      cap_reason: capReason || null,
      outside_criteria: Boolean(gateReason),
      gate_reason: gateReason || null,
    }),
  );
}

/** Invalidate a user's cached matches (call after resume re-upload). */
export function invalidateMatches(userId) {
  cache.delete(userId);
}

/**
 * Score an explicit list of job rows against a user's profile — used by the
 * Saved Jobs page, which was rendering the jobs table's stored `match_score`
 * column verbatim (0, written by the collector) so every saved job showed
 * "0% match" (M10). Uses ignoreGate: the user deliberately saved these, so
 * show a real score even for a job the personalized feed would filter out.
 *
 * @param {string} userId
 * @param {object[]} jobRows  raw rows from the `jobs` table
 * @returns {Promise<object[]>} same rows with a real `match_score` +
 *   `match_breakdown`, stale stored `match_score` stripped
 */
export async function scoreJobsForUser(userId, jobRows) {
  if (!Array.isArray(jobRows) || !jobRows.length) return [];
  const candidate = await getCandidateProfile(userId);
  const withDesc = jobRows.map((row) => ({ row, job: jobView(row) }));
  computeDescSkillScores(candidate, withDesc.map((s) => s.job));
  return withDesc.map(({ row, job }) => {
    const m = scoreMatch(candidate, job, undefined, { ignoreGate: true });
    const { match_score: _stale, description: _d, embedding: _emb, profile: _p, ...rest } = row;
    return {
      ...rest,
      is_remote_us: jobIsRemote(job),
      match_score: m.score,
      match_breakdown: m.breakdown,
      cap_reason: m.capReason || null,
    };
  });
}
