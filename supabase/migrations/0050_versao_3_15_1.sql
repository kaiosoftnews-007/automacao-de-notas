-- Extensão 3.15.1 vira a versão principal.
insert into public.extensao_versoes (versao, descricao, publicada_em, ref, principal)
values ('3.15.1', 'Erro em uma empresa não para as outras (só para sem internet) e a inscrição é conferida antes de pesquisar', '2027-01-01', 'main', false)
on conflict (versao) do update set ref = excluded.ref, descricao = excluded.descricao;
update public.extensao_versoes set principal = false where principal and versao <> '3.15.1';
update public.extensao_versoes set principal = true where versao = '3.15.1';
