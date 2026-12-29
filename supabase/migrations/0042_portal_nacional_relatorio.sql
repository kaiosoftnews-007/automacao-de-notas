-- 0042: dados de cada NFS-e usados no relatório (número, emissão, nomes, valor e líquido, em centavos), lidos do XML uma vez só.
alter table nacional.documentos add column if not exists resumo jsonb;
create index if not exists nacional_documentos_sem_resumo on nacional.documentos(company_id, competence)
  where resumo is null and not evento and erro_leitura is null;
