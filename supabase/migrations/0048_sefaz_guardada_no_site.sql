-- 0048: Sefaz-GO: a extensão (3.15.0) manda o ZIP para o site em vez de salvar em Downloads. Com Google Drive conectado o site
-- salva na pasta da empresa; sem Drive, fica guardado por 30 dias para baixar em qualquer computador.
alter table public.execucoes add column if not exists mensagem text;              -- por que a importação parou
alter table public.downloads add column if not exists guardado_em timestamptz;    -- o ZIP chegou no site
alter table public.downloads add column if not exists drive_em timestamptz;       -- salvo no Google Drive
alter table public.downloads add column if not exists drive_erro text;

-- Arquivos: notas-sefaz/<escritório>/<aaaa-mm>/<empresa>/<entrada|saida>.zip (privado).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('notas-sefaz', 'notas-sefaz', false, 52428800, array['application/zip'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists notas_sefaz_ler on storage.objects;
create policy notas_sefaz_ler on storage.objects for select to authenticated
  using (bucket_id = 'notas-sefaz' and ((select public.eh_admin()) or (storage.foldername(name))[1] = (select public.meu_escritorio())::text));
drop policy if exists notas_sefaz_inserir on storage.objects;
create policy notas_sefaz_inserir on storage.objects for insert to authenticated
  with check (bucket_id = 'notas-sefaz' and ((select public.eh_admin()) or (storage.foldername(name))[1] = (select public.meu_escritorio())::text));
drop policy if exists notas_sefaz_atualizar on storage.objects;
create policy notas_sefaz_atualizar on storage.objects for update to authenticated
  using (bucket_id = 'notas-sefaz' and ((select public.eh_admin()) or (storage.foldername(name))[1] = (select public.meu_escritorio())::text))
  with check (bucket_id = 'notas-sefaz' and ((select public.eh_admin()) or (storage.foldername(name))[1] = (select public.meu_escritorio())::text));

-- Fila do Google Drive para os ZIPs da Sefaz, e o que o painel já salvou lá (só estes arquivos ele atualiza).
create table if not exists nacional.sefaz_fila (
  company_id uuid not null references public.empresas(id) on delete cascade,
  competence text not null,
  tipo text not null check (tipo in ('entrada','saida')),
  proxima timestamptz not null default now(),
  tentativas smallint not null default 0,
  erro text,
  primary key (company_id, competence, tipo)
);
create index if not exists nacional_sefaz_fila_proxima on nacional.sefaz_fila(proxima);
create table if not exists nacional.sefaz_arquivos (
  company_id uuid not null references public.empresas(id) on delete cascade,
  competence text not null,
  tipo text not null check (tipo in ('entrada','saida')),
  file_id text not null,
  assinatura text not null,
  enviado_em timestamptz not null default now(),
  primary key (company_id, competence, tipo)
);
alter table nacional.sefaz_fila enable row level security;
alter table nacional.sefaz_arquivos enable row level security;

create or replace function nacional.sefaz_guardada() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.guardado_em is not null and (tg_op = 'INSERT' or new.guardado_em is distinct from old.guardado_em)
     and exists (select 1 from nacional.drive d where d.office_id = new.escritorio_id and d.ativo) then
    insert into nacional.sefaz_fila (company_id, competence, tipo) values (new.empresa_id, to_char(new.competencia, 'YYYY-MM'), new.tipo)
    on conflict (company_id, competence, tipo) do update set proxima = now(), tentativas = 0, erro = null;
  end if;
  return null;
end $$;
revoke all on function nacional.sefaz_guardada() from public;
drop trigger if exists ao_guardar_sefaz on public.downloads;
create trigger ao_guardar_sefaz after insert or update of guardado_em on public.downloads
  for each row execute function nacional.sefaz_guardada();

create or replace function nacional.disparar_fila() returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if exists (select 1 from nacional.empresas where ativa and proxima_busca <= now())
     or exists (select 1 from nacional.drive_fila f join nacional.empresas n on n.company_id = f.company_id
                  join nacional.drive d on d.office_id = n.office_id and not d.reconectar where f.proxima <= now())
     or exists (select 1 from nacional.sefaz_fila f join public.empresas c on c.id = f.company_id
                  join nacional.drive d on d.office_id = c.escritorio_id and not d.reconectar where f.proxima <= now()) then
    perform net.http_post(
      url := 'https://ankmyrxwxaevxmorfedd.supabase.co/functions/v1/nacional/fila',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-fila', (select decrypted_secret from vault.decrypted_secrets where name = 'nacional_fila')),
      body := '{}'::jsonb);
  end if;
end $$;
revoke all on function nacional.disparar_fila() from public;

-- Todo dia, apaga do site os ZIPs guardados há mais de 30 dias (pela função: apagar por SQL deixaria o arquivo ocupando espaço).
create or replace function nacional.limpar_sefaz() returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if exists (select 1 from storage.objects where bucket_id = 'notas-sefaz' and updated_at < now() - interval '30 days') then
    perform net.http_post(
      url := 'https://ankmyrxwxaevxmorfedd.supabase.co/functions/v1/nacional/limpar',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-fila', (select decrypted_secret from vault.decrypted_secrets where name = 'nacional_fila')),
      body := '{}'::jsonb);
  end if;
end $$;
revoke all on function nacional.limpar_sefaz() from public;
select cron.schedule('nacional-sefaz-limpeza', '40 6 * * *', 'select nacional.limpar_sefaz()');
