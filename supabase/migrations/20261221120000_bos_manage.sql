-- Manage bills of sale after they're created: mark paid / pending / void,
-- and remove or move single invoices (when the factor holds or denies a load).

alter table public.bills_of_sale
  add column if not exists status text not null default 'Pending' check (status in ('Pending','Paid','Void')),
  add column if not exists paid_at timestamptz,
  add column if not exists notes text check (notes is null or length(notes) <= 500);

-- Why an invoice came off a bill of sale ("Held by factoring company on BOS-1001")
alter table public.invoices
  add column if not exists factor_note text check (factor_note is null or length(factor_note) <= 200);

-- Keep a bill of sale's count and total in step with its invoices
create or replace function public.bos_recount(p_bos uuid)
returns void language sql security definer set search_path = public as $$
  update bills_of_sale b
     set invoice_count = (select count(*) from invoices i where i.bill_of_sale_id = b.id),
         total = coalesce((select sum(total) from invoices i where i.bill_of_sale_id = b.id), 0)
   where b.id = p_bos
$$;

-- Caller may manage this bill of sale: same carrier, and can bill every load on it
create or replace function public.bos_check(p_bos uuid)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare b bills_of_sale;
begin
  select * into b from bills_of_sale where id = p_bos and org_id = auth_org();
  if b.id is null then raise exception 'Bill of sale not found' using errcode = 'P0002'; end if;
  if auth_role() not in ('owner','dispatcher','staff') or exists (
       select 1 from invoices i join loads l on l.id = i.load_id
        where i.bill_of_sale_id = b.id and not coalesce(can_bill(l.dispatcher_id), false)) then
    raise exception 'You can''t manage this bill of sale' using errcode = '42501';
  end if;
  return b;
end $$;

-- Mark a whole bill of sale Paid (its unpaid invoices become Paid), back to Pending, or Void
create or replace function public.bos_set_status(p_bos uuid, p_status text)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare b bills_of_sale;
begin
  b := bos_check(p_bos);
  if p_status not in ('Pending','Paid','Void') then raise exception 'Unknown status' using errcode = '23514'; end if;
  if b.status = 'Void' then raise exception 'This bill of sale is void' using errcode = '23514'; end if;
  if p_status = 'Paid' then
    update invoices set status = 'Paid' where bill_of_sale_id = b.id and status = 'Sent';
    update bills_of_sale set status = 'Paid', paid_at = now() where id = b.id returning * into b;
  elsif p_status = 'Pending' then
    update invoices set status = 'Sent' where bill_of_sale_id = b.id and status = 'Paid';
    update bills_of_sale set status = 'Pending', paid_at = null where id = b.id returning * into b;
  else
    if exists (select 1 from invoices where bill_of_sale_id = b.id and status = 'Paid') then
      raise exception 'Some invoices on it are paid. Mark it pending first, or remove the unpaid ones.' using errcode = '23514';
    end if;
    perform set_config('roadhand.bos', 'on', true);
    update invoices set bill_of_sale_id = null, factor_note = 'Was on ' || b.number || ' (voided)' where bill_of_sale_id = b.id;
    perform set_config('roadhand.bos', '', true);
    update bills_of_sale set status = 'Void', invoice_count = 0, total = 0 where id = b.id returning * into b;
  end if;
  insert into audit_log (org_id, actor, action) values (b.org_id, auth.uid(), 'Marked bill of sale ' || b.number || ' ' || p_status);
  return b;
end $$;

