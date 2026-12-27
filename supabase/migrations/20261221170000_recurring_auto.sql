-- Recurring deductions can be added automatically on every settlement (default) or left for
-- Accounting to add with one click ("auto": false).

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
  lines := lines || coalesce((select jsonb_agg(jsonb_build_object('kind', 'deduct', 'description', e->>'description', 'date', p_end, 'amount', (e->>'amount')::numeric))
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

-- "auto" must be true or false when present
create or replace function public.driver_pay_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare e jsonb;
begin
  for e in select * from jsonb_array_elements(new.recurring) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'amount') <> 'number'
       or (e->>'amount')::numeric < 0 or (e->>'amount')::numeric > 1000000
       or coalesce(length(trim(e->>'description')), 0) not between 1 and 120
       or (e ? 'auto' and jsonb_typeof(e->'auto') <> 'boolean') then
      raise exception 'Each deduction needs a name and an amount' using errcode = '23514';
    end if;
  end loop;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;
