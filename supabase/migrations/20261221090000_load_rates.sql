-- The broker's rate for a load, kept apart from the load row so drivers never see it.
create table if not exists public.load_rates (
  load_id uuid primary key references public.loads(id) on delete cascade,
  org_id uuid not null references public.orgs(id) on delete cascade,
  rate numeric(12,2) not null check (rate >= 0 and rate <= 10000000),
  updated_by uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now()
);
create index if not exists load_rates_org_id_idx on public.load_rates (org_id);
create index if not exists load_rates_updated_by_idx on public.load_rates (updated_by);
alter table public.load_rates enable row level security;
create policy load_rates_read on public.load_rates for select to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher')
         and exists (select 1 from loads l where l.id = load_rates.load_id and can_view_dispatcher(l.dispatcher_id)));
create policy load_rates_insert on public.load_rates for insert to authenticated
  with check (org_id = (select public.auth_org())
         and exists (select 1 from loads l where l.id = load_rates.load_id and l.org_id = load_rates.org_id and can_edit_dispatcher(l.dispatcher_id)));
create policy load_rates_update on public.load_rates for update to authenticated
  using (org_id = (select public.auth_org())
         and exists (select 1 from loads l where l.id = load_rates.load_id and can_edit_dispatcher(l.dispatcher_id)))
  with check (org_id = (select public.auth_org())
         and exists (select 1 from loads l where l.id = load_rates.load_id and l.org_id = load_rates.org_id and can_edit_dispatcher(l.dispatcher_id)));
create policy load_rates_delete on public.load_rates for delete to authenticated
  using (org_id = (select public.auth_org())
         and exists (select 1 from loads l where l.id = load_rates.load_id and can_edit_dispatcher(l.dispatcher_id)));

-- Stamp who changed it
create or replace function public.load_rates_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists load_rates_stamp on public.load_rates;
create trigger load_rates_stamp before insert or update on public.load_rates
  for each row execute function public.load_rates_stamp();
revoke execute on function public.load_rates_stamp() from public, anon, authenticated;

-- New invoices start with the load's rate as the linehaul amount
create or replace function public.create_invoice(p_load uuid)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare l loads; s invoice_settings; inv invoices; num text; r numeric;
begin
  select * into l from loads where id = p_load and org_id = auth_org();
  if l.id is null then raise exception 'Load not found' using errcode = 'P0002'; end if;
  if auth_role() not in ('owner','dispatcher') or not coalesce(can_edit_dispatcher(l.dispatcher_id), false) then
    raise exception 'Only the load''s dispatcher or the owner can invoice it' using errcode = '42501';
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

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='load_rates') then
    alter publication supabase_realtime add table public.load_rates;
  end if;
end $$;
