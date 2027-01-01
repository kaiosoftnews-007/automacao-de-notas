-- Extensão 3.15.0 vira a versão principal.
insert into public.extensao_versoes (versao, descricao, publicada_em, ref, principal)
values ('3.15.0', 'Sefaz GO: as notas vão para o site (Google Drive ou baixar em qualquer computador), sem passar por Downloads. Se der erro, para e continua da empresa que parou', '2027-01-01', 'main', false)
on conflict (versao) do update set ref = excluded.ref, descricao = excluded.descricao;
update public.extensao_versoes set principal = false where principal and versao <> '3.15.0';
update public.extensao_versoes set principal = true where versao = '3.15.0';
