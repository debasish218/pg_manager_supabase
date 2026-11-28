-- =====================================================================
-- PG Manager — Supabase schema
--
-- Replaces the .NET / Hono backend. All business rules that used to live
-- in RoomService / TenantService / AuthController are enforced here so
-- the mobile app can talk to Supabase directly:
--   * Row Level Security  -> every user only sees/changes their own data
--   * Triggers            -> capacity checks, unique room numbers, etc.
--   * Views               -> computed fields (currentDue, isOverdue, ...)
--   * RPC functions       -> payment update, account deletion
-- =====================================================================


-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

-- One row per auth user (replaces the old Users table).
create table public.profiles (
    id           uuid primary key references auth.users (id) on delete cascade,
    email        text,
    phone_number text,
    name         text,
    pg_name      text not null default 'My PG',
    role         text not null default 'User',
    created_at   timestamptz not null default now(),
    updated_at   timestamptz
);

create table public.rooms (
    id           bigint generated always as identity primary key,
    user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
    room_number  int  not null,
    sharing_type int  not null check (sharing_type between 1 and 6),   -- 1=Single ... 6=Six
    total_beds   int  not null check (total_beds between 1 and 10),
    rent_per_bed int  not null default 0,
    floor        int  not null default 0,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz,
    constraint rooms_user_id_room_number_key unique (user_id, room_number)
);

create table public.tenants (
    id             bigint generated always as identity primary key,
    user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
    -- NO ACTION (not RESTRICT) so that deleting a user can cascade through rooms + tenants
    room_id        bigint not null references public.rooms (id),
    name           varchar(100) not null,
    phone_number   varchar(15)  not null check (phone_number ~ '^\d{10}$'),
    advance_amount int not null default 0 check (advance_amount between 0 and 1000000),
    join_date      timestamptz not null,
    last_paid_date timestamptz,
    is_active      boolean not null default true,
    due_amount     int not null default 0 check (due_amount >= 0),   -- stored residual from partial payments
    created_at     timestamptz not null default now(),
    updated_at     timestamptz
);

create index tenants_user_id_idx        on public.tenants (user_id);
create index tenants_room_id_idx        on public.tenants (room_id);
create index tenants_is_active_idx      on public.tenants (is_active);
create index tenants_last_paid_date_idx on public.tenants (last_paid_date);
create index tenants_name_idx           on public.tenants (name);
create index tenants_phone_number_idx   on public.tenants (phone_number);


-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.rooms    enable row level security;
alter table public.tenants  enable row level security;

create policy "Users can view own profile" on public.profiles
    for select to authenticated using (id = (select auth.uid()));
create policy "Users can update own profile" on public.profiles
    for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "Users manage own rooms" on public.rooms
    for all to authenticated
    using (user_id = (select auth.uid()))
    with check (user_id = (select auth.uid()));

create policy "Users manage own tenants" on public.tenants
    for all to authenticated
    using (user_id = (select auth.uid()))
    with check (user_id = (select auth.uid()));

-- Profiles: users may only edit these columns (not id / role / email).
revoke insert, update, delete on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (name, pg_name, phone_number) on public.profiles to authenticated;


-- ---------------------------------------------------------------------
-- Rent calculation helpers (port of Tenant.cs computed properties)
-- "Today" is the UTC date, exactly like DateTime.UtcNow.Date in .NET.
-- ---------------------------------------------------------------------

create or replace function public.pg_today()
returns date
language sql stable
set search_path = ''
as $$ select (now() at time zone 'utc')::date $$;

-- Number of complete calendar months since last payment (or join date).
-- Same loop as .NET: while (ref.AddMonths(m + 1) <= today) m++.
-- Postgres month arithmetic clamps month-ends exactly like AddMonths.
create or replace function public.tenant_months_elapsed(p_join_date timestamptz, p_last_paid_date timestamptz)
returns int
language plpgsql stable
set search_path = ''
as $$
declare
    v_ref   date := (coalesce(p_last_paid_date, p_join_date) at time zone 'utc')::date;
    v_today date := public.pg_today();
    v_m     int  := 0;
begin
    if v_ref is null then
        return 0;
    end if;
    while (v_ref + make_interval(months => v_m + 1))::date <= v_today loop
        v_m := v_m + 1;
    end loop;
    return v_m;
end;
$$;

create or replace function public.tenant_days_since_last_payment(p_join_date timestamptz, p_last_paid_date timestamptz)
returns int
language sql stable
set search_path = ''
as $$
    select public.pg_today() - (coalesce(p_last_paid_date, p_join_date) at time zone 'utc')::date
$$;

