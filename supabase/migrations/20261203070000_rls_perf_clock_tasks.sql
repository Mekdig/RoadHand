-- Migration: rls_perf_and_fk_indexes
-- 1) Index the 18 unindexed foreign keys
-- 2) Evaluate auth.uid() and helper functions once per query, not once per row
-- 3) Split FOR ALL "write" policies into insert/update/delete so reads check only one policy
-- 4) Close two cross-org holes found while reviewing (access_grants update, chat_members write)

begin;

-- ---------- 1. Foreign-key indexes ----------
create index if not exists access_grants_org_id_idx            on public.access_grants (org_id);
create index if not exists audit_log_actor_idx                 on public.audit_log (actor);
create index if not exists audit_log_on_behalf_of_driver_idx   on public.audit_log (on_behalf_of_driver);
create index if not exists audit_log_org_id_idx                on public.audit_log (org_id);
create index if not exists chat_messages_sender_idx            on public.chat_messages (sender);
create index if not exists chats_created_by_idx                on public.chats (created_by);
create index if not exists chats_org_id_idx                    on public.chats (org_id);
create index if not exists clock_entries_org_id_idx            on public.clock_entries (org_id);
create index if not exists drivers_org_id_idx                  on public.drivers (org_id);
create index if not exists email_messages_org_id_idx           on public.email_messages (org_id);
create index if not exists email_messages_sent_by_idx          on public.email_messages (sent_by);
create index if not exists load_docs_org_id_idx                on public.load_docs (org_id);
create index if not exists load_docs_uploaded_by_idx           on public.load_docs (uploaded_by);
create index if not exists load_status_history_changed_by_idx  on public.load_status_history (changed_by);
create index if not exists load_status_history_obo_driver_idx  on public.load_status_history (on_behalf_of_driver);
create index if not exists profiles_org_id_idx                 on public.profiles (org_id);
create index if not exists requests_by_driver_idx              on public.requests (by_driver);
create index if not exists requests_org_id_idx                 on public.requests (org_id);

-- ---------- 2. Per-row auth.uid() re-evaluation ----------

-- profiles
drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()) and role = (select auth_role()) and org_id = (select auth_org()));

-- drivers (read)
drop policy if exists drivers_read on public.drivers;
create policy drivers_read on public.drivers for select to authenticated
  using (org_id = (select auth_org())
         and (can_view_dispatcher(dispatcher_id) or profile_id = (select auth.uid())));

-- chats (read)
drop policy if exists chats_read on public.chats;
create policy chats_read on public.chats for select to authenticated
  using (org_id = (select auth_org())
         and ((select auth_role()) = 'owner'
              or exists (select 1 from public.chat_members m
                         where m.chat_id = chats.id and m.profile_id = (select auth.uid()))));

-- chat_messages (insert)
drop policy if exists msgs_insert on public.chat_messages;
create policy msgs_insert on public.chat_messages for insert to authenticated
  with check (sender = (select auth.uid())
              and exists (select 1 from public.chat_members m
                          where m.chat_id = chat_messages.chat_id and m.profile_id = (select auth.uid())));

-- clock_entries
-- Dispatchers only. No direct insert/update by anyone: clock in/out go through
-- clock_in()/clock_out(), which stamp the server time. Time corrections go through
-- clock_edit_requests and are applied only when an owner approves.
drop policy if exists clock_out   on public.clock_entries;
drop policy if exists clock_write on public.clock_entries;
drop policy if exists clock_read  on public.clock_entries;
create policy clock_read on public.clock_entries for select to authenticated
  using (org_id = (select auth_org())
         and (profile_id = (select auth.uid()) or (select auth_role()) = 'owner'));

-- At most one open shift per person
create unique index if not exists clock_entries_one_open_idx
  on public.clock_entries (profile_id) where out_at is null;

create or replace function public.clock_in(p_lat double precision default null,
                                           p_lng double precision default null,
                                           p_label text default null)
