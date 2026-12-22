import { supabase } from "../config/supabase.js";

const PAGE = 1000; // PostgREST returns at most 1,000 rows per request

/** Reads every row of a query, a page at a time. `query` builds it afresh. */
export async function readAll(query) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/** Staff can also have a customer profile (e.g. an admin who tried the site);
 * they aren't consultants. */
export async function staffIds() {
  const [admins, employees] = await Promise.all([
    readAll(() => supabase.from("admins").select("user_id").order("user_id")),
    readAll(() => supabase.from("employees").select("user_id").order("user_id")),
  ]);
  return new Set([...admins, ...employees].map((r) => r.user_id));
}
