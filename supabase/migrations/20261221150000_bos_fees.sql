-- Factoring fees on bills of sale: flat disbursement fee (ACH / wire), factoring fee %, escrow (reserve) %,
-- and the expected deposit. Carrier-wide defaults live in invoice settings. Also a reference # and per-load notes.

alter table public.invoice_settings
  add column if not exists factor_fee_pct numeric(5,2) not null default 0 check (factor_fee_pct between 0 and 100),
  add column if not exists escrow_pct numeric(5,2) not null default 0 check (escrow_pct between 0 and 100),
  -- [{"name":"Wire (same day)","fee":20}, ...]; the first one is the default
  add column if not exists disbursements jsonb not null
    default '[{"name":"ACH (next day)","fee":0},{"name":"Wire (same day)","fee":20}]'::jsonb
    check (jsonb_typeof(disbursements) = 'array' and jsonb_array_length(disbursements) <= 10);

alter table public.bills_of_sale
  add column if not exists reference text check (reference is null or length(reference) <= 60),
  add column if not exists disbursement text check (disbursement is null or length(disbursement) <= 60),
  add column if not exists flat_fee numeric(10,2) not null default 0 check (flat_fee between 0 and 100000),
  add column if not exists fee_pct numeric(5,2) not null default 0 check (fee_pct between 0 and 100),
  add column if not exists escrow_pct numeric(5,2) not null default 0 check (escrow_pct between 0 and 100),
  add column if not exists fee_amount numeric(12,2) not null default 0,
  add column if not exists escrow_amount numeric(12,2) not null default 0,
  add column if not exists net_amount numeric(12,2) not null default 0;

alter table public.invoices
  add column if not exists bos_note text check (bos_note is null or length(bos_note) <= 200);

-- Disbursement options: each needs a name and a fee
create or replace function public.invoice_settings_disb_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare e jsonb;
begin
  for e in select * from jsonb_array_elements(new.disbursements) loop
    if jsonb_typeof(e) <> 'object' or coalesce(length(trim(e->>'name')), 0) not between 1 and 60
       or jsonb_typeof(e->'fee') <> 'number' or (e->>'fee')::numeric not between 0 and 100000 then
      raise exception 'Each disbursement option needs a name and a fee' using errcode = '23514';
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists invoice_settings_disb_check on public.invoice_settings;
create trigger invoice_settings_disb_check before insert or update on public.invoice_settings
  for each row execute function public.invoice_settings_disb_check();
revoke execute on function public.invoice_settings_disb_check() from public, anon, authenticated;

-- Fee amounts and expected deposit always follow the total and the rates
create or replace function public.bos_amounts()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.fee_amount := round(new.total * new.fee_pct / 100, 2);
  new.escrow_amount := round(new.total * new.escrow_pct / 100, 2);
  new.net_amount := new.total - new.flat_fee - new.fee_amount - new.escrow_amount;
  if new.status = 'Void' then new.fee_amount := 0; new.escrow_amount := 0; new.net_amount := 0; end if;
  return new;
end $$;
drop trigger if exists bos_amounts on public.bills_of_sale;
create trigger bos_amounts before insert or update on public.bills_of_sale
  for each row execute function public.bos_amounts();
revoke execute on function public.bos_amounts() from public, anon, authenticated;
update public.bills_of_sale set total = total;  -- fill amounts on existing rows

-- Edit reference, disbursement and fees (not on a void bill of sale)
create or replace function public.bos_set_fees(p_bos uuid, p_reference text, p_disbursement text, p_flat numeric, p_fee_pct numeric, p_escrow_pct numeric)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare b bills_of_sale;
begin
  b := bos_check(p_bos);
  if b.status = 'Void' then raise exception 'This bill of sale is void' using errcode = '23514'; end if;
  if coalesce(p_flat, 0) not between 0 and 100000 or coalesce(p_fee_pct, 0) not between 0 and 100
     or coalesce(p_escrow_pct, 0) not between 0 and 100 then
    raise exception 'Fees must be 0 or more, and percentages 100 or less' using errcode = '23514';
  end if;
  update bills_of_sale
     set reference = nullif(left(trim(coalesce(p_reference, '')), 60), ''),
         disbursement = nullif(left(trim(coalesce(p_disbursement, '')), 60), ''),
         flat_fee = round(coalesce(p_flat, 0), 2), fee_pct = coalesce(p_fee_pct, 0), escrow_pct = coalesce(p_escrow_pct, 0)
   where id = b.id returning * into b;
  return b;
