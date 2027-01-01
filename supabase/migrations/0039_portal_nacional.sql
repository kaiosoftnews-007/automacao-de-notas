-- 0039: Portal Nacional (NFS-e), copiado do Orbi Contábil.
-- Tudo fica no esquema "nacional", que a API do Supabase não publica: só o serviço (pasta nacional/) lê e grava.
create schema if not exists nacional;
revoke all on schema nacional from public, anon, authenticated;

-- Certificado A1 (cifrado pelo serviço) e rotina de cada escritório
create table if not exists nacional.acesso (
  office_id uuid primary key references public.escritorios(id) on delete cascade,
  a1_cifrado text,
  diaria boolean not null default false,           -- busca automática ligada
  frequencia text not null default 'mensal' check (frequencia in ('mensal','semanal','diaria')),
  dia_mes integer not null default 1 check (dia_mes between 1 and 31),
  inicia_em date,
  hora_rotina time
);

create table if not exists nacional.empresas (
  company_id uuid primary key references public.empresas(id) on delete cascade,
  office_id uuid not null references public.escritorios(id) on delete cascade,
  cnpj text not null,
  ativa boolean not null default true,
  ultimo_nsu bigint not null default 0,
  ultima_busca timestamptz,
  proxima_busca timestamptz,
  consultar_apos timestamptz,
  competencia_busca text,
  falhas_rede smallint not null default 0,
  status text not null default 'nao_consultada',
  mensagem text
);
create index if not exists nacional_empresas_fila on nacional.empresas(proxima_busca) where ativa;
create index if not exists nacional_empresas_office on nacional.empresas(office_id);

create table if not exists nacional.documentos (
  company_id uuid not null references nacional.empresas(company_id) on delete cascade,
  cnpj text not null,
  nsu bigint not null,
  chave text not null,
  competence text,
  evento boolean not null,
  tomada boolean not null default false,
  prestada boolean not null default false,
  xml bytea not null,
  erro_leitura text,
  retencoes jsonb,                                 -- centavos: iss, inss, irrf, csll, total
  primary key (company_id, cnpj, nsu)
);
create unique index if not exists nacional_chave_nota on nacional.documentos(company_id, cnpj, chave) where not evento;
create index if not exists nacional_documentos_competencia on nacional.documentos(company_id, cnpj, competence) where not evento;

create table if not exists nacional.consultas (
  company_id uuid not null references nacional.empresas(company_id) on delete cascade,
  cnpj text not null,
  competence text not null,
  concluida_em timestamptz not null,
  primary key (company_id, cnpj, competence)
);

alter table nacional.acesso enable row level security;
alter table nacional.empresas enable row level security;
alter table nacional.documentos enable row level security;
alter table nacional.consultas enable row level security;

create or replace function nacional.proxima_agenda(hora time, referencia timestamptz, frequencia text, dia integer, inicio date)
returns timestamptz language sql stable set search_path = pg_catalog as $$
  with base as (
    select greatest((referencia at time zone 'America/Sao_Paulo')::date, coalesce(inicio, '-infinity'::date)) as primeiro
  ), candidatos as (
    select primeiro + i as data from base cross join generate_series(0, 40) as g(i)
  )
  select min((data + coalesce(hora, '08:00'::time)) at time zone 'America/Sao_Paulo')
  from candidatos
  where ((data + coalesce(hora, '08:00'::time)) at time zone 'America/Sao_Paulo') > referencia
    and (frequencia = 'diaria'
      or (frequencia = 'semanal' and extract(isodow from data) = least(7, dia))
      or (frequencia = 'mensal' and extract(day from data) = least(dia, extract(day from date_trunc('month', data) + interval '1 month - 1 day'))))
$$;
revoke all on function nacional.proxima_agenda(time, timestamptz, text, integer, date) from public;

-- O Id do evento registrado pelo ADN inclui a chave da NFS-e e o código do evento.
create or replace function nacional.eh_cancelamento(chave text, arquivo bytea)
returns boolean
language plpgsql
immutable
strict
as $$
declare
  conteudo text := encode(arquivo, 'escape');
  id_evento text;
begin
  if strpos(conteudo, '<!DOCTYPE') > 0 or not xml_is_well_formed_document(conteudo) then
    return false;
  end if;

  id_evento := (xpath('/*[local-name()="evento"]/*[local-name()="infEvento"]/@Id', xmlparse(document conteudo)))[1]::text;
  return coalesce(
    left(id_evento, 53) = 'EVT' || chave
    and substring(id_evento from 54) ~ '^(101101|105102|105104|305101)[0-9]{3}$',
    false
  );
end;
$$;

-- Eventos de cancelamento
create index if not exists nacional_eventos_cancelamento
  on nacional.documentos(company_id, cnpj, chave)
  where evento and nacional.eh_cancelamento(chave, xml);

-- Código (6 dígitos) do evento registrado no ADN, lido do Id do evento (EVT + chave + código + sequência).
create or replace function nacional.codigo_evento(chave text, arquivo bytea)
returns text
language plpgsql
immutable
strict
as $$
declare
  conteudo text := encode(arquivo, 'escape');
  id_evento text;
begin
  if strpos(conteudo, '<!DOCTYPE') > 0 or not xml_is_well_formed_document(conteudo) then
    return null;
  end if;

  id_evento := (xpath('/*[local-name()="evento"]/*[local-name()="infEvento"]/@Id', xmlparse(document conteudo)))[1]::text;
  if left(id_evento, 53) = 'EVT' || chave and substring(id_evento from 54) ~ '^[0-9]{9}$' then
    return substring(id_evento from 54 for 6);
  end if;
  return null;
end;
$$;

-- Eventos de análise fiscal do cancelamento: 101103 (solicitado), 105104 (deferido), 105105 (indeferido).
create index if not exists nacional_eventos_analise_cancelamento
  on nacional.documentos(company_id, cnpj, chave, nsu)
  where evento and nacional.codigo_evento(chave, xml) in ('101103', '105104', '105105');
