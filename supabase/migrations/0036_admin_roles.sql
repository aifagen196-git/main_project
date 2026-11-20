-- Admin roles: a super admin can do everything, including managing other
-- admins; a sub-admin ("admin") only reaches the portal sections listed in
-- `permissions`. Everyone who is an admin today becomes a super admin, so no
-- one loses access.
--
-- Section names (backend/src/middleware/adminPermissions.js):
--   dashboard, users, payments, jobs, internal_jobs, collectors, ai_usage,
--   audit_log, system, employees, attendance

alter table public.admins
  add column if not exists role text not null default 'super_admin',
  add column if not exists permissions text[] not null default '{}';

alter table public.admins drop constraint if exists admins_role_check;
alter table public.admins
  add constraint admins_role_check check (role in ('super_admin', 'admin'));

-- New admins are sub-admins with no sections until a super admin grants some.
alter table public.admins alter column role set default 'admin';
