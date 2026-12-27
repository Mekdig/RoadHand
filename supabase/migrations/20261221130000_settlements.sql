-- Driver settlements: each driver's pay setup, and pay statements built from their delivered loads.
-- Only the owner and people with Accounting access manage pay. Drivers see their own
-- settlements once issued, read-only.

alter table public.invoice_settings
  add column if not exists next_settlement_number int not null default 1001 check (next_settlement_number between 1 and 999999999);

-- How a driver is paid
create table if not exists public.driver_pay (
  driver_id uuid primary key references public.drivers(id) on delete cascade,
  org_id uuid not null references public.orgs(id) on delete cascade,
  pay_type text not null default 'percent' check (pay_type in ('percent','per_mile','flat')),
  pay_rate numeric(10,3) not null default 0 check (pay_rate >= 0 and pay_rate <= 100000),
  -- Deductions taken every settlement, e.g. [{"description":"Insurance","amount":125}]
  recurring jsonb not null default '[]'::jsonb
    check (jsonb_typeof(recurring) = 'array' and jsonb_array_length(recurring) <= 20),
  -- Per-mile pay also covers deadhead (empty) miles
  pay_deadhead boolean not null default false,
  -- Show each load's rate (gross before fees) on the driver's statement
  show_rate boolean not null default true,
  updated_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now(),
  check (pay_type <> 'percent' or pay_rate <= 100)
);
create index if not exists driver_pay_org_id_idx on public.driver_pay (org_id);
create index if not exists driver_pay_updated_by_idx on public.driver_pay (updated_by);
alter table public.driver_pay enable row level security;

drop policy if exists driver_pay_all on public.driver_pay;
create policy driver_pay_all on public.driver_pay for all to authenticated
  using (org_id = (select auth_org()) and (select has_access('accounting')))
  with check (org_id = (select auth_org()) and (select has_access('accounting'))
              and exists (select 1 from drivers d where d.id = driver_pay.driver_id and d.org_id = driver_pay.org_id));

create or replace function public.driver_pay_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare e jsonb;
begin
  for e in select * from jsonb_array_elements(new.recurring) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'amount') <> 'number'
       or (e->>'amount')::numeric < 0 or (e->>'amount')::numeric > 1000000
       or coalesce(length(trim(e->>'description')), 0) not between 1 and 120 then
      raise exception 'Each deduction needs a name and an amount' using errcode = '23514';
    end if;
  end loop;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists driver_pay_check on public.driver_pay;
create trigger driver_pay_check before insert or update on public.driver_pay
  for each row execute function public.driver_pay_check();
revoke execute on function public.driver_pay_check() from public, anon, authenticated;

-- Pay statements
create table if not exists public.settlements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  number text not null,
  period_start date not null,
  period_end date not null,
  status text not null default 'Draft' check (status in ('Draft','Issued','Paid','Void')),
  pay_type text not null check (pay_type in ('percent','per_mile','flat')),
  pay_rate numeric(10,3) not null default 0,
  pay_deadhead boolean not null default false,
  truck text check (truck is null or length(truck) <= 40),
  -- [{"kind":"load","load_id":"…","description":"L-1004 Dallas, TX → Houston, TX","miles":240,"amount":1100},
  --  {"kind":"add","description":"Detention","amount":75},
  --  {"kind":"deduct","description":"Fuel","date":"2026-12-01","note":"Fuel 11/15 - 11/30","amount":200}]
  -- Load lines may also carry rate, pickup_date, delivery_date, dh_miles.
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) <= 300),
  gross numeric(12,2) not null default 0,
  deductions numeric(12,2) not null default 0,
  net numeric(12,2) not null default 0,
  notes text check (notes is null or length(notes) <= 1000),
  issued_at timestamptz,
  paid_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (org_id, number),
  check (period_end >= period_start and period_end - period_start <= 366)
);
create index if not exists settlements_org_id_idx on public.settlements (org_id);
create index if not exists settlements_driver_id_idx on public.settlements (driver_id);
create index if not exists settlements_created_by_idx on public.settlements (created_by);
alter table public.settlements enable row level security;

