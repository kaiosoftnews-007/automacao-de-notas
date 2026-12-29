-- 0041: Portal Nacional — acesso por procuração ou pelo certificado da própria empresa, vencimento e resumo para as Atividades mensais.
alter table nacional.acesso
  add column if not exists a1_validade timestamptz,
  add column if not exists a1_aviso smallint not null default 0;      -- 0 nada, 1 avisou 30 dias antes, 2 avisou vencido
alter table nacional.empresas
  add column if not exists acesso text not null default 'procuracao' check (acesso in ('procuracao','proprio')),
  add column if not exists a1_cifrado text,
  add column if not exists a1_validade timestamptz,
  add column if not exists a1_aviso smallint not null default 0;

-- Empresa trocou de escritório no cadastro: o Portal Nacional acompanha.
create or replace function nacional.acompanhar_escritorio() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update nacional.empresas set office_id = new.escritorio_id where company_id = new.id and office_id <> new.escritorio_id;
  return null;
end $$;
revoke all on function nacional.acompanhar_escritorio() from public;
drop trigger if exists nacional_acompanhar_escritorio on public.empresas;
create trigger nacional_acompanhar_escritorio after update of escritorio_id on public.empresas
  for each row when (old.escritorio_id is distinct from new.escritorio_id) execute function nacional.acompanhar_escritorio();

-- Situação do Portal Nacional por empresa habilitada, para a coluna "Impt. Portal".
-- Só fica pronta com uma busca terminada depois que o mês acabou.
create or replace function public.nacional_resumo(p_competencia date)
returns table (empresa_id uuid, status text, tomadas integer, prestadas integer)
language sql stable security definer set search_path = pg_catalog as $$
  select n.company_id,
    case when s.concluida_em is null
           or s.concluida_em < (date_trunc('month', p_competencia::timestamp) + interval '1 month') at time zone 'America/Sao_Paulo' then 'pendente'
         when t.tomadas + t.prestadas = 0 then 'semmov' else 'ok' end,
    t.tomadas, t.prestadas
  from nacional.empresas n
  join public.empresas e on e.id = n.company_id and e.ativa
  left join nacional.consultas s on s.company_id = n.company_id and s.cnpj = n.cnpj and s.competence = to_char(p_competencia, 'YYYY-MM')
  cross join lateral (
    select count(*) filter (where d.tomada)::int as tomadas, count(*) filter (where d.prestada)::int as prestadas
    from nacional.documentos d
    where d.company_id = n.company_id and d.cnpj = n.cnpj and d.competence = to_char(p_competencia, 'YYYY-MM') and not d.evento
  ) t
  where n.ativa and public.pode_ver(n.office_id)
$$;
revoke all on function public.nacional_resumo(date) from public, anon;
grant execute on function public.nacional_resumo(date) to authenticated;

-- Alerta 30 dias antes do vencimento e outro quando vence (um de cada por certificado).
create or replace function nacional.avisar_vencimentos() returns void
language plpgsql set search_path = pg_catalog as $$
begin
  with v as (
    update nacional.empresas n set a1_aviso = case when a1_validade < now() then 2 else 1 end
     where ativa and acesso = 'proprio' and a1_cifrado is not null and a1_validade < now() + interval '30 days'
       and a1_aviso < case when a1_validade < now() then 2 else 1 end
    returning office_id, company_id, a1_validade)
  insert into public.alertas (escritorio_id, empresa_id, tipo, titulo, detalhe, acao)
  select office_id, company_id, case when a1_validade < now() then 'erro' else 'aviso' end,
    case when a1_validade < now() then 'Certificado A1 da empresa venceu' else 'Certificado A1 da empresa vai vencer' end,
    'Vencimento em ' || to_char(a1_validade at time zone 'America/Sao_Paulo', 'DD/MM/YYYY') || '. Troque em Importação, Portal Nacional.', 'certificado_a1'
  from v;
  with v as (
    update nacional.acesso set a1_aviso = case when a1_validade < now() then 2 else 1 end
     where a1_cifrado is not null and a1_validade < now() + interval '30 days'
       and a1_aviso < case when a1_validade < now() then 2 else 1 end
    returning office_id, a1_validade)
  insert into public.alertas (escritorio_id, tipo, titulo, detalhe, acao)
  select office_id, case when a1_validade < now() then 'erro' else 'aviso' end,
    case when a1_validade < now() then 'Certificado A1 do escritório venceu' else 'Certificado A1 do escritório vai vencer' end,
    'Vencimento em ' || to_char(a1_validade at time zone 'America/Sao_Paulo', 'DD/MM/YYYY') || '. Troque em Importação, Portal Nacional.', 'certificado_a1'
  from v;
end $$;
revoke all on function nacional.avisar_vencimentos() from public;
select cron.schedule('nacional-vencimentos', '0 11 * * *', 'select nacional.avisar_vencimentos()');
