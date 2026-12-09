-- Migration: platform
-- Loads/status history, driver invites, on-behalf actions, activity log,
-- carrier settings, and live updates for the rest of the RoadHand screens.

-- ---------- Loads: numbering, validation, status history, activity ----------

create or replace function public.loads_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from drivers d where d.id = new.driver_id and d.org_id = new.org_id) then
    raise exception 'Driver is not in this carrier' using errcode = '23514';
  end if;
  if not exists (select 1 from profiles p where p.id = new.dispatcher_id and p.org_id = new.org_id
                  and p.role in ('owner','dispatcher')) then
    raise exception 'Dispatcher is not in this carrier' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' and coalesce(trim(new.load_no), '') = '' then
    new.load_no := 'L-' || (1000 + (select count(*) + 1 from loads where org_id = new.org_id));
  end if;
  return new;
end $$;
revoke execute on function public.loads_before_write() from public, anon, authenticated;
drop trigger if exists loads_before_write on public.loads;
create trigger loads_before_write before insert or update on public.loads
  for each row execute function public.loads_before_write();

-- Every status change (from any path) is recorded once, with who did it and
-- whether it was done on a driver's behalf (set by set_load_status()).
create or replace function public.loads_after_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare obo uuid := nullif(current_setting('roadhand.on_behalf_driver', true), '')::uuid;
begin
  if tg_op = 'INSERT' then
    insert into load_status_history (load_id, status, changed_by) values (new.id, new.status, auth.uid());
    insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Created load ' || new.load_no);
  elsif new.status is distinct from old.status then
    insert into load_status_history (load_id, status, changed_by, on_behalf_of_driver)
    values (new.id, new.status, auth.uid(), obo);
    insert into audit_log (org_id, actor, on_behalf_of_driver, action)
    values (new.org_id, auth.uid(), obo, 'Set ' || new.load_no || ' to ' || new.status);
  end if;
  return null;
end $$;
revoke execute on function public.loads_after_write() from public, anon, authenticated;
drop trigger if exists loads_after_write on public.loads;
create trigger loads_after_write after insert or update on public.loads
  for each row execute function public.loads_after_write();

