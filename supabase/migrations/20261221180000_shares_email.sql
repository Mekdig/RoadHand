-- Shared expenses: a deduction can be split between the driver and the truck ("share" = the driver's %).
-- Emailing settlements to drivers: remember when and to whom.

alter table public.settlements
  add column if not exists emailed_at timestamptz,
  add column if not exists emailed_to text check (emailed_to is null or length(emailed_to) <= 200);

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
    p.pay_type := 'percent'; p.pay_rate := 0; p.recurring := '[]'::jsonb; p.show_rate := true;
    p.dispatch_fee_pct := 0; p.pay_terms_days := 0;
  end if;
  for r in
    select l.id, l.load_no, l.origin, l.dest, l.pickup_date, l.delivery_date, l.loaded_miles, lr.rate
      from loads l left join load_rates lr on lr.load_id = l.id
     where l.org_id = org and l.driver_id = dr.id and l.status = 'Empty'
       and coalesce(l.delivery_date, l.pickup_date, l.created_at::date) <= p_end
       and not exists (select 1 from settlement_loads sl where sl.load_id = l.id)
     order by coalesce(l.delivery_date, l.pickup_date, l.created_at::date), l.load_no
     limit 200
  loop
    -- Percent: of the rate after the dispatch fee. Per mile: loaded miles.
    amt := case p.pay_type
             when 'percent' then round(coalesce(r.rate, 0) * (1 - p.dispatch_fee_pct / 100) * p.pay_rate / 100, 2)
             when 'flat' then round(p.pay_rate, 2)
             else round(coalesce(r.loaded_miles, 0) * p.pay_rate, 2) end;
    lines := lines || jsonb_build_array(jsonb_build_object(
      'kind', 'load', 'load_id', r.id,
      'description', left(r.load_no || ' ' || public.city_state(r.origin) || ' → ' || public.city_state(r.dest), 160),
      'pickup_date', r.pickup_date, 'delivery_date', r.delivery_date,
      'miles', r.loaded_miles, 'amount', amt)
      || case when p.show_rate and r.rate is not null then jsonb_build_object('rate', r.rate) else '{}'::jsonb end);
  end loop;
  -- Shared expenses: the driver is charged their share; 'total' keeps the full expense
  lines := lines || coalesce((select jsonb_agg(jsonb_build_object(
                                'kind', 'deduct', 'description', e->>'description', 'date', p_end,
                                'total', (e->>'amount')::numeric,
                                'share', coalesce((e->>'share')::numeric, 100),
                                'amount', round((e->>'amount')::numeric * coalesce((e->>'share')::numeric, 100) / 100, 2)))
                                from jsonb_array_elements(p.recurring) e
                               where coalesce((e->>'auto')::boolean, true)), '[]'::jsonb);
  insert into invoice_settings (org_id) values (org) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = org for update;
  loop
    num := 'STL-' || s.next_settlement_number;
    exit when not exists (select 1 from settlements where org_id = org and number = num);
    s.next_settlement_number := s.next_settlement_number + 1;
  end loop;
  update invoice_settings set next_settlement_number = s.next_settlement_number + 1 where org_id = org;
  insert into settlements (org_id, driver_id, number, period_start, period_end, pay_type, pay_rate, pay_deadhead,
                           dispatch_fee_pct, pay_due, truck, lines)
  values (org, dr.id, num, p_start, p_end, p.pay_type, p.pay_rate, false,
          case when p.pay_type = 'percent' then p.dispatch_fee_pct else 0 end,
          case when p.pay_terms_days > 0 then p_end + p.pay_terms_days end,
          left(dr.truck, 40), lines)
  returning * into st;
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created settlement ' || num || ' for ' || dr.name);
  return st;
end $$;
revoke execute on function public.create_settlement(uuid, date, date) from public, anon;
grant execute on function public.create_settlement(uuid, date, date) to authenticated;

create or replace function public.driver_pay_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare e jsonb;
begin
  for e in select * from jsonb_array_elements(new.recurring) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'amount') <> 'number'
       or (e->>'amount')::numeric < 0 or (e->>'amount')::numeric > 1000000
       or coalesce(length(trim(e->>'description')), 0) not between 1 and 120
       or (e ? 'auto' and jsonb_typeof(e->'auto') <> 'boolean')
       or (e ? 'share' and (jsonb_typeof(e->'share') <> 'number' or (e->>'share')::numeric not between 0 and 100)) then
      raise exception 'Each deduction needs a name and an amount' using errcode = '23514';
    end if;
  end loop;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;


-- Check the share and full total on expense lines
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
    if e ? 'share' and e->'share' <> 'null'::jsonb and (jsonb_typeof(e->'share') <> 'number' or (e->>'share')::numeric not between 0 and 100) then
      raise exception 'The driver''s share must be between 0 and 100%%' using errcode = '23514';
    end if;
    if e ? 'total' and e->'total' <> 'null'::jsonb and (jsonb_typeof(e->'total') <> 'number' or (e->>'total')::numeric not between 0 and 1000000) then
      raise exception 'Expense totals must be between 0 and 1,000,000' using errcode = '23514';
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
