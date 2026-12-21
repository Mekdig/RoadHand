-- Pay periods ("settlement runs"): one consecutively numbered batch per period that holds every
-- driver's settlement. Posting issues them all to the drivers.

alter table public.invoice_settings
  add column if not exists next_run_number int not null default 1 check (next_run_number between 1 and 999999999);

-- Owner-operators are paid as the truck (truck net pay); company drivers as the driver
alter table public.driver_pay
  add column if not exists owner_operator boolean not null default false;

create table if not exists public.settlement_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  number int not null check (number between 1 and 999999999),
  period_start date not null,
  period_end date not null,
  status text not null default 'Open' check (status in ('Open','Posted')),
  notes text check (notes is null or length(notes) <= 500),
  posted_at timestamptz,
  posted_by uuid references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (org_id, number),
  check (period_end >= period_start and period_end - period_start <= 366)
);
create index if not exists settlement_runs_org_id_idx on public.settlement_runs (org_id);
create index if not exists settlement_runs_created_by_idx on public.settlement_runs (created_by);
create index if not exists settlement_runs_posted_by_idx on public.settlement_runs (posted_by);
alter table public.settlement_runs enable row level security;

drop policy if exists settlement_runs_read on public.settlement_runs;
create policy settlement_runs_read on public.settlement_runs for select to authenticated
  using (org_id = (select auth_org()) and (select has_access('accounting')));
drop policy if exists settlement_runs_update on public.settlement_runs;
create policy settlement_runs_update on public.settlement_runs for update to authenticated
  using (org_id = (select auth_org()) and (select has_access('accounting')))
  with check (org_id = (select auth_org()) and (select has_access('accounting')));

-- Only notes change directly; the rest goes through the functions below
create or replace function public.settlement_runs_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('roadhand.run', true), '') <> 'on' then
    new.org_id := old.org_id; new.number := old.number; new.period_start := old.period_start;
    new.period_end := old.period_end; new.status := old.status; new.posted_at := old.posted_at;
    new.posted_by := old.posted_by; new.created_by := old.created_by; new.created_at := old.created_at;
  end if;
  new.notes := nullif(trim(coalesce(new.notes, '')), '');
  return new;
end $$;
drop trigger if exists settlement_runs_guard on public.settlement_runs;
create trigger settlement_runs_guard before update on public.settlement_runs
  for each row execute function public.settlement_runs_guard();
revoke execute on function public.settlement_runs_guard() from public, anon, authenticated;

alter table public.settlements
  add column if not exists run_id uuid references public.settlement_runs(id) on delete set null;
create index if not exists settlements_run_id_idx on public.settlements (run_id);

-- run_id is set only by the run functions
create or replace function public.settlements_run_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.run_id is distinct from old.run_id and coalesce(current_setting('roadhand.run', true), '') <> 'on' then
    new.run_id := old.run_id;
  end if;
  return new;
end $$;
drop trigger if exists settlements_run_guard on public.settlements;
create trigger settlements_run_guard before update on public.settlements
  for each row execute function public.settlements_run_guard();
revoke execute on function public.settlements_run_guard() from public, anon, authenticated;

