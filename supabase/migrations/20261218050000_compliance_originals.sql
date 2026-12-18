-- Safety expiry tracking and "originals received" on loads

-- 1. Driver expirations
alter table public.drivers
  add column if not exists cdl_expires date,
  add column if not exists medical_expires date;

-- 2. Truck / trailer / company expirations (plates, registration, insurance, ...)
create table if not exists public.compliance_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  kind text not null check (kind in ('Plates (IRP)','Registration','Insurance','Annual inspection','IFTA','Permit','Other')),
  unit text not null check (length(trim(unit)) between 1 and 60),
  expires_on date not null,
  notes text check (notes is null or length(notes) <= 500),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists compliance_items_org_id_idx on public.compliance_items (org_id);
create index if not exists compliance_items_created_by_idx on public.compliance_items (created_by);
alter table public.compliance_items enable row level security;

drop policy if exists compliance_read on public.compliance_items;
create policy compliance_read on public.compliance_items for select to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'));
drop policy if exists compliance_insert on public.compliance_items;
create policy compliance_insert on public.compliance_items for insert to authenticated
  with check (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'));
drop policy if exists compliance_update on public.compliance_items;
create policy compliance_update on public.compliance_items for update to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'))
  with check (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'));
drop policy if exists compliance_delete on public.compliance_items;
create policy compliance_delete on public.compliance_items for delete to authenticated
  using (org_id = (select public.auth_org()) and (select public.auth_role()) in ('owner','dispatcher'));

-- 3. Originals received (paper BOL/POD in hand)
alter table public.loads
  add column if not exists originals_received_at timestamptz,
  add column if not exists originals_received_by uuid references public.profiles(id) on delete set null;
create index if not exists loads_originals_received_by_idx on public.loads (originals_received_by);

-- Who marked it is always the signed-in user, never what the browser says
create or replace function public.loads_originals_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.originals_received_at is distinct from old.originals_received_at then
    new.originals_received_by := case when new.originals_received_at is null then null else auth.uid() end;
  else
    new.originals_received_by := old.originals_received_by;
  end if;
  return new;
end $$;
drop trigger if exists loads_originals_stamp on public.loads;
create trigger loads_originals_stamp before update on public.loads
  for each row execute function public.loads_originals_stamp();

create or replace function public.loads_after_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare obo uuid := nullif(current_setting('roadhand.on_behalf_driver', true), '')::uuid;
begin
  if tg_op = 'INSERT' then
    insert into load_status_history (load_id, status, changed_by) values (new.id, new.status, auth.uid());
    insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Created load ' || new.load_no);
  else
    if new.status is distinct from old.status then
      insert into load_status_history (load_id, status, changed_by, on_behalf_of_driver)
      values (new.id, new.status, auth.uid(), obo);
      insert into audit_log (org_id, actor, on_behalf_of_driver, action)
      values (new.org_id, auth.uid(), obo, 'Set ' || new.load_no || ' to ' || new.status);
    end if;
    if new.originals_received_at is distinct from old.originals_received_at then
      insert into audit_log (org_id, actor, action)
      values (new.org_id, auth.uid(), case when new.originals_received_at is null
        then 'Marked originals NOT received for ' || new.load_no
        else 'Marked originals received for ' || new.load_no end);
    end if;
  end if;
  return null;
end $$;

-- Live updates
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'compliance_items') then
    alter publication supabase_realtime add table public.compliance_items;
  end if;
end $$;

-- Trigger-only function: nobody calls it directly
revoke execute on function public.loads_originals_stamp() from public, anon, authenticated;
