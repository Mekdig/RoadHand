-- Each carrier picks how its invoices look
alter table public.invoice_settings
  add column if not exists layout text not null default 'classic'
  check (layout in ('classic','modern','simple'));
