-- Contadores por empresa (17/11/2026).
-- Alguns escritórios têm um contador diferente para cada empresa: o download na Sefaz tem que entrar
-- com o CPF/senha do contador responsável por aquela empresa.
--   • contadores: vários por escritório, senha no Vault (igual ao login do escritório).
--   • empresas.contador_id: em branco = usa o login do escritório (Acesso à Sefaz), como antes.
--   • extensao_obter_credencial ganha p_contador (opcional): extensões antigas continuam funcionando.
-- E cadastra o escritório RM CONTABILIDADE com os contadores e as empresas da planilha CONTROLE FISCAL RANGEL.

create table if not exists public.contadores (
  id uuid primary key default gen_random_uuid(),
  escritorio_id uuid not null references public.escritorios(id) on delete cascade,
  nome text not null,
  cpf text,
  senha_secret_id uuid,
  situacao text not null default 'nao_testado' check (situacao in ('nao_testado','ok','recusada','erro')),
  ultimo_teste timestamptz,
  alterada_em timestamptz,
  alterada_por uuid references auth.users(id),
  criado_em timestamptz not null default now(),
  unique (escritorio_id, nome)
);
alter table public.contadores enable row level security;
drop policy if exists cont_ler on public.contadores;
create policy cont_ler on public.contadores for select to authenticated using (public.pode_ver(escritorio_id));
drop policy if exists cont_excluir on public.contadores;
create policy cont_excluir on public.contadores for delete to authenticated using (public.pode_ver(escritorio_id));
-- inclusão e alteração só pela função salvar_contador (a senha vai para o Vault)

-- Apaga a senha do Vault ao excluir (mesma função da 0002; recriada aqui porque não existe em produção).
create or replace function public.apagar_senha_vault() returns trigger
language plpgsql security definer set search_path = public, vault as $$
begin
  if old.senha_secret_id is not null then
    delete from vault.secrets where id = old.senha_secret_id;
  end if;
  return old;
end $$;

drop trigger if exists ao_excluir_contador on public.contadores;
create trigger ao_excluir_contador after delete on public.contadores
  for each row execute function public.apagar_senha_vault();

alter table public.empresas add column if not exists contador_id uuid references public.contadores(id) on delete set null;
create index if not exists empresas_contador on public.empresas (contador_id);

-- Inclui (p_id nulo) ou altera um contador. Senha em branco = mantém a atual.
create or replace function public.salvar_contador(p_escritorio uuid, p_id uuid, p_nome text, p_cpf text, p_senha text default null)
returns uuid language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid := p_id; v_secret uuid; v_cpf text := nullif(regexp_replace(coalesce(p_cpf,''), '\D', '', 'g'), '');
begin
  if not public.pode_ver(p_escritorio) then raise exception 'sem permissão'; end if;
  if coalesce(trim(p_nome), '') = '' then raise exception 'informe o nome do contador'; end if;
  if v_id is null then
    insert into contadores (escritorio_id, nome) values (p_escritorio, trim(p_nome)) returning id into v_id;
  elsif not exists (select 1 from contadores where id = v_id and escritorio_id = p_escritorio) then
    raise exception 'contador não encontrado';
  end if;
  select senha_secret_id into v_secret from contadores where id = v_id;
  if p_senha is not null and p_senha <> '' then
    if v_secret is null then v_secret := vault.create_secret(p_senha, 'sefaz_contador_' || v_id::text, 'Senha Sefaz-GO de contador');
    else perform vault.update_secret(v_secret, p_senha); end if;
  end if;
  update contadores
     set nome = trim(p_nome), cpf = v_cpf, senha_secret_id = v_secret,
         situacao = case when (p_senha is not null and p_senha <> '') or cpf is distinct from v_cpf then 'nao_testado' else situacao end,
         alterada_em = now(), alterada_por = auth.uid()
   where id = v_id;
  return v_id;
end $$;
revoke all on function public.salvar_contador(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.salvar_contador(uuid, uuid, text, text, text) to authenticated;

-- Login da Sefaz para a extensão: do contador da empresa (p_contador) ou, sem contador, o do escritório.
drop function if exists public.extensao_obter_credencial(uuid);
create or replace function public.extensao_obter_credencial(p_escritorio uuid, p_contador uuid default null)
returns table (cpf text, senha text) language sql stable security definer set search_path = public, vault as $$
  select c.cpf, s.decrypted_secret
    from contadores c join vault.decrypted_secrets s on s.id = c.senha_secret_id
   where p_contador is not null and c.id = p_contador and c.escritorio_id = p_escritorio and c.cpf is not null and public.pode_ver(p_escritorio)
  union all
  select c.cpf, s.decrypted_secret
    from credenciais_sefaz c join vault.decrypted_secrets s on s.id = c.senha_secret_id
   where p_contador is null and c.escritorio_id = p_escritorio and public.pode_ver(p_escritorio);
$$;
revoke all on function public.extensao_obter_credencial(uuid, uuid) from public, anon;
grant execute on function public.extensao_obter_credencial(uuid, uuid) to authenticated;

-- A extensão avisa quando a Sefaz recusou o CPF/senha de um contador (aparece em Acesso à Sefaz).
create or replace function public.extensao_contador_recusado(p_contador uuid)
returns void language sql security definer set search_path = public as $$
  update contadores set situacao = 'recusada', ultimo_teste = now()
   where id = p_contador and public.pode_ver(escritorio_id);
$$;
revoke all on function public.extensao_contador_recusado(uuid) from public, anon;
grant execute on function public.extensao_contador_recusado(uuid) to authenticated;

-- "Funcionando": download concluído marca o login usado (do contador da empresa ou do escritório).
create or replace function public.login_sefaz_funcionou() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_cont uuid;
begin
  if new.status in ('concluido','sem_notas') then
    select contador_id into v_cont from empresas where id = new.empresa_id;
    if v_cont is null then
      update credenciais_sefaz set situacao = 'ok', ultimo_teste = now() where escritorio_id = new.escritorio_id;
    else
      update contadores set situacao = 'ok', ultimo_teste = now() where id = v_cont;
    end if;
  end if;
  return new;
end $$;

-- ================= Cadastro de um escritório cliente =================
-- Aqui havia a carga das empresas de um escritório cliente (razão social, CNPJ, IE e contador).
-- Ela já foi aplicada no banco em 17/11/2026 e saiu do repositório para não expor dados de clientes.