end $$;
revoke execute on function public.bos_set_fees(uuid, text, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.bos_set_fees(uuid, text, text, numeric, numeric, numeric) to authenticated;

-- Note on one load of a bill of sale
create or replace function public.bos_note(p_invoice uuid, p_note text)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare i invoices;
begin
  select * into i from invoices where id = p_invoice and org_id = auth_org();
  if i.id is null or i.bill_of_sale_id is null then raise exception 'This invoice is not on a bill of sale' using errcode = '23514'; end if;
  perform bos_check(i.bill_of_sale_id);
  update invoices set bos_note = nullif(left(trim(coalesce(p_note, '')), 200), '') where id = i.id returning * into i;
  return i;
end $$;
revoke execute on function public.bos_note(uuid, text) from public, anon;
grant execute on function public.bos_note(uuid, text) to authenticated;

-- New bills of sale start with the carrier's default fees and first disbursement option
create or replace function public.create_bill_of_sale(p_invoices uuid[], p_factor text)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare s invoice_settings; b bills_of_sale; n int; bad int; t numeric; num text; org uuid := auth_org();
        d_name text; d_fee numeric;
begin
  if auth_role() not in ('owner','dispatcher','staff') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if coalesce(trim(p_factor), '') = '' then raise exception 'Enter the factoring company name' using errcode = '23514'; end if;
  n := coalesce(array_length(p_invoices, 1), 0);
  if n = 0 or n > 200 then raise exception 'Pick between 1 and 200 invoices' using errcode = '23514'; end if;
  select count(*) into bad from unnest(p_invoices) x(id)
   where not exists (
     select 1 from invoices i join loads l on l.id = i.load_id
      where i.id = x.id and i.org_id = org and i.status = 'Sent' and i.bill_of_sale_id is null
        and coalesce(can_bill(l.dispatcher_id), false));
  if bad > 0 then
    raise exception 'Only sent, unpaid invoices that are not already on a bill of sale can be added' using errcode = '23514';
  end if;
  select coalesce(sum(total), 0) into t from invoices where id = any(p_invoices);
  insert into invoice_settings (org_id) values (org) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = org for update;
  loop
    num := 'BOS-' || s.next_bos_number;
    exit when not exists (select 1 from bills_of_sale where org_id = org and number = num);
    s.next_bos_number := s.next_bos_number + 1;
  end loop;
  update invoice_settings set next_bos_number = s.next_bos_number + 1, factor_name = coalesce(factor_name, trim(p_factor))
   where org_id = org;
  d_name := left(s.disbursements->0->>'name', 60);
  begin d_fee := least(greatest(coalesce((s.disbursements->0->>'fee')::numeric, 0), 0), 100000);
  exception when others then d_fee := 0; end;
  insert into bills_of_sale (org_id, number, factor_name, invoice_count, total, disbursement, flat_fee, fee_pct, escrow_pct)
  values (org, num, trim(p_factor), n, t, d_name, d_fee, s.factor_fee_pct, s.escrow_pct) returning * into b;
  perform set_config('roadhand.bos', 'on', true);
  update invoices set bill_of_sale_id = b.id, factor_note = null, bos_note = null where id = any(p_invoices);
  perform set_config('roadhand.bos', '', true);
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created bill of sale ' || num || ' (' || n || ' invoices) for ' || trim(p_factor));
  return b;
end $$;
