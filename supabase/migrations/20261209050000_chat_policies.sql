-- Migration: chat policies
-- The original chat rules referenced each other (chats -> chat_members -> chats ...),
-- which Postgres rejects with "infinite recursion detected in policy".
-- These helpers look up membership without re-entering the policies.

create or replace function public.is_chat_member(p_chat uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from chat_members where chat_id = p_chat and profile_id = auth.uid())
$$;

create or replace function public.chat_org(p_chat uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select org_id from chats where id = p_chat
$$;

revoke execute on function public.is_chat_member(uuid) from public, anon;
revoke execute on function public.chat_org(uuid) from public, anon;
grant  execute on function public.is_chat_member(uuid) to authenticated;
grant  execute on function public.chat_org(uuid) to authenticated;

-- chats
drop policy if exists chats_read on public.chats;
create policy chats_read on public.chats for select to authenticated
  using (org_id = (select auth_org())
         and ((select auth_role()) = 'owner' or is_chat_member(id)));

-- chat_members
drop policy if exists members_read on public.chat_members;
create policy members_read on public.chat_members for select to authenticated
  using (chat_org(chat_id) = (select auth_org())
         and ((select auth_role()) = 'owner' or is_chat_member(chat_id)));

drop policy if exists members_insert on public.chat_members;
create policy members_insert on public.chat_members for insert to authenticated
  with check ((select auth_role()) = 'owner' and chat_org(chat_id) = (select auth_org())
              and exists (select 1 from public.profiles p
                          where p.id = chat_members.profile_id and p.org_id = (select auth_org())));

drop policy if exists members_update on public.chat_members;
create policy members_update on public.chat_members for update to authenticated
  using      ((select auth_role()) = 'owner' and chat_org(chat_id) = (select auth_org()))
  with check ((select auth_role()) = 'owner' and chat_org(chat_id) = (select auth_org()));

drop policy if exists members_delete on public.chat_members;
create policy members_delete on public.chat_members for delete to authenticated
  using ((select auth_role()) = 'owner' and chat_org(chat_id) = (select auth_org()));

-- chat_messages
drop policy if exists msgs_read on public.chat_messages;
create policy msgs_read on public.chat_messages for select to authenticated
  using (chat_org(chat_id) = (select auth_org())
         and ((select auth_role()) = 'owner' or is_chat_member(chat_id)));

drop policy if exists msgs_insert on public.chat_messages;
create policy msgs_insert on public.chat_messages for insert to authenticated
  with check (sender = (select auth.uid()) and is_chat_member(chat_id));
