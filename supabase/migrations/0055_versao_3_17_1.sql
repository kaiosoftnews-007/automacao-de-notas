-- Extensão 3.17.1 vira a versão principal.
insert into public.extensao_versoes (versao, descricao, publicada_em, ref, principal)
values ('3.17.1', 'DF com certificado próprio: mostra na Situação a troca do certificado e o motivo se falhar; começa mais rápido', '2027-01-01', 'main', false)
on conflict (versao) do update set ref = excluded.ref, descricao = excluded.descricao;
update public.extensao_versoes set principal = false where principal and versao <> '3.17.1';
update public.extensao_versoes set principal = true where versao = '3.17.1';