returns public.clock_entries
language plpgsql security definer set search_path = public as $$
declare r public.clock_entries;
begin
  if auth_role() is distinct from 'dispatcher' then
    raise exception 'Only dispatchers can clock in' using errcode = '42501';
  end if;
  insert into clock_entries (org_id, profile_id, in_at, in_lat, in_lng, in_label)
  values (auth_org(), auth.uid(), now(), p_lat, p_lng, p_label)
  returning * into r;
  return r;
exception when unique_violation then
  raise exception 'Already clocked in' using errcode = 'P0001';
end $$;

create or replace function public.clock_out(p_lat double precision default null,
                                            p_lng double precision default null,
                                            p_label text default null)
returns public.clock_entries
language plpgsql security definer set search_path = public as $$
declare r public.clock_entries;
begin
  if auth_role() is distinct from 'dispatcher' then
    raise exception 'Only dispatchers can clock out' using errcode = '42501';
  end if;
  update clock_entries
     set out_at = now(), out_lat = p_lat, out_lng = p_lng, out_label = p_label
   where profile_id = auth.uid() and out_at is null
  returning * into r;
  if r.id is null then
    raise exception 'Not clocked in' using errcode = 'P0001';
  end if;
  return r;
end $$;

-- Time edit requests (dispatcher asks, owner decides)
create table if not exists public.clock_edit_requests (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs(id) on delete cascade,
  entry_id      uuid not null references public.clock_entries(id) on delete cascade,
  requested_by  uuid not null references public.profiles(id),
  new_in_at     timestamptz,
  new_out_at    timestamptz,
  reason        text not null check (length(trim(reason)) > 0),
  status        text not null default 'Pending' check (status in ('Pending','Approved','Denied')),
  decided_by    uuid references public.profiles(id),
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz not null default now(),
  check (new_in_at is not null or new_out_at is not null),
  check (new_in_at is null or new_out_at is null or new_out_at > new_in_at)
);
create index if not exists clock_edit_requests_org_id_idx       on public.clock_edit_requests (org_id);
create index if not exists clock_edit_requests_entry_id_idx     on public.clock_edit_requests (entry_id);
create index if not exists clock_edit_requests_requested_by_idx on public.clock_edit_requests (requested_by);
create index if not exists clock_edit_requests_decided_by_idx   on public.clock_edit_requests (decided_by);
create unique index if not exists clock_edit_requests_one_pending_idx
  on public.clock_edit_requests (entry_id) where status = 'Pending';

alter table public.clock_edit_requests enable row level security;
grant select, insert on public.clock_edit_requests to authenticated;

create policy clock_edit_read on public.clock_edit_requests for select to authenticated
  using (org_id = (select auth_org())
         and (requested_by = (select auth.uid()) or (select auth_role()) = 'owner'));

create policy clock_edit_request on public.clock_edit_requests for insert to authenticated
  with check (org_id = (select auth_org())
              and requested_by = (select auth.uid())
              and (select auth_role()) = 'dispatcher'
              and status = 'Pending' and decided_by is null and decided_at is null
              and exists (select 1 from public.clock_entries e
                          where e.id = clock_edit_requests.entry_id
                            and e.profile_id = (select auth.uid())));
-- No update/delete policies: decisions go through decide_clock_edit().

create or replace function public.decide_clock_edit(p_request uuid, p_approve boolean,
                                                    p_note text default null)
returns public.clock_edit_requests
language plpgsql security definer set search_path = public as $$
declare q public.clock_edit_requests;
begin
  if auth_role() is distinct from 'owner' then
    raise exception 'Only owners can decide time edits' using errcode = '42501';
  end if;
  select * into q from clock_edit_requests
   where id = p_request and org_id = auth_org() and status = 'Pending'
   for update;
  if q.id is null then
    raise exception 'Request not found or already decided' using errcode = 'P0001';
  end if;
  if p_approve then
    update clock_entries
       set in_at  = coalesce(q.new_in_at,  in_at),
           out_at = coalesce(q.new_out_at, out_at)
     where id = q.entry_id and org_id = q.org_id;
    if exists (select 1 from clock_entries
                where id = q.entry_id and out_at is not null and out_at <= in_at) then
      raise exception 'Approved times would put clock-out before clock-in' using errcode = 'P0001';
    end if;
  end if;
  update clock_edit_requests
     set status = case when p_approve then 'Approved' else 'Denied' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = p_note
   where id = q.id
  returning * into q;
  return q;
