-- Route is the default invoice layout for carriers that haven't picked one
alter table public.invoice_settings alter column layout set default 'route';
