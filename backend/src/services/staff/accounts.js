import crypto from "node:crypto";
import { supabase } from "../../config/supabase.js";

// Sign-in accounts of staff (employees and admins), shared by the Employees
// and Admins pages.

// Finds an existing auth account by email: a customer profile first, then the
// auth users list (staff accounts have no profile).
export async function findAccountId(email) {
  const { data: profile } = await supabase.from("profiles").select("id").eq("email", email).maybeSingle();
  if (profile) return profile.id;
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) return null;
    const hit = data.users.find((u) => (u.email || "").toLowerCase() === email);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

// A first or replacement password chosen by an admin. Longer than the 8 a
// person picks for themselves, because it is passed on to them by hand.
export function adminPasswordProblem(password) {
  if (typeof password !== "string" || password.length < 12) return "The password must be at least 12 characters.";
  if (password.length > 72) return "The password must be at most 72 characters.";
  return null;
}

/**
 * Before an account that already exists becomes staff: if its email was never
 * confirmed, anyone could have signed up with that address and be waiting with
 * a password they know. Replaces it with the admin's choice, or with a random
 * one nobody knows (the emailed link then goes to the address's real owner).
 * Returns { secured } (true = treat it like a new account) or { error }.
 */
export async function secureUnconfirmedAccount(userId, password) {
  const { data, error } = await supabase.auth.admin.getUserById(userId);
  if (error || !data?.user) return { error: "Could not check that account. Please try again." };
  if (data.user.email_confirmed_at) return { secured: false };
  const { error: upErr } = await supabase.auth.admin.updateUserById(userId, {
    password: password || crypto.randomBytes(48).toString("base64url"),
    ...(password ? { email_confirm: true } : {}),
  });
  if (upErr) return { error: upErr.message };
  return { secured: true };
}

/** Removes every authenticator app from an account. Returns { removed } or { error }. */
export async function removeTwoStep(userId) {
  const { data, error } = await supabase.auth.admin.mfa.listFactors({ userId });
  if (error) return { error: "Could not read their sign-in settings." };
  const factors = data?.factors || [];
  for (const f of factors) {
    const { error: delErr } = await supabase.auth.admin.mfa.deleteFactor({ id: f.id, userId });
    if (delErr) return { error: "Could not reset their two-step sign-in." };
  }
  return { removed: factors.length };
}

/**
 * Creates a staff sign-in. Without a password it gets a random one nobody
 * knows, so the person gets in through an emailed "create your password" link.
 * Returns { userId } or { error }.
 */
export async function createStaffAccount(email, { password, fullName } = {}) {
  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password: password || crypto.randomBytes(48).toString("base64url"),
    email_confirm: true,
    user_metadata: { account_type: "staff", ...(fullName ? { full_name: fullName } : {}) },
  });
  if (error) return { error: error.message };
  return { userId: data.user.id };
}
