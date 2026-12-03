-- Migration: invites
-- Owners invite dispatchers by email. The invitee opens a secret link, signs up
-- with the same email, and accept_invite() creates their profile in the carrier.
-- Joining needs BOTH the link token and a matching account email.

create table if not exists public.invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs(id) on delete cascade,
  email       text not null check (email = lower(trim(email)) and position('@' in email) > 1),
  name        text not null check (length(trim(name)) > 0),
  role        text not null default 'dispatcher' check (role in ('dispatcher')),
  token       uuid not null unique default gen_random_uuid(),
  status      text not null default 'Pending' check (status in ('Pending','Accepted','Revoked')),
  invited_by  uuid not null references public.profiles(id) default auth.uid(),
  accepted_by uuid references public.profiles(id),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz
);
create index if not exists invites_org_id_idx      on public.invites (org_id);
create index if not exists invites_invited_by_idx  on public.invites (invited_by);
create index if not exists invites_accepted_by_idx on public.invites (accepted_by);
-- One live invite per email per carrier
create unique index if not exists invites_one_pending_idx
  on public.invites (org_id, email) where status = 'Pending';

alter table public.invites enable row level security;
grant select, insert, update on public.invites to authenticated;

create policy invites_read on public.invites for select to authenticated
  using (org_id = (select auth_org()) and (select auth_role()) = 'owner');

create policy invites_insert on public.invites for insert to authenticated
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner'
              and invited_by = (select auth.uid())
              and status = 'Pending' and accepted_by is null and accepted_at is null);

-- Owners may only revoke (status change is enforced by the trigger below)
create policy invites_update on public.invites for update to authenticated
  using      (org_id = (select auth_org()) and (select auth_role()) = 'owner')
  with check (org_id = (select auth_org()) and (select auth_role()) = 'owner');

create or replace function public.invites_guard_update()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Only API users are restricted; accept_invite() runs as the function owner
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if old.status <> 'Pending' or new.status <> 'Revoked'
     or (new.org_id, new.email, new.name, new.role, new.token, new.invited_by, new.expires_at)
        is distinct from (old.org_id, old.email, old.name, old.role, old.token, old.invited_by, old.expires_at)
     or new.accepted_by is not null or new.accepted_at is not null then
    raise exception 'Invites can only be revoked while pending' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.invites_guard_update() from public, anon, authenticated;

drop trigger if exists invites_guard_update on public.invites;
create trigger invites_guard_update before update on public.invites
  for each row execute function public.invites_guard_update();

-- What the invite link shows before sign-in (token holders only)
create or replace function public.get_invite(p_token uuid)
returns table (carrier_name text, invitee_name text, email text, role text, status text, expired boolean)
language sql stable security definer set search_path = public as $$
  select o.name, i.name, i.email, i.role, i.status, i.expires_at < now()
    from invites i join orgs o on o.id = i.org_id
   where i.token = p_token
$$;
revoke execute on function public.get_invite(uuid) from public;
grant  execute on function public.get_invite(uuid) to anon, authenticated;

-- Join the carrier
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
    raise exception 'This invite has expired. Ask your carrier owner for a new one.' using errcode = 'P0001';
  end if;

  select lower(u.email) into em from auth.users u where u.id = auth.uid();
  if em is distinct from i.email then
    raise exception 'This invite was sent to %. Sign in with that email to accept it.', i.email using errcode = '42501';
  end if;

  insert into profiles (id, org_id, role, name, email)
  values (auth.uid(), i.org_id, i.role, i.name, em)
  returning * into p;

  update invites set status = 'Accepted', accepted_by = auth.uid(), accepted_at = now() where id = i.id;

  return p;
end $$;
revoke execute on function public.accept_invite(uuid) from public, anon;
grant  execute on function public.accept_invite(uuid) to authenticated;