-- One load is paid on one settlement only
create table if not exists public.settlement_loads (
  load_id uuid primary key references public.loads(id) on delete cascade,
  settlement_id uuid not null references public.settlements(id) on delete cascade,
  org_id uuid not null references public.orgs(id) on delete cascade
);
create index if not exists settlement_loads_settlement_id_idx on public.settlement_loads (settlement_id);
create index if not exists settlement_loads_org_id_idx on public.settlement_loads (org_id);
alter table public.settlement_loads enable row level security;
drop policy if exists settlement_loads_read on public.settlement_loads;
create policy settlement_loads_read on public.settlement_loads for select to authenticated
  using (org_id = (select auth_org()) and (select has_access('accounting')));

drop policy if exists settlements_read on public.settlements;
create policy settlements_read on public.settlements for select to authenticated
  using (org_id = (select auth_org()) and (
           (select has_access('accounting'))
           or (driver_id = (select my_driver_id()) and status in ('Issued','Paid'))));
drop policy if exists settlements_update on public.settlements;
create policy settlements_update on public.settlements for update to authenticated
  using (org_id = (select auth_org()) and (select has_access('accounting')))
  with check (org_id = (select auth_org()) and (select has_access('accounting')));
drop policy if exists settlements_delete on public.settlements;
create policy settlements_delete on public.settlements for delete to authenticated
  using (org_id = (select auth_org()) and (select has_access('accounting')) and status = 'Draft');
-- New settlements come only from create_settlement()

