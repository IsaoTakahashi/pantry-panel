-- Restrict what Supabase's public API roles (anon, authenticated) can do on the
-- app tables (Issue #429).
-- Apply via Supabase Dashboard SQL Editor.
--
-- Supabase grants anon and authenticated ALL privileges on new tables in the
-- public schema. groups had RLS disabled (005 created it and 007 did not cover
-- it), so it was readable and writable through the REST API.
--
-- - Enable RLS on groups with no policy. The frontend does not read groups.
-- - Revoke INSERT/UPDATE/DELETE/TRUNCATE on the five app tables from anon and
--   authenticated, so writes stay blocked even if a table's RLS is off.
--   TRUNCATE is not subject to RLS at all, so this is the only guard against it
--   (render_timings already has RLS with no policy, but is included for this).
-- - SELECT stays: Realtime on stock_items and the RLS policies that read
--   group_members need it.
--
-- All writes go through the backend's connection role, which bypasses RLS and
-- is not affected. Safe to run more than once.
--
-- Verify after applying:
--   SELECT grantee, table_name, grantor, privilege_type
--     FROM information_schema.role_table_grants
--    WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
--    ORDER BY 1, 2;
--   -- Expect only SELECT, REFERENCES and TRIGGER for both roles.
--   SELECT tablename, tableowner, rowsecurity FROM pg_tables WHERE schemaname = 'public';
--   -- Expect rowsecurity = true on every table.
--
-- Rollback:
--   ALTER TABLE public.groups DISABLE ROW LEVEL SECURITY;
--   GRANT INSERT, UPDATE, DELETE, TRUNCATE
--     ON public.groups, public.group_members, public.invitations, public.stock_items,
--        public.render_timings
--     TO anon, authenticated;

ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE
      ON public.groups, public.group_members, public.invitations, public.stock_items,
         public.render_timings
      FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE
      ON public.groups, public.group_members, public.invitations, public.stock_items,
         public.render_timings
      FROM authenticated;
  END IF;
END $$;
