import { supabase } from "../../config/supabase.js";

// Everyone who can use the staff tools: employees (active or not, so old
// messages keep a name) and admins. Cached briefly: chat calls this often and
// the team changes rarely.
//
// Returns Map<user_id, { id, name, email, title, isAdmin, active }>.
let cache = null;
let cachedAt = 0;
let loading = null; // one rebuild shared by every request that arrives meanwhile
let generation = 0; // bumped on clear, so a rebuild started earlier isn't kept
const TTL_MS = 60 * 1000;

export function clearStaffDirectory() {
  cache = null;
  loading = null;
  generation += 1;
}

export async function staffDirectory() {
  if (cache && Date.now() - cachedAt < TTL_MS) return cache;
  if (!loading) {
    const gen = generation;
    const p = buildDirectory().then((map) => {
      if (gen === generation) {
        cache = map;
        cachedAt = Date.now();
      }
      return map;
    });
    loading = p;
    p.finally(() => { if (loading === p) loading = null; }).catch(() => {});
  }
  return loading;
}

async function buildDirectory() {

  const [{ data: employees, error: eErr }, { data: admins, error: aErr }] = await Promise.all([
    supabase.from("employees").select("user_id, full_name, email, job_title, department, status"),
    supabase.from("admins").select("user_id"),
  ]);
  if (eErr || aErr) throw new Error((eErr || aErr).message);

  const map = new Map();
  for (const e of employees || []) {
    map.set(e.user_id, {
      id: e.user_id,
      name: e.full_name,
      email: e.email,
      title: e.job_title || e.department || null,
      isAdmin: false,
      active: e.status === "active",
    });
  }

  // Admins who aren't employees: name from their profile, else their email.
  const adminIds = (admins || []).map((a) => a.user_id);
  const missing = adminIds.filter((id) => !map.has(id));
  const profiles = new Map();
  if (missing.length) {
    const { data } = await supabase.from("profiles").select("id, full_name, email").in("id", missing);
    for (const p of data || []) profiles.set(p.id, p);
  }
  // Staff-only admin accounts have no profile: read them all at once.
  const noProfile = missing.filter((id) => !profiles.has(id));
  await Promise.all(
    noProfile.map(async (id) => {
      const { data } = await supabase.auth.admin.getUserById(id);
      profiles.set(id, { full_name: data?.user?.user_metadata?.full_name, email: data?.user?.email });
    }),
  );
  for (const id of adminIds) {
    const known = map.get(id);
    if (known) {
      known.isAdmin = true;
      known.active = true;
      continue;
    }
    const p = profiles.get(id);
    map.set(id, {
      id,
      name: p?.full_name || (p?.email ? p.email.split("@")[0] : "Admin"),
      email: p?.email || null,
      title: "Admin",
      isAdmin: true,
      active: true,
    });
  }

  return map;
}

// Public shape of one person (no internal flags beyond what the UI shows).
export const personOut = (p) =>
  p ? { id: p.id, name: p.name, email: p.email, title: p.title, is_admin: p.isAdmin, active: p.active } : null;
