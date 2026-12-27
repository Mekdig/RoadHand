-- Company expenses for profit & loss: insurance, truck payments, ELD, office and other costs.
-- A monthly expense repeats every month from its date until ends_on (or forever).
-- Owner and Accounting only.

create table if not exists public.company_expenses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  spent_on date not null,
  category text not null check (category in (
    'Insurance','Fuel','Truck payment','Trailer rental','Repairs & maintenance','Tires','ELD & software',
    'Permits & licenses','Tolls & scales','Office payroll','Office & rent','Bank & factoring fees','Taxes','Other')),
  description text check (description is null or length(description) <= 160),
  vendor text check (vendor is null or length(vendor) <= 120),
  amount numeric(12,2) not null check (amount > 0 and amount <= 10000000),
  truck text check (truck is null or length(truck) <= 40),
  monthly boolean not null default false,
  ends_on date check (ends_on is null or ends_on >= spent_on),
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists company_expenses_org_id_idx on public.company_expenses (org_id, spent_on);
create index if not exists company_expenses_created_by_idx on public.company_expenses (created_by);
alter table public.company_expenses enable row level security;

drop policy if exists company_expenses_all on public.company_expenses;
create policy company_expenses_all on public.company_expenses for all to authenticated
  using (org_id = (select public.auth_org()) and (select public.has_access('accounting')))
  with check (org_id = (select public.auth_org()) and (select public.has_access('accounting')));

grant select, insert, update, delete on public.company_expenses to authenticated;
