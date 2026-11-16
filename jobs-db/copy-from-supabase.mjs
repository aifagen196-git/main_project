// Copies `collector_runs` and `jobs` from Supabase into the jobs database,
// through both REST APIs. Safe to run again: rows are matched on id and
// updated, never duplicated. No packages needed (Node 22's fetch).
//
// Run on the server from the project folder, with the collectors paused
// (disable the GitHub workflow) so nothing changes mid-copy:
//   docker run --rm --env-file .env -v "$PWD/jobs-db:/w:ro" node:22-alpine node /w/copy-from-supabase.mjs
//
// Reads from .env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, JOBS_DB_URL,
// JOBS_DB_SERVICE_KEY. Prints row counts on both sides at the end.

const env = (name) => {
  const v = (process.env[name] || "").trim().replace(/^["']|["']$/g, "");
  if (!v) {
    console.error(`${name} is not set.`);
    process.exit(1);
  }
  return v;
};

const source = { base: `${env("SUPABASE_URL").replace(/\/+$/, "")}/rest/v1`, key: env("SUPABASE_SERVICE_ROLE_KEY") };
const target = { base: `${env("JOBS_DB_URL").replace(/\/+$/, "")}/rest/v1`, key: env("JOBS_DB_SERVICE_KEY") };

const PAGE = 500;
const headers = (db, extra = {}) => ({ apikey: db.key, Authorization: `Bearer ${db.key}`, ...extra });

async function call(db, path, init = {}, attempt = 1) {
  const res = await fetch(`${db.base}/${path}`, { ...init, headers: headers(db, init.headers) });
  if (res.ok) return res;
  const body = await res.text();
  if (attempt < 4 && (res.status >= 500 || res.status === 429)) {
    await new Promise((r) => setTimeout(r, attempt * 2000));
    return call(db, path, init, attempt + 1);
  }
  throw new Error(`${init.method || "GET"} ${path.split("?")[0]} -> ${res.status} ${body.slice(0, 300)}`);
}

async function count(db, table) {
  const res = await call(db, `${table}?select=id&limit=1`, { method: "HEAD", headers: { Prefer: "count=exact" } });
  return Number((res.headers.get("content-range") || "").split("/")[1]);
}

async function copyTable(table) {
  let last = "00000000-0000-0000-0000-000000000000";
  let copied = 0;
  const started = Date.now();
  for (;;) {
    const res = await call(source, `${table}?select=*&id=gt.${last}&order=id&limit=${PAGE}`);
    const rows = await res.json();
    if (!rows.length) break;
    await call(target, `${table}?on_conflict=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows),
    });
    copied += rows.length;
    last = rows[rows.length - 1].id;
    process.stdout.write(`\r${table}: ${copied} rows (${Math.round((Date.now() - started) / 1000)}s)`);
  }
  process.stdout.write("\n");
  return copied;
}

for (const table of ["collector_runs", "jobs"]) {
  await copyTable(table);
}

console.log("\nRow counts       Supabase   jobs database");
for (const table of ["collector_runs", "jobs"]) {
  const [a, b] = await Promise.all([count(source, table), count(target, table)]);
  console.log(`${table.padEnd(16)} ${String(a).padStart(8)}   ${String(b).padStart(8)}${a === b ? "" : "   <- differs"}`);
}
