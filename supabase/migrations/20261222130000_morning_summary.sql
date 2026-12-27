-- Morning summary: each office user can get a short "Today" email (needs a load / on route / delivering today)
-- at the hour they choose, in their time zone. Sent by the morning-summary Edge Function, run every hour by pg_cron.

create table if not exists public.notification_prefs (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  org_id uuid not null references public.orgs(id) on delete cascade,
  morning_email boolean not null default false,
  send_hour int not null default 6 check (send_hour between 0 and 23),
  tz text not null default 'America/Chicago' check (tz in (
    'America/New_York','America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Anchorage','Pacific/Honolulu')),
  last_sent_on date,
  updated_at timestamptz not null default now()
);
create index if not exists notification_prefs_org_id_idx on public.notification_prefs (org_id);
alter table public.notification_prefs enable row level security;

drop policy if exists notification_prefs_own on public.notification_prefs;
create policy notification_prefs_own on public.notification_prefs for all to authenticated
  using (profile_id = (select auth.uid()) and org_id = (select public.auth_org()))
  with check (profile_id = (select auth.uid()) and org_id = (select public.auth_org())
              and (select public.auth_role()) in ('owner','dispatcher'));
grant select, insert, update, delete on public.notification_prefs to authenticated;

-- Shared secret between pg_cron and the function, never readable by app users
create schema if not exists roadhand_private;
revoke all on schema roadhand_private from public, anon, authenticated;
create table if not exists roadhand_private.cron_secret (
  id int primary key default 1 check (id = 1),
  secret text not null
);
insert into roadhand_private.cron_secret (secret)
values (replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do nothing;

create or replace function public.cron_secret_ok(p text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from roadhand_private.cron_secret where secret = p and length(p) >= 32)
$$;
revoke execute on function public.cron_secret_ok(text) from public, anon, authenticated;
grant execute on function public.cron_secret_ok(text) to service_role;
