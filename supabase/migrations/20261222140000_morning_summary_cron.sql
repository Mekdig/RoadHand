-- Run the morning-summary function every hour. It sends only to people whose chosen hour it is in their time zone.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('roadhand-morning-summary')
where exists (select 1 from cron.job where jobname = 'roadhand-morning-summary');

select cron.schedule(
  'roadhand-morning-summary',
  '0 * * * *',
  $job$
  select net.http_post(
    url := 'https://imhmugfuivxheyiduzbt.supabase.co/functions/v1/morning-summary',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-secret', (select secret from roadhand_private.cron_secret where id = 1)),
    body := '{"cron":true}'::jsonb,
    timeout_milliseconds := 30000
  );
  $job$
);