end $$;

revoke execute on function public.clock_in(double precision, double precision, text)  from public, anon;
revoke execute on function public.clock_out(double precision, double precision, text) from public, anon;
revoke execute on function public.decide_clock_edit(uuid, boolean, text)              from public, anon;
grant  execute on function public.clock_in(double precision, double precision, text)  to authenticated;
grant  execute on function public.clock_out(double precision, double precision, text) to authenticated;
grant  execute on function public.decide_clock_edit(uuid, boolean, text)              to authenticated;

-- access_grants
-- FIX: previously any org's owner could update any org's grants (no org_id check).
drop policy if exists grants_decide on public.access_grants;
create policy grants_decide on public.access_grants for update to authenticated
  using (org_id = (select auth_org())
         and (target = (select auth.uid()) or (select auth_role()) = 'owner'))
  with check (org_id = (select auth_org()));

drop policy if exists grants_read on public.access_grants;
create policy grants_read on public.access_grants for select to authenticated
  using (org_id = (select auth_org())
         and (requester = (select auth.uid()) or target = (select auth.uid())
              or (select auth_role()) = 'owner'));

drop policy if exists grants_request on public.access_grants;
create policy grants_request on public.access_grants for insert to authenticated
  with check (requester = (select auth.uid()) and status = 'Pending' and org_id = (select auth_org()));

-- audit_log
drop policy if exists audit_insert on public.audit_log;
create policy audit_insert on public.audit_log for insert to authenticated
  with check (org_id = (select auth_org()) and actor = (select auth.uid()));

-- ---------- 3. Split FOR ALL write policies ----------

-- drivers
drop policy if exists drivers_write on public.drivers;
create policy drivers_insert on public.drivers for insert to authenticated
  with check (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id));
create policy drivers_update on public.drivers for update to authenticated
  using      (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id))
  with check (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id));
create policy drivers_delete on public.drivers for delete to authenticated
  using (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id));

-- loads
drop policy if exists loads_write on public.loads;
create policy loads_insert on public.loads for insert to authenticated
  with check (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id));
create policy loads_update on public.loads for update to authenticated
  using      (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id))
  with check (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id));
create policy loads_delete on public.loads for delete to authenticated
  using (org_id = (select auth_org()) and can_edit_dispatcher(dispatcher_id));

-- chats
drop policy if exists chats_owner_write on public.chats;
create policy chats_insert on public.chats for insert to authenticated
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner');
create policy chats_update on public.chats for update to authenticated
  using      (org_id = (select auth_org()) and (select auth_role()) = 'owner')
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner');
create policy chats_delete on public.chats for delete to authenticated
  using (org_id = (select auth_org()) and (select auth_role()) = 'owner');

-- chat_members
-- FIX: previously any org's owner could add/remove members in any org's chats.
drop policy if exists members_owner_write on public.chat_members;
create policy members_insert on public.chat_members for insert to authenticated
  with check ((select auth_role()) = 'owner'
              and exists (select 1 from public.chats c
                          where c.id = chat_members.chat_id and c.org_id = (select auth_org())));
create policy members_update on public.chat_members for update to authenticated
  using      ((select auth_role()) = 'owner'
              and exists (select 1 from public.chats c
                          where c.id = chat_members.chat_id and c.org_id = (select auth_org())))
  with check ((select auth_role()) = 'owner'
              and exists (select 1 from public.chats c
                          where c.id = chat_members.chat_id and c.org_id = (select auth_org())));
