-- 0038 (30/11/2026): campo "A partir de" na rotina automática.
-- A rotina só roda a partir dessa data. Antes ela recuperava na hora o mês já passado
-- (rotina mensal dia 1 salva em 30/11 baixou outubro no mesmo dia).
alter table public.rotinas add column if not exists inicia_em date;

create or replace function public.extensao_agendar(p_pc uuid)
returns int language plpgsql security definer set search_path = public as $$
declare
  r record; n int := 0;
  agora timestamp := now() at time zone 'America/Sao_Paulo';
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  ultimo int; inicio timestamptz; comp date;
begin
  if auth.uid() is null then return 0; end if;
  for r in select ro.* from rotinas ro join escritorios e on e.id = ro.escritorio_id
            where ro.ativa and e.pc_padrao = p_pc loop
    -- 0038: "A partir de": antes dessa data a rotina não roda (nem recupera mês perdido).
    if r.inicia_em is not null and hoje < r.inicia_em then continue; end if;
    if r.frequencia = 'mensal' then
      ultimo := extract(day from (date_trunc('month', hoje) + interval '1 month - 1 day'))::int;
      if extract(day from hoje)::int < least(r.dia_mes, ultimo) then continue; end if;
      if extract(day from hoje)::int = least(r.dia_mes, ultimo) and agora::time < r.horario then continue; end if;
      inicio := date_trunc('month', hoje)::timestamp at time zone 'America/Sao_Paulo';
      -- o dia marcado deste mês ficou antes do "A partir de": espera o próximo mês
      if r.inicia_em is not null and (date_trunc('month', hoje)::date + (least(r.dia_mes, ultimo) - 1)) < r.inicia_em then continue; end if;
    else
      if not (extract(dow from hoje)::int = any(r.dias_semana)) or agora::time < r.horario then continue; end if;
      inicio := hoje::timestamp at time zone 'America/Sao_Paulo';
    end if;
    if exists (select 1 from execucoes x where x.escritorio_id = r.escritorio_id
                and x.origem = 'agendada' and x.solicitada_em >= inicio) then continue; end if;
    comp := case when r.periodo = 'mes_atual' then date_trunc('month', hoje)::date
                 else (date_trunc('month', hoje) - interval '1 month')::date end;
    insert into execucoes (escritorio_id, origem, status, pc_id, competencia)
    values (r.escritorio_id, 'agendada', 'aguardando_pc', p_pc, to_char(comp, 'YYYY-MM-DD'));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.extensao_agendar(uuid) from public, anon;
grant execute on function public.extensao_agendar(uuid) to authenticated;