-- Check lines, work out totals, and enforce Draft → Issued → Paid (Void ends it)
create or replace function public.settlements_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare e jsonb; g numeric := 0; d numeric := 0; amt numeric; old_loads uuid[] := '{}'; lid uuid; taken text;
begin
  if tg_op = 'UPDATE' then
    if new.org_id <> old.org_id or new.driver_id <> old.driver_id or new.number <> old.number
       or new.created_at <> old.created_at or new.created_by is distinct from old.created_by then
      raise exception 'That can''t be changed' using errcode = '23514';
    end if;
    if old.status = 'Void' then raise exception 'This settlement is void' using errcode = '23514'; end if;
    if new.status <> old.status and not (
         (old.status = 'Draft' and new.status in ('Issued','Void'))
      or (old.status = 'Issued' and new.status in ('Draft','Paid','Void'))
      or (old.status = 'Paid' and new.status = 'Issued')) then
      raise exception 'Can''t go from % to %', old.status, new.status using errcode = '23514';
    end if;
    -- Only drafts can change their loads, amounts and dates
    if old.status <> 'Draft' and (new.lines <> old.lines or new.period_start <> old.period_start
         or new.period_end <> old.period_end or new.pay_type <> old.pay_type or new.pay_rate <> old.pay_rate
         or new.pay_deadhead <> old.pay_deadhead or new.truck is distinct from old.truck) then
      raise exception 'Reopen it as a draft to change amounts' using errcode = '23514';
    end if;
    select coalesce(array_agg((x->>'load_id')::uuid), '{}') into old_loads
      from jsonb_array_elements(old.lines) x where x->>'kind' = 'load';
  end if;

  for e in select * from jsonb_array_elements(new.lines) loop
    if jsonb_typeof(e) <> 'object' or coalesce(e->>'kind', '') not in ('load','add','deduct')
       or jsonb_typeof(e->'amount') <> 'number' then
      raise exception 'Each line needs a type and an amount' using errcode = '23514';
    end if;
    amt := (e->>'amount')::numeric;
    if amt < 0 or amt > 1000000 then raise exception 'Amounts must be between 0 and 1,000,000' using errcode = '23514'; end if;
    if coalesce(length(trim(e->>'description')), 0) not between 1 and 160 then
      raise exception 'Each line needs a description' using errcode = '23514';
    end if;
    if e ? 'miles' and e->'miles' <> 'null'::jsonb and (jsonb_typeof(e->'miles') <> 'number' or (e->>'miles')::numeric not between 0 and 100000) then
      raise exception 'Miles must be a number' using errcode = '23514';
    end if;
    if e ? 'dh_miles' and e->'dh_miles' <> 'null'::jsonb and (jsonb_typeof(e->'dh_miles') <> 'number' or (e->>'dh_miles')::numeric not between 0 and 100000) then
      raise exception 'Deadhead miles must be a number' using errcode = '23514';
    end if;
    if e ? 'rate' and e->'rate' <> 'null'::jsonb and (jsonb_typeof(e->'rate') <> 'number' or (e->>'rate')::numeric not between 0 and 10000000) then
      raise exception 'Rate must be a number' using errcode = '23514';
    end if;
    if coalesce(length(e->>'note'), 0) > 200 then raise exception 'Notes can be up to 200 characters' using errcode = '23514'; end if;
    begin
      perform (nullif(e->>'date', ''))::date, (nullif(e->>'pickup_date', ''))::date, (nullif(e->>'delivery_date', ''))::date;
    exception when others then raise exception 'A date on a line isn''t valid' using errcode = '23514';
    end;
    if e->>'kind' = 'load' then
      begin lid := (e->>'load_id')::uuid; exception when others then lid := null; end;
      if lid is null then raise exception 'Load line without a load' using errcode = '23514'; end if;
      if not (lid = any(old_loads)) and not exists (
           select 1 from loads l where l.id = lid and l.org_id = new.org_id and l.driver_id = new.driver_id) then
        raise exception 'That load isn''t this driver''s' using errcode = '23514';
      end if;
      select s.number into taken from settlement_loads sl join settlements s on s.id = sl.settlement_id
       where sl.load_id = lid and sl.settlement_id <> new.id;
      if taken is not null and new.status <> 'Void' then
        raise exception 'A load is already on settlement %', taken using errcode = '23505';
      end if;
    end if;
    if e->>'kind' = 'deduct' then d := d + amt; else g := g + amt; end if;
  end loop;
  new.gross := round(g, 2);
  new.deductions := round(d, 2);
  new.net := round(g - d, 2);
  new.notes := nullif(trim(coalesce(new.notes, '')), '');

  if new.status = 'Draft' then new.issued_at := null; new.paid_at := null; end if;
  if new.status = 'Issued' then new.issued_at := coalesce(new.issued_at, now()); new.paid_at := null; end if;
  if new.status = 'Paid' then new.paid_at := coalesce(new.paid_at, now()); end if;
  if tg_op = 'UPDATE' and new.status = 'Issued' and old.status = 'Draft' then new.issued_at := now(); end if;
  return new;
end $$;
drop trigger if exists settlements_guard on public.settlements;
create trigger settlements_guard before insert or update on public.settlements
  for each row execute function public.settlements_guard();
revoke execute on function public.settlements_guard() from public, anon, authenticated;

-- Keep settlement_loads in step, and log status changes
create or replace function public.settlements_sync()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from settlement_loads where settlement_id = new.id;
  if new.status <> 'Void' then
    insert into settlement_loads (load_id, settlement_id, org_id)
    select distinct (x->>'load_id')::uuid, new.id, new.org_id
      from jsonb_array_elements(new.lines) x
     where x->>'kind' = 'load' and exists (select 1 from loads l where l.id = (x->>'load_id')::uuid);
  end if;
  if tg_op = 'UPDATE' and new.status <> old.status then
    insert into audit_log (org_id, actor, action)
    values (new.org_id, auth.uid(), 'Settlement ' || new.number || ' marked ' || new.status);
  end if;
  return new;
end $$;
drop trigger if exists settlements_sync on public.settlements;
create trigger settlements_sync after insert or update on public.settlements
  for each row execute function public.settlements_sync();
revoke execute on function public.settlements_sync() from public, anon, authenticated;

