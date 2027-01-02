-- Extensão 3.15.2 vira a versão principal.
insert into public.extensao_versoes (versao, descricao, publicada_em, ref, principal)
values ('3.15.2', 'Sem permissão na Sefaz marca o erro da empresa e segue para a próxima; "sem notas" só com a inscrição pesquisada', '2027-01-01', 'main', false)
on conflict (versao) do update set ref = excluded.ref, descricao = excluded.descricao;
update public.extensao_versoes set principal = false where principal and versao <> '3.15.2';
update public.extensao_versoes set principal = true where versao = '3.15.2';