create policy members_delete on public.chat_members for delete to authenticated
  using ((select auth_role()) = 'owner'
         and exists (select 1 from public.chats c
                     where c.id = chat_members.chat_id and c.org_id = (select auth_org())));

-- ---------- 5. Task assignment (owners assign, dispatchers work them) ----------

create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs(id) on delete cascade,
  title        text not null check (length(trim(title)) > 0),
  description  text,
  assigned_to  uuid not null references public.profiles(id),
  created_by   uuid not null references public.profiles(id) default auth.uid(),
  load_id      uuid references public.loads(id) on delete set null,
  priority     text not null default 'Normal' check (priority in ('Low','Normal','High','Urgent')),
  status       text not null default 'Open'   check (status in ('Open','In Progress','Done','Cancelled')),
  due_at       timestamptz,
  completed_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists tasks_org_status_idx  on public.tasks (org_id, status);
create index if not exists tasks_assigned_to_idx on public.tasks (assigned_to, status);
create index if not exists tasks_created_by_idx  on public.tasks (created_by);
create index if not exists tasks_load_id_idx     on public.tasks (load_id);

-- Assignee must be a dispatcher in the same org; keep completed_at/updated_at in sync
create or replace function public.tasks_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles p
                  where p.id = new.assigned_to and p.org_id = new.org_id and p.role = 'dispatcher') then
    raise exception 'Tasks can only be assigned to a dispatcher in this org' using errcode = '23514';
  end if;
  if new.load_id is not null and not exists (select 1 from loads l
                  where l.id = new.load_id and l.org_id = new.org_id) then
    raise exception 'Linked load is not in this org' using errcode = '23514';
  end if;
  if new.status = 'Done' and (tg_op = 'INSERT' or old.status is distinct from 'Done') then
    new.completed_at := now();
  elsif new.status <> 'Done' then
    new.completed_at := null;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.tasks_before_write() from public, anon, authenticated;

drop trigger if exists tasks_before_write on public.tasks;
create trigger tasks_before_write before insert or update on public.tasks
  for each row execute function public.tasks_before_write();

alter table public.tasks enable row level security;
grant select, insert, update, delete on public.tasks to authenticated;

-- Owners see every task in the org; dispatchers see tasks assigned to them
create policy tasks_read on public.tasks for select to authenticated
  using (org_id = (select auth_org())
         and ((select auth_role()) = 'owner' or assigned_to = (select auth.uid())));

-- Only owners create, edit, reassign or delete tasks
create policy tasks_insert on public.tasks for insert to authenticated
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner'
              and created_by = (select auth.uid()));
create policy tasks_update on public.tasks for update to authenticated
  using      (org_id = (select auth_org()) and (select auth_role()) = 'owner')
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner');
create policy tasks_delete on public.tasks for delete to authenticated
  using (org_id = (select auth_org()) and (select auth_role()) = 'owner');

-- Dispatchers can only move their own task's status (not cancel it, not edit anything else)
create or replace function public.set_task_status(p_task uuid, p_status text)
returns public.tasks
language plpgsql security definer set search_path = public as $$
declare t public.tasks;
begin
  if auth_role() = 'owner' then
    null;  -- owners may set any status
  elsif auth_role() = 'dispatcher' then
    if p_status not in ('Open','In Progress','Done') then
      raise exception 'Dispatchers cannot set status %', p_status using errcode = '42501';
    end if;
  else
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  update tasks set status = p_status
   where id = p_task and org_id = auth_org()
     and (auth_role() = 'owner' or (assigned_to = auth.uid() and status <> 'Cancelled'))
  returning * into t;
  if t.id is null then
    raise exception 'Task not found' using errcode = 'P0001';
  end if;
  return t;
end $$;
revoke execute on function public.set_task_status(uuid, text) from public, anon;
grant  execute on function public.set_task_status(uuid, text) to authenticated;

-- Live updates in the app (Realtime still applies the RLS policies above)
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks') then
    alter publication supabase_realtime add table public.tasks;
  end if;
end $$;

commit;
