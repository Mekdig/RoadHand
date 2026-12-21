-- Add the "route" invoice layout
alter table public.invoice_settings drop constraint if exists invoice_settings_layout_check;
alter table public.invoice_settings add constraint invoice_settings_layout_check
  check (layout in ('classic','modern','route','simple'));
