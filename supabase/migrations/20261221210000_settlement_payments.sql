-- Recording how and how much a driver was paid: method (ACH by default), amount paid so far,
-- and the date. Full payment marks the settlement Paid; a partial payment keeps it Issued with a remaining balance.

alter table public.settlements
  add column if not exists pay_method text not null default 'ACH'
    check (pay_method in ('ACH','Zelle','Wire','Check','Cash','Other')),
  add column if not exists amount_paid numeric(12,2) check (amount_paid is null or amount_paid between 0 and 10000000),
  add column if not exists paid_on date;

create or replace function public.settlements_payment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'Draft' or new.status = 'Void' then
    new.amount_paid := null; new.paid_on := null;
  elsif new.status = 'Paid' then
    -- Paid in full unless a smaller amount was recorded in the same change
    if new.amount_paid is null or (tg_op = 'UPDATE' and old.status <> 'Paid' and new.amount_paid is not distinct from old.amount_paid) then
      new.amount_paid := new.net;
    end if;
    -- Date of the payment that completed it
    new.paid_on := case when tg_op = 'UPDATE' and old.status = 'Paid' then coalesce(new.paid_on, current_date) else current_date end;
  elsif tg_op = 'UPDATE' and old.status = 'Paid' and new.status = 'Issued' and new.amount_paid is not distinct from old.amount_paid then
    -- Undo paid: back to nothing paid
    new.amount_paid := null; new.paid_on := null;
  elsif tg_op = 'UPDATE' and new.amount_paid is distinct from old.amount_paid then
    -- Partial payment recorded today (cleared if the amount is removed)
    new.paid_on := case when new.amount_paid is null then null else current_date end;
  end if;
  if new.amount_paid is not null and new.amount_paid > greatest(new.net, 0) then
    raise exception 'The amount paid is more than the net pay' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists settlements_payment on public.settlements;
create trigger settlements_payment before insert or update on public.settlements
  for each row execute function public.settlements_payment();
revoke execute on function public.settlements_payment() from public, anon, authenticated;
