-- 0044: empresas que pararam em "Identificação inválida no lote" (chave da NFS-e com letras, desde 07/12/2026) voltam para a fila.
-- Espera 3 minutos para a função corrigida já estar publicada.
update nacional.empresas
   set status = 'na_fila', mensagem = null, consultar_apos = null, proxima_busca = now() + interval '3 minutes'
 where ativa and status = 'erro' and mensagem like '%Identificação inválida%';
