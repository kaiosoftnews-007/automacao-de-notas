-- Desempenho: a permissão era conferida linha por linha (public.pode_ver em cada empresa, download e atividade).
-- Com (select ...) o banco confere uma vez por consulta. A regra é a mesma: admin vê tudo; os outros, só o próprio escritório.
grant execute on function public.eh_admin(), public.meu_escritorio() to authenticated;
alter policy emp_ler on public.empresas using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy emp_escrever on public.empresas using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy dl_ler on public.downloads using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy dl_atualizar on public.downloads using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy exe_ler on public.execucoes using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy exe_atualizar on public.execucoes using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy al_ler on public.alertas using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy al_resolver on public.alertas using ((select public.eh_admin()) or escritorio_id = (select public.meu_escritorio()));
alter policy ent_ler on public.entregas using ((select public.eh_admin()) or empresa_id in (select e.id from public.empresas e where e.escritorio_id = (select public.meu_escritorio())));
alter policy ent_escrever on public.entregas using ((select public.eh_admin()) or empresa_id in (select e.id from public.empresas e where e.escritorio_id = (select public.meu_escritorio())));

-- Buscas do painel que não tinham índice: downloads do mês, andamento de uma execução e alertas abertos.
create index if not exists downloads_competencia on public.downloads (competencia, atualizado_em);
create index if not exists downloads_execucao on public.downloads (execucao_id);
create index if not exists alertas_abertos on public.alertas (criado_em desc) where resolvido_em is null;