-- Overdue when no payment was ever recorded, or a full month has passed.
create or replace function public.tenant_is_overdue(p_join_date timestamptz, p_last_paid_date timestamptz)
returns boolean
language sql stable
set search_path = ''
as $$
    select p_last_paid_date is null or public.tenant_months_elapsed(p_join_date, p_last_paid_date) > 0
$$;

-- CurrentDue = DueAmount + MonthsElapsed * rent
-- (no payment ever recorded -> rent is due from day 1: (MonthsElapsed + 1) * rent)
create or replace function public.tenant_current_due(
    p_join_date timestamptz, p_last_paid_date timestamptz, p_due_amount int, p_rent int)
returns int
language sql stable
set search_path = ''
as $$
    select coalesce(p_due_amount, 0)
         + (public.tenant_months_elapsed(p_join_date, p_last_paid_date)
            + case when p_last_paid_date is null then 1 else 0 end) * coalesce(p_rent, 0)
$$;


-- ---------------------------------------------------------------------
-- Read views (security_invoker => RLS of the caller applies)
-- ---------------------------------------------------------------------

create view public.tenant_details with (security_invoker = true) as
select
    t.id,
    t.user_id,
    t.name,
    t.phone_number,
    t.room_id,
    r.room_number,
    r.sharing_type,
    r.rent_per_bed                                                   as rent_amount,
    t.advance_amount,
    t.join_date,
    t.last_paid_date,
    t.is_active,
    t.due_amount,
    public.tenant_days_since_last_payment(t.join_date, t.last_paid_date) as days_since_last_payment,
    public.tenant_is_overdue(t.join_date, t.last_paid_date)          as is_overdue,
    public.tenant_current_due(t.join_date, t.last_paid_date, t.due_amount, r.rent_per_bed) as current_due,
    public.tenant_months_elapsed(t.join_date, t.last_paid_date)      as months_elapsed,
    t.created_at
from public.tenants t
join public.rooms r on r.id = t.room_id;

create view public.room_details with (security_invoker = true) as
select
    r.id,
    r.user_id,
    r.room_number,
    r.sharing_type,
    r.total_beds,
    coalesce(a.active_count, 0)                as occupied_beds,
    r.total_beds - coalesce(a.active_count, 0) as available_beds,
    coalesce(a.active_count, 0) < r.total_beds as is_available,
    coalesce(a.active_count, 0)                as active_tenants,
    r.rent_per_bed,
    r.floor,
    r.created_at
from public.rooms r
left join lateral (
    select count(*)::int as active_count
    from public.tenants t
    where t.room_id = r.id and t.is_active
) a on true;

grant select on public.tenant_details, public.room_details to authenticated;


-- ---------------------------------------------------------------------
-- Room rules (port of RoomService)
-- ---------------------------------------------------------------------

create or replace function public.rooms_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
    v_active int;
begin
    if tg_op = 'UPDATE' then
        new.user_id    := old.user_id;      -- ownership can never change
        new.created_at := old.created_at;
        new.updated_at := now();
    end if;

    if tg_op = 'INSERT' or new.room_number <> old.room_number then
        if exists (
            select 1 from public.rooms
            where user_id = new.user_id
              and room_number = new.room_number
              and id is distinct from new.id
        ) then
            raise exception 'Room number already exists';
        end if;
    end if;

    if tg_op = 'UPDATE' and new.total_beds <> old.total_beds then
        select count(*) into v_active
        from public.tenants where room_id = new.id and is_active;
        if new.total_beds < v_active then
            raise exception 'Cannot reduce total beds below occupied beds (currently % active tenant(s) in this room)', v_active;
        end if;
    end if;

    return new;
end;
$$;

create trigger rooms_before_write
    before insert or update on public.rooms
    for each row execute function public.rooms_before_write();

-- security definer: needs to read auth.users so that deleting a whole
-- account (cascade from auth.users) is not blocked by this check.
create or replace function public.rooms_before_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not exists (select 1 from auth.users where id = old.user_id) then
        return old;   -- account is being deleted, allow cascade
    end if;

    if exists (select 1 from public.tenants where room_id = old.id and is_active) then
        raise exception 'Cannot delete room with active tenants';
    end if;

    if exists (select 1 from public.tenants where room_id = old.id) then
        raise exception 'Cannot delete room: it still has inactive tenant records. Delete those tenants first.';
    end if;

    return old;
end;
$$;

create trigger rooms_before_delete
    before delete on public.rooms
    for each row execute function public.rooms_before_delete();


-- ---------------------------------------------------------------------
-- Tenant rules (port of TenantService)
-- Runs as the caller, so RLS hides other users' rooms => "Room not found".
-- ---------------------------------------------------------------------

create or replace function public.tenants_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
    v_room   public.rooms%rowtype;
    v_active int;
