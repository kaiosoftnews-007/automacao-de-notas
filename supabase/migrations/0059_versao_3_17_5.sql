-- Extensão 3.17.5 vira a versão principal.
insert into public.extensao_versoes (versao, descricao, publicada_em, ref, principal)
values ('3.17.5', 'Sefaz DF: o botão Baixar recomeça a empresa que está esperando o DF', '2027-01-01', 'main', false)
on conflict (versao) do update set ref = excluded.ref, descricao = excluded.descricao;
update public.extensao_versoes set principal = false where principal and versao <> '3.17.5';
update public.extensao_versoes set principal = true where versao = '3.17.5';
