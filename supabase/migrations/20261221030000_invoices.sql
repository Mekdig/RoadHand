-- Invoices: each carrier sets its own header, terms and numbering; numbers come from
-- the database (never repeat); sent and paid invoices are locked.

-- 1. Per-carrier invoice settings (RoadHand defaults until the owner changes them)
create table if not exists public.invoice_settings (
  org_id uuid primary key references public.orgs(id) on delete cascade,
  company_name text check (company_name is null or length(company_name) <= 120),
  address text check (address is null or length(address) <= 300),
  phone text check (phone is null or length(phone) <= 40),
  email text check (email is null or length(email) <= 120),
  mc_dot text check (mc_dot is null or length(mc_dot) <= 60),
  logo text check (logo is null or (logo like 'data:image/%' and length(logo) <= 400000)),
  terms_days int not null default 30 check (terms_days between 0 and 180),
  prefix text not null default 'INV-' check (length(prefix) <= 12 and prefix !~ '[\s/\\]'),
  next_number int not null default 1001 check (next_number between 1 and 999999999),
  remit_to text check (remit_to is null or length(remit_to) <= 500),
  notes text check (notes is null or length(notes) <= 1000),
  updated_at timestamptz not null default now()
);
alter table public.invoice_settings enable row level security;
create policy invoice_settings_read on public.invoice_settings for select to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'));
create policy invoice_settings_insert on public.invoice_settings for insert to authenticated
  with check (org_id = (select public.auth_org()) and (select public.auth_role()) = 'owner');
create policy invoice_settings_update on public.invoice_settings for update to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) = 'owner')
  with check (org_id = (select public.auth_org()) and (select public.auth_role()) = 'owner');

-- 2. Invoices
create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  load_id uuid not null references public.loads(id) on delete restrict,
  number text not null,
  status text not null default 'Draft' check (status in ('Draft','Sent','Paid','Void')),
  bill_to_name text check (bill_to_name is null or length(bill_to_name) <= 120),
  bill_to_email text check (bill_to_email is null or length(bill_to_email) <= 120),
  bill_to_address text check (bill_to_address is null or length(bill_to_address) <= 300),
  issue_date date not null default current_date,
  due_date date not null,
  lines jsonb not null default '[]'::jsonb,
  total numeric(12,2) not null default 0,
  notes text check (notes is null or length(notes) <= 1000),
  sent_at timestamptz, paid_at timestamptz, voided_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (org_id, number)
);
create unique index if not exists invoices_one_active_per_load on public.invoices (load_id) where status <> 'Void';
create index if not exists invoices_org_id_idx on public.invoices (org_id);
create index if not exists invoices_created_by_idx on public.invoices (created_by);
alter table public.invoices enable row level security;

create policy invoices_read on public.invoices for select to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher')
         and exists (select 1 from loads l where l.id = invoices.load_id and can_view_dispatcher(l.dispatcher_id)));
create policy invoices_update on public.invoices for update to authenticated
  using (org_id = (select public.auth_org())
         and exists (select 1 from loads l where l.id = invoices.load_id and can_edit_dispatcher(l.dispatcher_id)))
  with check (org_id = (select public.auth_org())
         and exists (select 1 from loads l where l.id = invoices.load_id and can_edit_dispatcher(l.dispatcher_id)));
-- No insert/delete policies: invoices are created by create_invoice() and voided, never deleted.

