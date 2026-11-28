-- Explicit table privileges for the API roles.
--
-- New Supabase projects can be created with "Grant API access to new tables
-- automatically" turned off, in which case tables in `public` get no grants
-- and every Data API call fails with "permission denied". Grant exactly what
-- the app needs; RLS (see init migration) still limits rows to the owner.

-- The anon role (logged-out app) needs no table access at all.
revoke all on public.rooms, public.tenants, public.profiles from anon;
revoke all on public.tenant_details, public.room_details from anon;

-- Logged-in users: full CRUD on their own rooms / tenants (RLS-filtered).
grant select, insert, update, delete on public.rooms   to authenticated;
grant select, insert, update, delete on public.tenants to authenticated;

-- Views are security_invoker, so they need the base-table grants above plus this.
grant select on public.tenant_details, public.room_details to authenticated;

-- Profiles: read own row, edit only these columns (created by trigger).
grant select on public.profiles to authenticated;
grant update (name, pg_name, phone_number) on public.profiles to authenticated;

-- Helper functions used inside the views must be callable by the caller.
grant execute on function public.pg_today()                                                 to authenticated;
grant execute on function public.tenant_months_elapsed(timestamptz, timestamptz)            to authenticated;
grant execute on function public.tenant_days_since_last_payment(timestamptz, timestamptz)   to authenticated;
grant execute on function public.tenant_is_overdue(timestamptz, timestamptz)                to authenticated;
grant execute on function public.tenant_current_due(timestamptz, timestamptz, int, int)     to authenticated;
