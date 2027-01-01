-- 0043: Portal Nacional salva os ZIPs direto no Google Drive do escritório (pasta mãe / empresa / NOTAS / MMAAAA).
create table if not exists nacional.google (          -- credencial OAuth do painel (uma só), cadastrada pelo administrador
  id boolean primary key default true check (id),
  client_id text not null,
  segredo_cifrado text not null,
  atualizada_em timestamptz not null default now()
);
create table if not exists nacional.drive (           -- conta Google conectada por escritório
  office_id uuid primary key references public.escritorios(id) on delete cascade,
  email text,
  refresh_cifrado text not null,
  ativo boolean not null default false,               -- salvar sozinho quando a busca terminar
  pasta text not null default '',                     -- pasta mãe dentro do Meu Drive
  reconectar boolean not null default false,
  ultimo_envio timestamptz,
  ultimo_erro text
);
create table if not exists nacional.drive_fila (
  company_id uuid not null references nacional.empresas(company_id) on delete cascade,
  competence text not null,
  proxima timestamptz not null default now(),
  tentativas smallint not null default 0,
  erro text,
  primary key (company_id, competence)
);
create index if not exists nacional_drive_fila_proxima on nacional.drive_fila(proxima);
create table if not exists nacional.drive_arquivos (  -- o que o painel salvou: só estes arquivos ele atualiza
  company_id uuid not null references nacional.empresas(company_id) on delete cascade,
  cnpj text not null,
  competence text not null,
  tipo text not null check (tipo in ('tomadas','prestadas','cancelamentos')),
  file_id text not null,
  assinatura text not null,
  enviado_em timestamptz not null default now(),
  primary key (company_id, cnpj, competence, tipo)
);
alter table nacional.google enable row level security;
alter table nacional.drive enable row level security;
alter table nacional.drive_fila enable row level security;
alter table nacional.drive_arquivos enable row level security;

create or replace function nacional.disparar_fila() returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if exists (select 1 from nacional.empresas where ativa and proxima_busca <= now())
     or exists (select 1 from nacional.drive_fila f join nacional.empresas n on n.company_id = f.company_id
                  join nacional.drive d on d.office_id = n.office_id and not d.reconectar where f.proxima <= now()) then
    perform net.http_post(
      url := 'https://ankmyrxwxaevxmorfedd.supabase.co/functions/v1/nacional/fila',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-fila', (select decrypted_secret from vault.decrypted_secrets where name = 'nacional_fila')),
      body := '{}'::jsonb);
  end if;
end $$;
revoke all on function nacional.disparar_fila() from public;
