-- Driver pay defaults set once at onboarding by the owner or Accounting:
-- dispatch fee %, dispatcher commission %, and how many days after the pay period the driver is paid.
-- Loads get loaded miles (for per-mile pay). Deadhead is dropped from pay.

alter table public.driver_pay
  add column if not exists dispatch_fee_pct numeric(5,2) not null default 0 check (dispatch_fee_pct between 0 and 100),
  add column if not exists dispatcher_commission_pct numeric(5,2) not null default 0 check (dispatcher_commission_pct between 0 and 100),
  add column if not exists pay_terms_days int not null default 0 check (pay_terms_days between 0 and 365);
update public.driver_pay set pay_deadhead = false where pay_deadhead;

alter table public.settlements
  add column if not exists dispatch_fee_pct numeric(5,2) not null default 0 check (dispatch_fee_pct between 0 and 100),
  add column if not exists pay_due date;

alter table public.loads
  add column if not exists loaded_miles int check (loaded_miles is null or loaded_miles between 0 and 20000);

-- Lock the new snapshot fields once a settlement is issued
create or replace function public.settlements_lock_extra()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status <> 'Draft' and (new.dispatch_fee_pct <> old.dispatch_fee_pct or new.pay_due is distinct from old.pay_due) then
    raise exception 'Reopen it as a draft to change amounts' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists settlements_lock_extra on public.settlements;
create trigger settlements_lock_extra before update on public.settlements
  for each row execute function public.settlements_lock_extra();
revoke execute on function public.settlements_lock_extra() from public, anon, authenticated;

-- Build a draft settlement from the driver's delivered loads that haven't been paid yet,
-- using the pay defaults set at onboarding.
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
                                from jsonb_array_elements(p.recurring) e), '[]'::jsonb);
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

-- Invoices (and so bills of sale) only for delivered loads: the driver has marked the load Empty
create or replace function public.create_invoice(p_load uuid)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare l loads; s invoice_settings; inv invoices; num text; r numeric;
begin
  select * into l from loads where id = p_load and org_id = auth_org();
  if l.id is null then raise exception 'Load not found' using errcode = 'P0002'; end if;
  if auth_role() not in ('owner','dispatcher','staff') or not coalesce(can_bill(l.dispatcher_id), false) then
    raise exception 'Only the load''s dispatcher, the owner or accounting can invoice it' using errcode = '42501';
  end if;
  if l.status <> 'Empty' then
    raise exception 'You can invoice this load once it''s delivered' using errcode = '23514';
  end if;
  if exists (select 1 from invoices where load_id = l.id and status <> 'Void') then
    raise exception 'This load already has an invoice' using errcode = '23505';
  end if;
  select rate into r from load_rates where load_id = l.id;
  insert into invoice_settings (org_id) values (l.org_id) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = l.org_id for update;
  loop
    num := s.prefix || s.next_number;
    exit when not exists (select 1 from invoices where org_id = l.org_id and number = num);
    s.next_number := s.next_number + 1;
  end loop;
  update invoice_settings set next_number = s.next_number + 1 where org_id = l.org_id;
  insert into invoices (org_id, load_id, number, bill_to_name, bill_to_email, due_date, lines, notes)
  values (l.org_id, l.id, num, l.broker, l.broker_email, current_date + s.terms_days,
          jsonb_build_array(jsonb_build_object('description', 'Linehaul', 'amount', coalesce(r, 0))), s.notes)
  returning * into inv;
  return inv;
end $$;
