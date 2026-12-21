-- Optional Accounting and Safety access.
-- Owners always have both. A carrier may also give them to a dispatcher, or invite
-- "staff" accounts that only do accounting and/or safety.

-- 1. Accounts: new "staff" type and an access list
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('owner','dispatcher','driver','staff'));
alter table public.profiles add column if not exists access text[] not null default '{}'
  check (access <@ array['accounting','safety']::text[]);

create or replace function public.has_access(a text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'owner' or (role in ('dispatcher','staff') and a = any(access))
                     from profiles where id = auth.uid()), false)
$$;

-- People can't change their own role or access; only set_member_access() can
create or replace function public.profiles_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.email is distinct from old.email then
    new.email := old.email;
  end if;
  if new.access is distinct from old.access and coalesce(current_setting('roadhand.access', true), '') <> 'on' then
    new.access := old.access;
  end if;
  return new;
end $$;

create or replace function public.set_member_access(p_profile uuid, p_access text[])
returns public.profiles language plpgsql security definer set search_path = public as $$
declare p profiles; clean text[];
begin
  if auth_role() <> 'owner' then raise exception 'Only the owner can change access' using errcode = '42501'; end if;
  select * into p from profiles where id = p_profile and org_id = auth_org();
  if p.id is null or p.role not in ('dispatcher','staff') then
    raise exception 'Access can be set for dispatchers and staff only' using errcode = '23514';
  end if;
  clean := array(select distinct x from unnest(coalesce(p_access, '{}')) x where x in ('accounting','safety') order by 1);
  if p.role = 'staff' and cardinality(clean) = 0 then
    raise exception 'Staff accounts need Accounting, Safety or both' using errcode = '23514';
  end if;
  perform set_config('roadhand.access', 'on', true);
  update profiles set access = clean where id = p.id returning * into p;
  perform set_config('roadhand.access', '', true);
  insert into audit_log (org_id, actor, action)
  values (p.org_id, auth.uid(), 'Set ' || p.name || '''s access to ' ||
          coalesce(nullif(array_to_string(clean, ' + '), ''), 'none'));
  return p;
end $$;

-- 2. Seeing loads and drivers: accounting and safety see the whole carrier
create or replace function public.can_view_dispatcher(d uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select d = auth.uid() or auth_role() = 'owner'
      or has_access('accounting') or has_access('safety')
      or exists (select 1 from access_grants g where g.requester = auth.uid() and g.target = d and g.status = 'Approved')
$$;

-- Billing a load: its dispatcher, the owner, or anyone with Accounting access
create or replace function public.can_bill(d uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(can_edit_dispatcher(d), false) or has_access('accounting')
$$;

-- 3. Accounting data: office roles with the right to see it
drop policy if exists invoices_read on public.invoices;
create policy invoices_read on public.invoices for select to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('accounting')))
         and exists (select 1 from loads l where l.id = invoices.load_id and can_view_dispatcher(l.dispatcher_id)));
drop policy if exists invoices_update on public.invoices;
create policy invoices_update on public.invoices for update to authenticated
  using (org_id = (select auth_org()) and exists (select 1 from loads l where l.id = invoices.load_id and can_bill(l.dispatcher_id)))
  with check (org_id = (select auth_org()) and exists (select 1 from loads l where l.id = invoices.load_id and can_bill(l.dispatcher_id)));

drop policy if exists invoice_settings_read on public.invoice_settings;
create policy invoice_settings_read on public.invoice_settings for select to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('accounting'))));

drop policy if exists bos_read on public.bills_of_sale;
create policy bos_read on public.bills_of_sale for select to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('accounting'))));

drop policy if exists load_rates_read on public.load_rates;
create policy load_rates_read on public.load_rates for select to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('accounting')))
         and exists (select 1 from loads l where l.id = load_rates.load_id and can_view_dispatcher(l.dispatcher_id)));
drop policy if exists load_rates_insert on public.load_rates;
create policy load_rates_insert on public.load_rates for insert to authenticated
  with check (org_id = (select auth_org()) and exists (select 1 from loads l where l.id = load_rates.load_id and l.org_id = load_rates.org_id and can_bill(l.dispatcher_id)));
drop policy if exists load_rates_update on public.load_rates;
create policy load_rates_update on public.load_rates for update to authenticated
  using (org_id = (select auth_org()) and exists (select 1 from loads l where l.id = load_rates.load_id and can_bill(l.dispatcher_id)))
  with check (org_id = (select auth_org()) and exists (select 1 from loads l where l.id = load_rates.load_id and l.org_id = load_rates.org_id and can_bill(l.dispatcher_id)));
drop policy if exists load_rates_delete on public.load_rates;
create policy load_rates_delete on public.load_rates for delete to authenticated
  using (org_id = (select auth_org()) and exists (select 1 from loads l where l.id = load_rates.load_id and can_bill(l.dispatcher_id)));

-- Emailing invoices and saving invoice PDFs
drop policy if exists mail_insert on public.email_messages;
create policy mail_insert on public.email_messages for insert to authenticated
  with check (org_id = auth_org() and exists (select 1 from loads l where l.id = email_messages.load_id and can_bill(l.dispatcher_id)));
drop policy if exists docs_insert on public.load_docs;
create policy docs_insert on public.load_docs for insert to authenticated
  with check (org_id = auth_org() and exists (select 1 from loads l where l.id = load_docs.load_id
              and (can_edit_dispatcher(l.dispatcher_id) or l.driver_id = my_driver_id()
                   or (load_docs.doc_type = 'Invoice' and has_access('accounting')))));
drop policy if exists docs_read on public.load_docs;
create policy docs_read on public.load_docs for select to authenticated
  using (org_id = auth_org() and exists (select 1 from loads l where l.id = load_docs.load_id)
         and (doc_type <> 'Invoice' or auth_role() = 'dispatcher' or has_access('accounting')));
drop policy if exists documents_insert on storage.objects;
create policy documents_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and exists (select 1 from public.loads l
              where l.id = ((storage.foldername(objects.name))[2])::uuid
                and l.org_id = ((storage.foldername(objects.name))[1])::uuid
                and (public.can_edit_dispatcher(l.dispatcher_id) or l.driver_id = public.my_driver_id()
                     or (coalesce((storage.foldername(objects.name))[3], '') = 'invoices' and public.has_access('accounting')))));
drop policy if exists documents_read on storage.objects;
create policy documents_read on storage.objects for select to authenticated
  using (bucket_id = 'documents'
         and exists (select 1 from public.loads l
                     where l.id = ((storage.foldername(objects.name))[2])::uuid
                       and l.org_id = ((storage.foldername(objects.name))[1])::uuid)
         and (coalesce((storage.foldername(objects.name))[3], '') <> 'invoices'
              or public.auth_role() = 'dispatcher' or public.has_access('accounting')));

-- 4. Safety data
drop policy if exists compliance_read on public.compliance_items;
create policy compliance_read on public.compliance_items for select to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('safety'))));
drop policy if exists compliance_insert on public.compliance_items;
create policy compliance_insert on public.compliance_items for insert to authenticated
  with check (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('safety'))));
drop policy if exists compliance_update on public.compliance_items;
create policy compliance_update on public.compliance_items for update to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('safety'))))
  with check (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('safety'))));
drop policy if exists compliance_delete on public.compliance_items;
create policy compliance_delete on public.compliance_items for delete to authenticated
  using (org_id = (select auth_org()) and ((select auth_role()) = 'dispatcher' or (select has_access('safety'))));

drop policy if exists drivers_update on public.drivers;
create policy drivers_update on public.drivers for update to authenticated
  using (org_id = (select auth_org()) and (can_edit_dispatcher(dispatcher_id) or has_access('safety')))
  with check (org_id = (select auth_org()) and (can_edit_dispatcher(dispatcher_id) or has_access('safety')));
drop policy if exists time_off_insert on public.driver_time_off;
create policy time_off_insert on public.driver_time_off for insert to authenticated
  with check (org_id = (select auth_org()) and exists (select 1 from drivers d where d.id = driver_time_off.driver_id
              and (can_edit_dispatcher(d.dispatcher_id) or has_access('safety'))));
drop policy if exists time_off_update on public.driver_time_off;
create policy time_off_update on public.driver_time_off for update to authenticated
  using (org_id = (select auth_org()) and exists (select 1 from drivers d where d.id = driver_time_off.driver_id
         and (can_edit_dispatcher(d.dispatcher_id) or has_access('safety'))))
  with check (org_id = (select auth_org()) and exists (select 1 from drivers d where d.id = driver_time_off.driver_id
         and (can_edit_dispatcher(d.dispatcher_id) or has_access('safety'))));
drop policy if exists time_off_delete on public.driver_time_off;
create policy time_off_delete on public.driver_time_off for delete to authenticated
  using (org_id = (select auth_org()) and exists (select 1 from drivers d where d.id = driver_time_off.driver_id
         and (can_edit_dispatcher(d.dispatcher_id) or has_access('safety'))));

-- 5. Invoices and bills of sale can be created by anyone who can bill the load
create or replace function public.create_invoice(p_load uuid)
returns public.invoices language plpgsql security definer set search_path = public as $$
declare l loads; s invoice_settings; inv invoices; num text; r numeric;
begin
  select * into l from loads where id = p_load and org_id = auth_org();
  if l.id is null then raise exception 'Load not found' using errcode = 'P0002'; end if;
  if auth_role() not in ('owner','dispatcher','staff') or not coalesce(can_bill(l.dispatcher_id), false) then
    raise exception 'Only the load''s dispatcher, the owner or accounting can invoice it' using errcode = '42501';
  end if;
  if exists (select 1 from invoices where load_id = l.id and status <> 'Void') then
    raise exception 'This load already has an invoice' using errcode = '23505';
  end if;
  select rate into r from load_rates where load_id = l.id;
  insert into invoice_settings (org_id) values (l.org_id) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = l.org_id for update;
  loop
    num := s.prefix || s.next_number;
    exit when not exists (select 1 from invoices where org_id = l.org_id and number = num);
    s.next_number := s.next_number + 1;
  end loop;
  update invoice_settings set next_number = s.next_number + 1 where org_id = l.org_id;
  insert into invoices (org_id, load_id, number, bill_to_name, bill_to_email, due_date, lines, notes)
  values (l.org_id, l.id, num, l.broker, l.broker_email, current_date + s.terms_days,
          jsonb_build_array(jsonb_build_object('description', 'Linehaul', 'amount', coalesce(r, 0))), s.notes)
  returning * into inv;
  return inv;
end $$;

create or replace function public.create_bill_of_sale(p_invoices uuid[], p_factor text)
returns public.bills_of_sale language plpgsql security definer set search_path = public as $$
declare s invoice_settings; b bills_of_sale; n int; bad int; t numeric; num text; org uuid := auth_org();
begin
  if auth_role() not in ('owner','dispatcher','staff') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if coalesce(trim(p_factor), '') = '' then raise exception 'Enter the factoring company name' using errcode = '23514'; end if;
  n := coalesce(array_length(p_invoices, 1), 0);
  if n = 0 or n > 200 then raise exception 'Pick between 1 and 200 invoices' using errcode = '23514'; end if;
  select count(*) into bad from unnest(p_invoices) x(id)
   where not exists (
     select 1 from invoices i join loads l on l.id = i.load_id
      where i.id = x.id and i.org_id = org and i.status = 'Sent' and i.bill_of_sale_id is null
        and coalesce(can_bill(l.dispatcher_id), false));
  if bad > 0 then
    raise exception 'Only sent, unpaid invoices that are not already on a bill of sale can be added' using errcode = '23514';
  end if;
  select coalesce(sum(total), 0) into t from invoices where id = any(p_invoices);
  insert into invoice_settings (org_id) values (org) on conflict (org_id) do nothing;
  select * into s from invoice_settings where org_id = org for update;
  loop
    num := 'BOS-' || s.next_bos_number;
    exit when not exists (select 1 from bills_of_sale where org_id = org and number = num);
    s.next_bos_number := s.next_bos_number + 1;
  end loop;
  update invoice_settings set next_bos_number = s.next_bos_number + 1, factor_name = coalesce(factor_name, trim(p_factor))
   where org_id = org;
  insert into bills_of_sale (org_id, number, factor_name, invoice_count, total)
  values (org, num, trim(p_factor), n, t) returning * into b;
  perform set_config('roadhand.bos', 'on', true);
  update invoices set bill_of_sale_id = b.id where id = any(p_invoices);
  perform set_config('roadhand.bos', '', true);
  insert into audit_log (org_id, actor, action)
  values (org, auth.uid(), 'Created bill of sale ' || num || ' (' || n || ' invoices) for ' || trim(p_factor));
  return b;
end $$;

-- 6. Invites for staff (owner only), carrying their access
alter table public.invites drop constraint if exists invites_role_check;
alter table public.invites add constraint invites_role_check check (role in ('dispatcher','driver','staff'));
alter table public.invites add column if not exists access text[] not null default '{}'
  check (access <@ array['accounting','safety']::text[]);
alter table public.invites add constraint invites_staff_access check (role <> 'staff' or cardinality(access) > 0) not valid;
drop policy if exists invites_insert on public.invites;
create policy invites_insert on public.invites for insert to authenticated
  with check (org_id = (select auth_org()) and invited_by = (select auth.uid()) and status = 'Pending'
              and accepted_by is null and accepted_at is null
              and (((select auth_role()) = 'owner' and role in ('dispatcher','staff'))
                   or (role = 'driver' and cardinality(access) = 0 and exists (select 1 from drivers d
                        where d.id = invites.driver_id and d.org_id = invites.org_id and d.profile_id is null
                          and can_edit_dispatcher(d.dispatcher_id)))));

create or replace function public.accept_invite(p_token uuid)
returns public.profiles language plpgsql security definer set search_path = public as $$
declare i public.invites; em text; p public.profiles;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if exists (select 1 from profiles where id = auth.uid()) then
    raise exception 'This account already belongs to a carrier' using errcode = 'P0001';
  end if;
  select * into i from invites where token = p_token for update;
  if i.id is null or i.status <> 'Pending' then raise exception 'This invite is no longer valid' using errcode = 'P0001'; end if;
  if i.expires_at < now() then raise exception 'This invite has expired. Ask your carrier for a new one.' using errcode = 'P0001'; end if;
  select lower(u.email) into em from auth.users u where u.id = auth.uid();
  if em is distinct from i.email then
    raise exception 'This invite was sent to %. Sign in with that email to accept it.', i.email using errcode = '42501';
  end if;
  if i.role = 'driver' and not exists (select 1 from drivers where id = i.driver_id and org_id = i.org_id and profile_id is null) then
    raise exception 'This driver already has an account' using errcode = 'P0001';
  end if;
  insert into profiles (id, org_id, role, name, email, access)
  values (auth.uid(), i.org_id, i.role, i.name, em, case when i.role in ('dispatcher','staff') then i.access else '{}' end)
  returning * into p;
  if i.role = 'driver' then update drivers set profile_id = auth.uid(), email = em where id = i.driver_id; end if;
  update invites set status = 'Accepted', accepted_by = auth.uid(), accepted_at = now() where id = i.id;
  insert into audit_log (org_id, actor, action) values (i.org_id, auth.uid(), i.name || ' joined as ' ||
    case when i.role = 'staff' then initcap(array_to_string(i.access, ' + ')) else i.role end);
  return p;
end $$;

drop function if exists public.get_invite(uuid);
create function public.get_invite(p_token uuid)
returns table(carrier_name text, invitee_name text, email text, role text, status text, expired boolean, access text[])
language sql stable security definer set search_path = public as $$
  select o.name, i.name, i.email, i.role, i.status, i.expires_at < now(), i.access
    from invites i join orgs o on o.id = i.org_id where i.token = p_token
$$;
grant execute on function public.get_invite(uuid) to anon, authenticated;

revoke execute on function public.set_member_access(uuid, text[]) from public, anon;
grant execute on function public.set_member_access(uuid, text[]) to authenticated;
grant execute on function public.has_access(text) to authenticated;
grant execute on function public.can_bill(uuid) to authenticated;
revoke execute on function public.has_access(text) from anon;
revoke execute on function public.can_bill(uuid) from anon;

-- Signed-out visitors cannot call these helpers
revoke execute on function public.has_access(text) from public, anon;
revoke execute on function public.can_bill(uuid) from public, anon;
grant execute on function public.has_access(text) to authenticated;
grant execute on function public.can_bill(uuid) to authenticated;