-- Take one invoice off its bill of sale (held or denied) so it can go on a later one
create or replace function public.bos_remove_invoice(p_invoice uuid, p_reason text)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare i invoices; b bills_of_sale; reason text := left(coalesce(nullif(trim(p_reason), ''), 'Removed'), 120);
begin
  select * into i from invoices where id = p_invoice and org_id = auth_org();
  if i.id is null or i.bill_of_sale_id is null then raise exception 'This invoice is not on a bill of sale' using errcode = '23514'; end if;
  b := bos_check(i.bill_of_sale_id);
  if b.status = 'Void' then raise exception 'This bill of sale is void' using errcode = '23514'; end if;
  if i.status = 'Paid' then raise exception 'This invoice is already paid. Mark it unpaid first.' using errcode = '23514'; end if;
  perform set_config('roadhand.bos', 'on', true);
  update invoices set bill_of_sale_id = null, factor_note = reason || ' (' || b.number || ')' where id = i.id returning * into i;
  perform set_config('roadhand.bos', '', true);
  perform bos_recount(b.id);
  insert into audit_log (org_id, actor, action)
  values (b.org_id, auth.uid(), 'Removed invoice ' || i.number || ' from ' || b.number || ': ' || reason);
  return i;
end $$;

-- Move one invoice to another pending bill of sale
create or replace function public.bos_move_invoice(p_invoice uuid, p_target uuid)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare i invoices; src bills_of_sale; dst bills_of_sale;
begin
  select * into i from invoices where id = p_invoice and org_id = auth_org();
  if i.id is null or i.bill_of_sale_id is null then raise exception 'This invoice is not on a bill of sale' using errcode = '23514'; end if;
  if i.bill_of_sale_id = p_target then return i; end if;
  src := bos_check(i.bill_of_sale_id);
  dst := bos_check(p_target);
  if dst.status <> 'Pending' or src.status = 'Void' then
    raise exception 'Move invoices only to a pending bill of sale' using errcode = '23514';
  end if;
  if i.status = 'Paid' then raise exception 'This invoice is already paid' using errcode = '23514'; end if;
  perform set_config('roadhand.bos', 'on', true);
  update invoices set bill_of_sale_id = dst.id, factor_note = 'Moved from ' || src.number where id = i.id returning * into i;
  perform set_config('roadhand.bos', '', true);
  perform bos_recount(src.id);
  perform bos_recount(dst.id);
  insert into audit_log (org_id, actor, action)
  values (src.org_id, auth.uid(), 'Moved invoice ' || i.number || ' from ' || src.number || ' to ' || dst.number);
  return i;
end $$;

-- Notes and factoring company name on a bill of sale
create or replace function public.bos_update(p_bos uuid, p_factor text, p_notes text)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare b bills_of_sale;
begin
  b := bos_check(p_bos);
  if coalesce(trim(p_factor), '') = '' then raise exception 'Enter the factoring company name' using errcode = '23514'; end if;
  update bills_of_sale set factor_name = left(trim(p_factor), 120), notes = nullif(left(trim(coalesce(p_notes, '')), 500), '')
   where id = b.id returning * into b;
  return b;
end $$;

-- New bills of sale clear old "removed from" notes on the invoices they take
create or replace function public.create_bill_of_sale(p_invoices uuid[], p_factor text)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare s invoice_settings; b bills_of_sale; n int; bad int; t numeric; num text; org uuid := auth_org();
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
  insert into bills_of_sale (org_id, number, factor_name, invoice_count, total)
  values (org, num, trim(p_factor), n, t) returning * into b;
  perform set_config('roadhand.bos', 'on', true);
  update invoices set bill_of_sale_id = b.id, factor_note = null where id = any(p_invoices);
  perform set_config('roadhand.bos', '', true);
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created bill of sale ' || num || ' (' || n || ' invoices) for ' || trim(p_factor));
  return b;
end $$;

revoke execute on function public.bos_recount(uuid) from public, anon, authenticated;
revoke execute on function public.bos_check(uuid) from public, anon, authenticated;
revoke execute on function public.bos_set_status(uuid, text) from public, anon;
revoke execute on function public.bos_remove_invoice(uuid, text) from public, anon;
revoke execute on function public.bos_move_invoice(uuid, uuid) from public, anon;
revoke execute on function public.bos_update(uuid, text, text) from public, anon;
grant execute on function public.bos_set_status(uuid, text) to authenticated;
grant execute on function public.bos_remove_invoice(uuid, text) to authenticated;
grant execute on function public.bos_move_invoice(uuid, uuid) to authenticated;
grant execute on function public.bos_update(uuid, text, text) to authenticated;
