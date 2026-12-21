-- Hired drivers on someone else's truck: the truck owner gets their own owner statement.
-- Owner details live with the driver's pay (owner and Accounting only).

alter table public.driver_pay
  add column if not exists truck_owner_name text check (truck_owner_name is null or length(truck_owner_name) <= 120),
  add column if not exists truck_owner_email text check (truck_owner_email is null or length(truck_owner_email) <= 200);

alter table public.settlements
  add column if not exists owner_emailed_at timestamptz,
  add column if not exists owner_emailed_to text check (owner_emailed_to is null or length(owner_emailed_to) <= 200);
