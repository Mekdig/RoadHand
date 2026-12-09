-- Migration: driver time off
-- Days a driver is unavailable (home time, vacation, sick, other), shown on the Schedule page.

create table if not exists public.driver_time_off (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs(id) on delete cascade,
  driver_id   uuid not null references public.drivers(id) on delete cascade,
  start_date  date not null,
  end_date    date not null,
  kind        text not null default 'Home time' check (kind in ('Home time', 'Vacation', 'Sick', 'Other')),
  note        text,
  created_by  uuid references public.profiles(id) default auth.uid(),
  created_at  timestamptz not null default now(),
  check (end_date >= start_date)
);
create index if not exists driver_time_off_org_dates_idx on public.driver_time_off (org_id, start_date, end_date);
create index if not exists driver_time_off_driver_idx on public.driver_time_off (driver_id);
create index if not exists driver_time_off_created_by_idx on public.driver_time_off (created_by);

-- org_id must match the driver's carrier
create or replace function public.driver_time_off_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from drivers d where d.id = new.driver_id and d.org_id = new.org_id) then
    raise exception 'Driver is not in this carrier' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.driver_time_off_check() from public, anon, authenticated;
drop trigger if exists driver_time_off_check on public.driver_time_off;
create trigger driver_time_off_check before insert or update on public.driver_time_off
  for each row execute function public.driver_time_off_check();

alter table public.driver_time_off enable row level security;
grant select, insert, update, delete on public.driver_time_off to authenticated;

-- Same visibility as the driver record: their dispatcher, the owner, approved portal viewers, and the driver
create policy time_off_read on public.driver_time_off for select to authenticated
  using (org_id = (select auth_org())
         and exists (select 1 from public.drivers d
                      where d.id = driver_time_off.driver_id
                        and (can_view_dispatcher(d.dispatcher_id) or d.profile_id = (select auth.uid()))));

-- Only the driver's dispatcher or the owner can add, change or remove time off
create policy time_off_insert on public.driver_time_off for insert to authenticated
  with check (org_id = (select auth_org())
              and exists (select 1 from public.drivers d
                           where d.id = driver_time_off.driver_id and can_edit_dispatcher(d.dispatcher_id)));
create policy time_off_update on public.driver_time_off for update to authenticated
  using      (org_id = (select auth_org())
              and exists (select 1 from public.drivers d
                           where d.id = driver_time_off.driver_id and can_edit_dispatcher(d.dispatcher_id)))
  with check (org_id = (select auth_org())
              and exists (select 1 from public.drivers d
                           where d.id = driver_time_off.driver_id and can_edit_dispatcher(d.dispatcher_id)));
create policy time_off_delete on public.driver_time_off for delete to authenticated
  using (org_id = (select auth_org())
         and exists (select 1 from public.drivers d
                      where d.id = driver_time_off.driver_id and can_edit_dispatcher(d.dispatcher_id)));

do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'driver_time_off') then
    alter publication supabase_realtime add table public.driver_time_off;
  end if;
end $$;
