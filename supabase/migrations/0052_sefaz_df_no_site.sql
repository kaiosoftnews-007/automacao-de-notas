-- 0052: Sefaz DF também vai para o site. A saída do DF tem dois ZIPs (NF-e e NFC-e); a entrada, um só.
-- partes: arquivos guardados deste download (vazio = um arquivo com o nome do tipo, como em Goiás).
alter table public.downloads add column if not exists partes text[];

alter table nacional.sefaz_fila drop constraint if exists sefaz_fila_tipo_check;
alter table nacional.sefaz_fila add constraint sefaz_fila_tipo_check check (tipo in ('entrada','saida','saida_nfe','saida_nfce'));
alter table nacional.sefaz_arquivos drop constraint if exists sefaz_arquivos_tipo_check;
alter table nacional.sefaz_arquivos add constraint sefaz_arquivos_tipo_check check (tipo in ('entrada','saida','saida_nfe','saida_nfce'));

create or replace function nacional.sefaz_guardada() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.guardado_em is not null and (tg_op = 'INSERT' or new.guardado_em is distinct from old.guardado_em)
     and exists (select 1 from nacional.drive d where d.office_id = new.escritorio_id and d.ativo) then
    insert into nacional.sefaz_fila (company_id, competence, tipo)
    select new.empresa_id, to_char(new.competencia, 'YYYY-MM'), p from unnest(coalesce(new.partes, array[new.tipo])) as p
    on conflict (company_id, competence, tipo) do update set proxima = clock_timestamp(), tentativas = 0, erro = null;
  end if;
  return null;
end $$;
revoke all on function nacional.sefaz_guardada() from public;
