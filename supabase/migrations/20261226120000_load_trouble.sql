-- Recovery planning: mark a load that needs a new driver (breakdown, driver unavailable),
-- and keep a record when a load moves to another driver.

alter table public.loads add column if not exists trouble text
  check (trouble is null or trouble in ('Breakdown','Driver unavailable','Other'));
alter table public.loads add column if not exists trouble_note text
  check (trouble_note is null or length(trouble_note) <= 300);
alter table public.loads add column if not exists trouble_at timestamptz;
-- Where the truck is, when the freight is already on it (city, state or ZIP)
alter table public.loads add column if not exists trouble_location text
  check (trouble_location is null or length(trouble_location) <= 120);

create or replace function public.loads_trouble_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare a text; b text;
begin
  if new.trouble is distinct from old.trouble then
    insert into audit_log (org_id, actor, action)
    values (new.org_id, auth.uid(),
            case when new.trouble is null then 'Cleared problem on ' || new.load_no
                 else 'Marked ' || new.load_no || ': ' || new.trouble
                      || coalesce(' (' || left(new.trouble_note, 120) || ')', '') end);
  end if;
  if new.driver_id is distinct from old.driver_id then
    select name into a from drivers where id = old.driver_id;
    select name into b from drivers where id = new.driver_id;
    insert into audit_log (org_id, actor, action)
    values (new.org_id, auth.uid(), 'Moved ' || new.load_no || ' from ' || coalesce(a, 'driver') || ' to ' || coalesce(b, 'driver'));
  end if;
  return null;
end $$;
revoke execute on function public.loads_trouble_log() from public, anon, authenticated;
drop trigger if exists loads_trouble_log on public.loads;
create trigger loads_trouble_log after update of trouble, driver_id on public.loads
  for each row execute function public.loads_trouble_log();
