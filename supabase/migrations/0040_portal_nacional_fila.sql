-- 0040: Portal Nacional rodando em função do Supabase (supabase/functions/nacional), sem VPS.
create extension if not exists supabase_vault;
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Chave que cifra os certificados A1 e senha que protege o disparo da fila. Ficam só no Vault.
do $$
declare v text;
begin
  foreach v in array array['nacional_cofre', 'nacional_fila'] loop
    if not exists (select 1 from vault.secrets where name = v) then
      perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, v, 'Portal Nacional (NFS-e)');
    end if;
  end loop;
end $$;

-- A cada minuto, e só quando há empresa para buscar, chama a função.
create or replace function nacional.disparar_fila() returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if exists (select 1 from nacional.empresas where ativa and proxima_busca <= now()) then
    perform net.http_post(
      url := 'https://ankmyrxwxaevxmorfedd.supabase.co/functions/v1/nacional/fila',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-fila', (select decrypted_secret from vault.decrypted_secrets where name = 'nacional_fila')),
      body := '{}'::jsonb);
  end if;
end $$;
revoke all on function nacional.disparar_fila() from public;

select cron.schedule('nacional-fila', '* * * * *', 'select nacional.disparar_fila()');
-- O histórico do agendador cresce uma linha por minuto: guarda 3 dias.
select cron.schedule('nacional-limpeza', '20 6 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '3 days' and jobid in (select jobid from cron.job where jobname like 'nacional-%')$$);