begin
    if tg_op = 'INSERT' then
        select * into v_room from public.rooms
        where id = new.room_id and user_id = new.user_id
        for update;
        if not found then
            raise exception 'Room not found';
        end if;

        select count(*) into v_active
        from public.tenants where room_id = new.room_id and is_active;
        if v_active >= v_room.total_beds then
            raise exception 'Room is full (% / % beds occupied)', v_active, v_room.total_beds;
        end if;

        return new;
    end if;

    -- UPDATE
    new.user_id    := old.user_id;
    new.created_at := old.created_at;
    new.updated_at := now();

    if new.room_id <> old.room_id then
        select * into v_room from public.rooms
        where id = new.room_id and user_id = new.user_id
        for update;
        if not found then
            raise exception 'New room not found';
        end if;

        select count(*) into v_active
        from public.tenants where room_id = new.room_id and is_active and id <> new.id;
        if v_active >= v_room.total_beds then
            raise exception 'New room is full (% / % beds occupied)', v_active, v_room.total_beds;
        end if;
    end if;

    if new.is_active and not old.is_active then
        select * into v_room from public.rooms where id = new.room_id for update;
        select count(*) into v_active
        from public.tenants where room_id = new.room_id and is_active and id <> new.id;
        if v_active >= v_room.total_beds then
            raise exception 'Room is full: cannot activate tenant - no available beds';
        end if;
    end if;

    return new;
end;
$$;

create trigger tenants_before_write
    before insert or update on public.tenants
    for each row execute function public.tenants_before_write();


-- ---------------------------------------------------------------------
-- RPC: record a rent payment (port of UpdatePaymentAsync)
-- ---------------------------------------------------------------------

create or replace function public.update_tenant_payment(
    p_tenant_id    bigint,
    p_paid_amount  int,
    p_payment_date timestamptz)
returns void
language plpgsql
set search_path = ''
as $$
declare
    v_tenant public.tenants%rowtype;
    v_rent   int;
    v_due    int;
begin
    select * into v_tenant from public.tenants where id = p_tenant_id for update;
    if not found then
        raise exception 'Tenant not found';
    end if;

    if p_paid_amount is null or p_paid_amount <= 0 then
        raise exception 'Payment amount must be greater than 0';
    end if;

    if p_payment_date is null then
        raise exception 'Payment date is required';
    end if;

    select rent_per_bed into v_rent from public.rooms where id = v_tenant.room_id;
    v_due := public.tenant_current_due(v_tenant.join_date, v_tenant.last_paid_date, v_tenant.due_amount, v_rent);

    if p_paid_amount > v_due then
        raise exception 'Payment amount (₹%) cannot exceed current due (₹%)', p_paid_amount, v_due;
    end if;

    update public.tenants
    set last_paid_date = p_payment_date,
        due_amount     = v_due - p_paid_amount
    where id = p_tenant_id;
end;
$$;


-- ---------------------------------------------------------------------
-- Auth integration
-- ---------------------------------------------------------------------

-- Create a profile automatically for every new auth user
-- (email sign-up passes name / pg_name as user metadata; Google gives full_name).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.profiles (id, email, name, pg_name, phone_number)
    values (
        new.id,
        new.email,
        coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), new.raw_user_meta_data ->> 'full_name'),
        coalesce(nullif(new.raw_user_meta_data ->> 'pg_name', ''), 'My PG'),
        nullif(new.raw_user_meta_data ->> 'phone_number', '')
    );
    return new;
end;
$$;

create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();

create or replace function public.profiles_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if new.pg_name is null or btrim(new.pg_name) = '' then
        raise exception 'PG name is required';
    end if;
    new.updated_at := now();
    return new;
end;
$$;

create trigger profiles_before_update
    before update on public.profiles
    for each row execute function public.profiles_before_update();

-- RPC: delete the caller's account and all their data (port of DELETE /auth/profile)
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then
        raise exception 'Not authenticated';
    end if;

    delete from public.tenants where user_id = v_uid;
    delete from public.rooms   where user_id = v_uid;
    delete from auth.users     where id = v_uid;   -- cascades to profiles
end;
$$;


-- ---------------------------------------------------------------------
-- Function permissions
-- ---------------------------------------------------------------------

revoke execute on function public.update_tenant_payment(bigint, int, timestamptz) from public, anon;
revoke execute on function public.delete_my_account()                            from public, anon;
revoke execute on function public.handle_new_user()                              from public, anon, authenticated;
revoke execute on function public.rooms_before_delete()                          from public, anon, authenticated;

grant execute on function public.update_tenant_payment(bigint, int, timestamptz) to authenticated;
grant execute on function public.delete_my_account()                            to authenticated;
