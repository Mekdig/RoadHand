-- "My profile": people edit their own name, phone and language.
-- Email only changes through a confirmed sign-in email change, then syncs here.

alter table public.profiles
  add constraint profiles_name_len check (name is null or length(trim(name)) between 1 and 80) not valid,
  add constraint profiles_phone_len check (phone is null or length(phone) <= 30) not valid;

-- A signed-in user can't type a new email into their profile; it follows their login email
create or replace function public.profiles_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.email is distinct from old.email then
    new.email := old.email;
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

-- Keep the linked driver record's phone in step with the driver's own profile
create or replace function public.profiles_sync_driver()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.phone is distinct from old.phone then
    update drivers set phone = new.phone where profile_id = new.id;
  end if;
  return null;
end $$;
drop trigger if exists profiles_sync_driver on public.profiles;
create trigger profiles_sync_driver after update on public.profiles
  for each row execute function public.profiles_sync_driver();

-- When a login email change is confirmed, update the profile and driver record
create or replace function public.sync_auth_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.email is distinct from old.email then
    update profiles set email = new.email where id = new.id;
    update drivers set email = new.email where profile_id = new.id;
  end if;
  return null;
end $$;
drop trigger if exists on_auth_email_change on auth.users;
create trigger on_auth_email_change after update of email on auth.users
  for each row execute function public.sync_auth_email();

revoke execute on function public.profiles_guard() from public, anon, authenticated;
revoke execute on function public.profiles_sync_driver() from public, anon, authenticated;
revoke execute on function public.sync_auth_email() from public, anon, authenticated;