-- Totals, validation, locking and status stamps
create or replace function public.invoices_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare item jsonb; t numeric := 0; a numeric;
begin
  if jsonb_typeof(new.lines) <> 'array' or jsonb_array_length(new.lines) > 30 then
    raise exception 'Invoice lines are not valid (30 lines max)' using errcode = '23514';
  end if;
  for item in select * from jsonb_array_elements(new.lines) loop
    if jsonb_typeof(item->'description') <> 'string' or length(item->>'description') > 200
       or jsonb_typeof(item->'amount') <> 'number' then
      raise exception 'Each invoice line needs a description and an amount' using errcode = '23514';
    end if;
    a := (item->>'amount')::numeric;
    if a < -1000000 or a > 10000000 then raise exception 'Line amount is out of range' using errcode = '23514'; end if;
    t := t + round(a, 2);
  end loop;
  new.total := t;
  if new.due_date < new.issue_date then raise exception 'Due date is before the invoice date' using errcode = '23514'; end if;

  if tg_op = 'UPDATE' then
    if new.number is distinct from old.number or new.load_id is distinct from old.load_id
       or new.org_id is distinct from old.org_id or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Invoice number, load and carrier cannot change' using errcode = '23514';
    end if;
    if old.status = 'Void' then raise exception 'This invoice is void' using errcode = '23514'; end if;
    if old.status in ('Sent','Paid') and (new.lines is distinct from old.lines
       or new.bill_to_name is distinct from old.bill_to_name or new.bill_to_email is distinct from old.bill_to_email
       or new.bill_to_address is distinct from old.bill_to_address or new.issue_date is distinct from old.issue_date
       or new.due_date is distinct from old.due_date or new.notes is distinct from old.notes) then
      raise exception 'Sent invoices are locked. Void it and create a new one to make changes.' using errcode = '23514';
    end if;
    if new.status is distinct from old.status then
      if new.status = 'Draft' then raise exception 'An invoice cannot go back to draft' using errcode = '23514'; end if;
      if new.status in ('Sent','Paid') and new.total <= 0 then
        raise exception 'Add the amounts before sending' using errcode = '23514';
      end if;
      if new.status = 'Sent' then new.sent_at := coalesce(old.sent_at, now()); new.paid_at := null; end if;
      if new.status = 'Paid' then new.paid_at := now(); new.sent_at := coalesce(old.sent_at, now()); end if;
      if new.status = 'Void' then new.voided_at := now(); end if;
    else
      new.sent_at := old.sent_at; new.paid_at := old.paid_at; new.voided_at := old.voided_at;
    end if;
  end if;
  return new;
end $$;
create trigger invoices_before_write before insert or update on public.invoices
  for each row execute function public.invoices_before_write();

create or replace function public.invoices_after_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Created invoice ' || new.number);
  elsif new.status is distinct from old.status then
    insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Invoice ' || new.number || ' marked ' || new.status);
  end if;
  return null;
end $$;
create trigger invoices_after_write after insert or update on public.invoices
  for each row execute function public.invoices_after_write();

-- 3. Create an invoice for a load, with the next number in this carrier's series
create or replace function public.create_invoice(p_load uuid)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare l loads; s invoice_settings; inv invoices; num text;
begin
  select * into l from loads where id = p_load and org_id = auth_org();
  if l.id is null then raise exception 'Load not found' using errcode = 'P0002'; end if;
  if auth_role() not in ('owner','dispatcher') or not coalesce(can_edit_dispatcher(l.dispatcher_id), false) then
    raise exception 'Only the load''s dispatcher or the owner can invoice it' using errcode = '42501';
  end if;
  if exists (select 1 from invoices where load_id = l.id and status <> 'Void') then
    raise exception 'This load already has an invoice' using errcode = '23505';
  end if;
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
          jsonb_build_array(jsonb_build_object('description', 'Linehaul', 'amount', 0)), s.notes)
  returning * into inv;
  return inv;
end $$;
revoke execute on function public.create_invoice(uuid) from public, anon;
grant execute on function public.create_invoice(uuid) to authenticated;
revoke execute on function public.invoices_before_write() from public, anon, authenticated;
revoke execute on function public.invoices_after_write() from public, anon, authenticated;

-- 4. Invoice PDFs live with the load's documents, hidden from drivers
alter table public.load_docs drop constraint if exists load_docs_doc_type_check;
alter table public.load_docs add constraint load_docs_doc_type_check check (doc_type in ('RC','BOL','POD','Invoice','Other'));
drop policy if exists docs_read on public.load_docs;
create policy docs_read on public.load_docs for select to authenticated
  using (org_id = auth_org() and exists (select 1 from loads l where l.id = load_docs.load_id)
         and (doc_type <> 'Invoice' or auth_role() in ('owner','dispatcher')));
drop policy if exists documents_read on storage.objects;
create policy documents_read on storage.objects for select to authenticated
  using (bucket_id = 'documents'
         and exists (select 1 from public.loads l
                     where l.id = ((storage.foldername(objects.name))[2])::uuid
                       and l.org_id = ((storage.foldername(objects.name))[1])::uuid)
         and (coalesce((storage.foldername(objects.name))[3], '') <> 'invoices'
              or public.auth_role() in ('owner','dispatcher')));

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='invoices') then
    alter publication supabase_realtime add table public.invoices;
  end if;
end $$;
