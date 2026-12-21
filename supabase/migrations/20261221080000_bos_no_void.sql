-- An invoice sold on a bill of sale can't be voided
create or replace function public.invoices_bos_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.bill_of_sale_id is distinct from old.bill_of_sale_id
     and coalesce(current_setting('roadhand.bos', true), '') <> 'on' then
    new.bill_of_sale_id := old.bill_of_sale_id;
  end if;
  if new.status = 'Void' and old.status <> 'Void' and old.bill_of_sale_id is not null then
    raise exception 'This invoice is on a bill of sale for your factoring company, so it can''t be voided' using errcode = '23514';
  end if;
  return new;
end $$;
