-- Extensão 3.17.3 vira a versão principal.
insert into public.extensao_versoes (versao, descricao, publicada_em, ref, principal)
values ('3.17.3', 'Sefaz DF: clica em Entrar na página inicial e segue com o certificado', '2027-01-01', 'main', false)
on conflict (versao) do update set ref = excluded.ref, descricao = excluded.descricao;
update public.extensao_versoes set principal = false where principal and versao <> '3.17.3';
update public.extensao_versoes set principal = true where versao = '3.17.3';
