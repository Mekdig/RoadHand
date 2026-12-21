-- Bill of sale (schedule of accounts) for factoring: one page listing the invoices sold
-- to the factoring company, with the total. An invoice can be on only one bill of sale.

alter table public.invoice_settings
  add column if not exists factor_name text check (factor_name is null or length(factor_name) <= 120),
  add column if not exists factor_email text check (factor_email is null or length(factor_email) <= 120),
  add column if not exists next_bos_number int not null default 1001 check (next_bos_number between 1 and 999999999);

create table if not exists public.bills_of_sale (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  number text not null,
  factor_name text not null check (length(trim(factor_name)) between 1 and 120),
  invoice_count int not null,
  total numeric(12,2) not null,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (org_id, number)
);
create index if not exists bills_of_sale_org_id_idx on public.bills_of_sale (org_id);
create index if not exists bills_of_sale_created_by_idx on public.bills_of_sale (created_by);
alter table public.bills_of_sale enable row level security;
create policy bos_read on public.bills_of_sale for select to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'));
-- Created only by create_bill_of_sale(); never edited or deleted.

alter table public.invoices
  add column if not exists bill_of_sale_id uuid references public.bills_of_sale(id) on delete restrict;
create index if not exists invoices_bill_of_sale_idx on public.invoices (bill_of_sale_id);

-- Keep bill_of_sale_id out of reach of normal edits
create or replace function public.invoices_bos_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.bill_of_sale_id is distinct from old.bill_of_sale_id
     and coalesce(current_setting('roadhand.bos', true), '') <> 'on' then
    new.bill_of_sale_id := old.bill_of_sale_id;
  end if;
  return new;
end $$;
drop trigger if exists invoices_bos_guard on public.invoices;
create trigger invoices_bos_guard before update on public.invoices
  for each row execute function public.invoices_bos_guard();

create or replace function public.create_bill_of_sale(p_invoices uuid[], p_factor text)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare s invoice_settings; b bills_of_sale; n int; bad int; t numeric; num text; org uuid := auth_org();
begin
  if auth_role() not in ('owner','dispatcher') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if coalesce(trim(p_factor), '') = '' then raise exception 'Enter the factoring company name' using errcode = '23514'; end if;
  n := coalesce(array_length(p_invoices, 1), 0);
  if n = 0 or n > 200 then raise exception 'Pick between 1 and 200 invoices' using errcode = '23514'; end if;
  select count(*) into bad from unnest(p_invoices) x(id)
   where not exists (
     select 1 from invoices i join loads l on l.id = i.load_id
      where i.id = x.id and i.org_id = org and i.status = 'Sent' and i.bill_of_sale_id is null
        and coalesce(can_edit_dispatcher(l.dispatcher_id), false));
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
  update invoices set bill_of_sale_id = b.id where id = any(p_invoices);
  perform set_config('roadhand.bos', '', true);
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created bill of sale ' || num || ' (' || n || ' invoices) for ' || trim(p_factor));
  return b;
end $$;
revoke execute on function public.create_bill_of_sale(uuid[], text) from public, anon;
grant execute on function public.create_bill_of_sale(uuid[], text) to authenticated;
revoke execute on function public.invoices_bos_guard() from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='bills_of_sale') then
    alter publication supabase_realtime add table public.bills_of_sale;
  end if;
end $$;