-- New pay period: next consecutive number (or the one given, e.g. to continue from another system),
-- with a draft settlement for each chosen driver
create or replace function public.create_settlement_run(p_start date, p_end date, p_drivers uuid[], p_number int default null)
returns public.settlement_runs language plpgsql security definer set search_path = public as $$
declare org uuid := auth_org(); s invoice_settings; r settlement_runs; num int; d uuid; st settlements; n int;
begin
  if not has_access('accounting') then raise exception 'Only Accounting can create pay periods' using errcode = '42501'; end if;
  if p_start is null or p_end is null or p_end < p_start then raise exception 'Pick a valid pay period' using errcode = '23514'; end if;
  n := coalesce(array_length(p_drivers, 1), 0);
  if n = 0 or n > 300 then raise exception 'Pick at least one driver' using errcode = '23514'; end if;
  if exists (select 1 from unnest(p_drivers) x(id) where not exists (select 1 from drivers where id = x.id and org_id = org)) then
    raise exception 'Driver not found' using errcode = 'P0002';
  end if;
  insert into invoice_settings (org_id) values (org) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = org for update;
  if p_number is not null then
    if p_number < 1 then raise exception 'The number must be 1 or more' using errcode = '23514'; end if;
    if exists (select 1 from settlement_runs where org_id = org and number = p_number) then
      raise exception 'Pay period #% already exists', p_number using errcode = '23505';
    end if;
    num := p_number;
  else
    num := s.next_run_number;
    while exists (select 1 from settlement_runs where org_id = org and number = num) loop num := num + 1; end loop;
  end if;
  update invoice_settings set next_run_number = greatest(s.next_run_number, num + 1) where org_id = org;
  insert into settlement_runs (org_id, number, period_start, period_end) values (org, num, p_start, p_end) returning * into r;
  perform set_config('roadhand.run', 'on', true);
  foreach d in array p_drivers loop
    st := create_settlement(d, p_start, p_end);
    update settlements set run_id = r.id where id = st.id;
  end loop;
  perform set_config('roadhand.run', '', true);
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created pay period #' || num || ' (' || n || ' drivers)');
  return r;
end $$;
revoke execute on function public.create_settlement_run(date, date, uuid[], int) from public, anon;
grant execute on function public.create_settlement_run(date, date, uuid[], int) to authenticated;

-- Add one more driver to an open pay period
create or replace function public.add_to_settlement_run(p_run uuid, p_driver uuid)
returns public.settlements language plpgsql security definer set search_path = public as $$
declare r settlement_runs; st settlements;
begin
  if not has_access('accounting') then raise exception 'Only Accounting can change pay periods' using errcode = '42501'; end if;
  select * into r from settlement_runs where id = p_run and org_id = auth_org();
  if r.id is null then raise exception 'Pay period not found' using errcode = 'P0002'; end if;
  if r.status <> 'Open' then raise exception 'This pay period is posted' using errcode = '23514'; end if;
  if exists (select 1 from settlements where run_id = r.id and driver_id = p_driver and status <> 'Void') then
    raise exception 'That driver is already in this pay period' using errcode = '23505';
  end if;
  st := create_settlement(p_driver, r.period_start, r.period_end);
  perform set_config('roadhand.run', 'on', true);
  update settlements set run_id = r.id where id = st.id returning * into st;
  perform set_config('roadhand.run', '', true);
  return st;
end $$;
revoke execute on function public.add_to_settlement_run(uuid, uuid) from public, anon;
grant execute on function public.add_to_settlement_run(uuid, uuid) to authenticated;

-- Post: every draft in the period is issued (drivers see it). Unpost reopens the period
-- (settlements stay issued; reopen any of them one by one to edit).
create or replace function public.post_settlement_run(p_run uuid, p_post boolean)
returns public.settlement_runs language plpgsql security definer set search_path = public as $$
declare r settlement_runs; n int;
begin
  if not has_access('accounting') then raise exception 'Only Accounting can post pay periods' using errcode = '42501'; end if;
  select * into r from settlement_runs where id = p_run and org_id = auth_org() for update;
  if r.id is null then raise exception 'Pay period not found' using errcode = 'P0002'; end if;
  perform set_config('roadhand.run', 'on', true);
  if p_post then
    update settlements set status = 'Issued' where run_id = r.id and status = 'Draft';
    get diagnostics n = row_count;
    update settlement_runs set status = 'Posted', posted_at = now(), posted_by = auth.uid() where id = r.id returning * into r;
    insert into audit_log (org_id, actor, action) values (r.org_id, auth.uid(), 'Posted pay period #' || r.number || ' (' || n || ' settlements issued)');
  else
    update settlement_runs set status = 'Open', posted_at = null, posted_by = null where id = r.id returning * into r;
    insert into audit_log (org_id, actor, action) values (r.org_id, auth.uid(), 'Reopened pay period #' || r.number);
  end if;
  perform set_config('roadhand.run', '', true);
  return r;
end $$;
revoke execute on function public.post_settlement_run(uuid, boolean) from public, anon;
grant execute on function public.post_settlement_run(uuid, boolean) to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='settlement_runs') then
    alter publication supabase_realtime add table public.settlement_runs;
  end if;
end $$;
