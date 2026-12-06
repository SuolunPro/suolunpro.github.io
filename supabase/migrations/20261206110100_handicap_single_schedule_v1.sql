-- Separate collector on the production verification cadence. Existing job 89 remains independent.
select cron.schedule(
  'engine4-handicap-single-v1',
  '7,17,27,37,47,57 * * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name='ninety_project_url')
        || '/functions/v1/ninety-handicap-single-v1',
      headers := jsonb_build_object(
        'Content-Type','application/json',
        'apikey',(select decrypted_secret from vault.decrypted_secrets where name='ninety_anon_key'),
        'x-ninety-collector-token',(select decrypted_secret from vault.decrypted_secrets where name='ninety_collector_token')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 115000
    );
  $job$
);