-- "700 Motor City Blvd, Detroit, MI 48201" -> "Detroit, MI"
create or replace function public.city_state(a text)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(coalesce(a, ''), '^(?:.*,\s*)?([^,]+),\s*([A-Z]{2})\M.*$', '\1, \2')
$$;

-- Build a draft settlement from the driver's delivered loads that haven't been paid yet
create or replace function public.create_settlement(p_driver uuid, p_start date, p_end date)
returns public.settlements language plpgsql security definer set search_path = public as $$
declare dr drivers; p driver_pay; s invoice_settings; st settlements; num text; lines jsonb := '[]'::jsonb;
        r record; amt numeric; org uuid := auth_org();
begin
  if not has_access('accounting') then raise exception 'Only Accounting can create settlements' using errcode = '42501'; end if;
  select * into dr from drivers where id = p_driver and org_id = org;
  if dr.id is null then raise exception 'Driver not found' using errcode = 'P0002'; end if;
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'Pick a valid pay period' using errcode = '23514';
  end if;
  select * into p from driver_pay where driver_id = dr.id;
  if p.driver_id is null then
    p.pay_type := 'percent'; p.pay_rate := 0; p.recurring := '[]'::jsonb; p.pay_deadhead := false; p.show_rate := true;
  end if;

  for r in
    select l.id, l.load_no, l.origin, l.dest, l.pickup_date, l.delivery_date, lr.rate
      from loads l left join load_rates lr on lr.load_id = l.id
     where l.org_id = org and l.driver_id = dr.id and l.status = 'Empty'
       and coalesce(l.delivery_date, l.pickup_date, l.created_at::date) <= p_end
       and not exists (select 1 from settlement_loads sl where sl.load_id = l.id)
     order by coalesce(l.delivery_date, l.pickup_date, l.created_at::date), l.load_no
     limit 200
  loop
    amt := case p.pay_type
             when 'percent' then round(coalesce(r.rate, 0) * p.pay_rate / 100, 2)
             when 'flat' then round(p.pay_rate, 2)
             else 0 end;
    lines := lines || jsonb_build_array(jsonb_build_object(
      'kind', 'load', 'load_id', r.id,
      'description', left(r.load_no || ' ' || public.city_state(r.origin) || ' → ' || public.city_state(r.dest), 160),
      'pickup_date', r.pickup_date, 'delivery_date', r.delivery_date,
      'miles', null, 'dh_miles', null, 'amount', amt)
      || case when p.show_rate and r.rate is not null then jsonb_build_object('rate', r.rate) else '{}'::jsonb end);
  end loop;
  lines := lines || coalesce((select jsonb_agg(jsonb_build_object('kind', 'deduct', 'description', e->>'description', 'date', p_end, 'amount', (e->>'amount')::numeric))
                                from jsonb_array_elements(p.recurring) e), '[]'::jsonb);

  insert into invoice_settings (org_id) values (org) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = org for update;
  loop
    num := 'STL-' || s.next_settlement_number;
    exit when not exists (select 1 from settlements where org_id = org and number = num);
    s.next_settlement_number := s.next_settlement_number + 1;
  end loop;
  update invoice_settings set next_settlement_number = s.next_settlement_number + 1 where org_id = org;

  insert into settlements (org_id, driver_id, number, period_start, period_end, pay_type, pay_rate, pay_deadhead, truck, lines)
  values (org, dr.id, num, p_start, p_end, p.pay_type, p.pay_rate, p.pay_deadhead, left(dr.truck, 40), lines)
  returning * into st;
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created settlement ' || num || ' for ' || dr.name);
  return st;
end $$;
revoke execute on function public.create_settlement(uuid, date, date) from public, anon;
grant execute on function public.create_settlement(uuid, date, date) to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='settlements') then
    alter publication supabase_realtime add table public.settlements;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='driver_pay') then
    alter publication supabase_realtime add table public.driver_pay;
  end if;
end $$;