-- Status changes by the driver, or by their dispatcher/owner (optionally on the driver's behalf)
create or replace function public.set_load_status(p_load uuid, p_status text, p_on_behalf boolean default false)
returns public.loads
language plpgsql security definer set search_path = public as $$
declare l public.loads; is_driver boolean;
begin
  if p_status not in ('Dispatched','At Pickup','Loaded','At Consignee','Empty') then
    raise exception 'Unknown status %', p_status using errcode = '22023';
  end if;
  select * into l from loads where id = p_load and org_id = auth_org() for update;
  if l.id is null then
    raise exception 'Load not found' using errcode = 'P0001';
  end if;
  is_driver := coalesce(l.driver_id = my_driver_id(), false);
  if not is_driver and not coalesce(can_edit_dispatcher(l.dispatcher_id), false) then
    raise exception 'You cannot change this load' using errcode = '42501';
  end if;
  perform set_config('roadhand.on_behalf_driver',
                     case when p_on_behalf and not is_driver then l.driver_id::text else '' end, true);
  update loads set status = p_status where id = l.id returning * into l;
  perform set_config('roadhand.on_behalf_driver', '', true);
  return l;
end $$;
revoke execute on function public.set_load_status(uuid, text, boolean) from public, anon;
grant  execute on function public.set_load_status(uuid, text, boolean) to authenticated;

-- Keep the old entry point working
create or replace function public.driver_set_status(p_load uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_load_status(p_load, p_status, false);
end $$;

-- Activity for other records
create or replace function public.audit_other()
returns trigger language plpgsql security definer set search_path = public as $$
declare ln text; dn text;
begin
  if tg_table_name = 'load_docs' then
    select load_no into ln from loads where id = new.load_id;
    insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Uploaded ' || new.doc_type || ' for ' || coalesce(ln, 'a load'));
  elsif tg_table_name = 'requests' then
    select load_no into ln from loads where id = new.load_id;
    select name into dn from drivers where id = new.by_driver;
    if tg_op = 'INSERT' then
      insert into audit_log (org_id, actor, on_behalf_of_driver, action)
      values (new.org_id, auth.uid(),
              case when new.by_driver is distinct from my_driver_id() then new.by_driver end,
              coalesce(dn, 'Driver') || ' requested ' || new.type || ' on ' || coalesce(ln, 'a load'));
    elsif new.status is distinct from old.status then
      insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Marked ' || new.type || ' request on ' || coalesce(ln, 'a load') || ' as ' || new.status);
    end if;
  elsif tg_table_name = 'drivers' and tg_op = 'INSERT' then
    insert into audit_log (org_id, actor, action) values (new.org_id, auth.uid(), 'Added driver ' || new.name);
  elsif tg_table_name = 'email_messages' and tg_op = 'INSERT' then
    select load_no into ln from loads where id = new.load_id;
    insert into audit_log (org_id, actor, action)
    values (new.org_id, auth.uid(), case when new.direction = 'out' then 'Emailed broker about ' else 'Logged broker reply on ' end || coalesce(ln, 'a load'));
  end if;
  return null;
end $$;
revoke execute on function public.audit_other() from public, anon, authenticated;

drop trigger if exists load_docs_audit on public.load_docs;
create trigger load_docs_audit after insert on public.load_docs for each row execute function public.audit_other();
drop trigger if exists requests_audit on public.requests;
create trigger requests_audit after insert or update on public.requests for each row execute function public.audit_other();
drop trigger if exists drivers_audit on public.drivers;
create trigger drivers_audit after insert on public.drivers for each row execute function public.audit_other();
drop trigger if exists email_messages_audit on public.email_messages;
create trigger email_messages_audit after insert on public.email_messages for each row execute function public.audit_other();

-- ---------- Requests: dispatchers can file one on a driver's behalf ----------
drop policy if exists req_insert on public.requests;
create policy req_insert on public.requests for insert to authenticated
  with check (org_id = (select auth_org())
              and exists (select 1 from public.loads l
                          where l.id = requests.load_id and l.driver_id = requests.by_driver
                            and (l.driver_id = (select my_driver_id()) or can_edit_dispatcher(l.dispatcher_id))));

-- ---------- Broker emails: mark as read ----------
drop policy if exists mail_update on public.email_messages;
create policy mail_update on public.email_messages for update to authenticated
  using      (org_id = (select auth_org()) and (select auth_role()) <> 'driver'
              and exists (select 1 from public.loads l where l.id = email_messages.load_id))
  with check (org_id = (select auth_org()) and (select auth_role()) <> 'driver');

-- ---------- Driver invites ----------
alter table public.invites add column if not exists driver_id uuid references public.drivers(id) on delete cascade;
create index if not exists invites_driver_id_idx on public.invites (driver_id);
alter table public.invites drop constraint if exists invites_role_check;
alter table public.invites add constraint invites_role_check check (role in ('dispatcher','driver'));
alter table public.invites drop constraint if exists invites_driver_link_check;
alter table public.invites add constraint invites_driver_link_check check ((role = 'driver') = (driver_id is not null));

drop policy if exists invites_read on public.invites;
create policy invites_read on public.invites for select to authenticated
  using (org_id = (select auth_org())
         and ((select auth_role()) = 'owner' or invited_by = (select auth.uid())));

drop policy if exists invites_insert on public.invites;
create policy invites_insert on public.invites for insert to authenticated
  with check (org_id = (select auth_org()) and invited_by = (select auth.uid())
              and status = 'Pending' and accepted_by is null and accepted_at is null
              and (((select auth_role()) = 'owner' and role = 'dispatcher')
                   or (role = 'driver' and exists (
                         select 1 from public.drivers d
                          where d.id = invites.driver_id and d.org_id = invites.org_id
                            and d.profile_id is null and can_edit_dispatcher(d.dispatcher_id)))));

drop policy if exists invites_update on public.invites;
create policy invites_update on public.invites for update to authenticated
  using      (org_id = (select auth_org()) and ((select auth_role()) = 'owner' or invited_by = (select auth.uid())))
  with check (org_id = (select auth_org()) and ((select auth_role()) = 'owner' or invited_by = (select auth.uid())));

create or replace function public.accept_invite(p_token uuid)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  i  public.invites;
  em text;
  p  public.profiles;
begin
  if auth.uid() is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  if exists (select 1 from profiles where id = auth.uid()) then
    raise exception 'This account already belongs to a carrier' using errcode = 'P0001';
  end if;
  select * into i from invites where token = p_token for update;
  if i.id is null or i.status <> 'Pending' then
    raise exception 'This invite is no longer valid' using errcode = 'P0001';
  end if;
  if i.expires_at < now() then
    raise exception 'This invite has expired. Ask your carrier for a new one.' using errcode = 'P0001';
  end if;
  select lower(u.email) into em from auth.users u where u.id = auth.uid();
  if em is distinct from i.email then
    raise exception 'This invite was sent to %. Sign in with that email to accept it.', i.email using errcode = '42501';
  end if;
  if i.role = 'driver' and not exists (select 1 from drivers where id = i.driver_id and org_id = i.org_id and profile_id is null) then
    raise exception 'This driver already has an account' using errcode = 'P0001';
  end if;

  insert into profiles (id, org_id, role, name, email)
  values (auth.uid(), i.org_id, i.role, i.name, em)
  returning * into p;

  if i.role = 'driver' then
    update drivers set profile_id = auth.uid(), email = em where id = i.driver_id;
  end if;

  update invites set status = 'Accepted', accepted_by = auth.uid(), accepted_at = now() where id = i.id;
  insert into audit_log (org_id, actor, action) values (i.org_id, auth.uid(), i.name || ' joined as ' || i.role);
  return p;
end $$;
revoke execute on function public.accept_invite(uuid) from public, anon;
grant  execute on function public.accept_invite(uuid) to authenticated;

-- ---------- Carrier settings ----------
create table if not exists public.org_settings (
  org_id        uuid primary key references public.orgs(id) on delete cascade,
  cc_owner      boolean not null default true,
  inbox_email   text check (inbox_email is null or position('@' in inbox_email) > 1),
  notify_events text[] not null default '{}'
                check (notify_events <@ array['request','document','delivered','status']::text[]),
  updated_at    timestamptz not null default now()
);
alter table public.org_settings enable row level security;
grant select, insert, update on public.org_settings to authenticated;

create policy settings_read on public.org_settings for select to authenticated
  using (org_id = (select auth_org()) and (select auth_role()) <> 'driver');
create policy settings_insert on public.org_settings for insert to authenticated
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner');
create policy settings_update on public.org_settings for update to authenticated
  using      (org_id = (select auth_org()) and (select auth_role()) = 'owner')
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner');

-- ---------- Live updates ----------
do $$
declare t text;
begin
  foreach t in array array['loads','requests','chat_messages','email_messages','load_docs','clock_entries','clock_edit_requests','access_grants'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
