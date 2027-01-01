-- 0047: Portal Nacional: rotina mensal em mais de um dia e aviso de nota que entra depois da primeira busca do mês fechado.
alter table nacional.acesso add column if not exists dias_mes integer[];
update nacional.acesso set dias_mes = array[dia_mes] where dias_mes is null;
alter table nacional.acesso alter column dias_mes set default '{1}', alter column dias_mes set not null;

-- Próxima busca entre vários dias. Nome próprio (sem sobrecarga) para a versão anterior da função continuar funcionando durante a publicação.
create or replace function nacional.proxima_agenda_dias(hora time, referencia timestamptz, frequencia text, dias integer[], inicio date)
returns timestamptz language sql stable set search_path = pg_catalog as $$
  select min(nacional.proxima_agenda(hora, referencia, frequencia, d, inicio)) from unnest(dias) as x(d)
$$;
revoke all on function nacional.proxima_agenda_dias(time, timestamptz, text, integer[], date) from public;

-- Quando o documento entrou no painel. Os que já estavam ficam vazios: não são novidade.
alter table nacional.documentos add column if not exists entrou_em timestamptz;
alter table nacional.documentos alter column entrou_em set default now();

-- fechada_em: primeira busca concluída depois que o mês acabou. O que entrar depois dela é novidade.
alter table nacional.consultas add column if not exists fechada_em timestamptz;
alter table nacional.consultas add column if not exists avisado_em timestamptz;
update nacional.consultas set fechada_em = concluida_em
 where fechada_em is null and to_char(concluida_em at time zone 'America/Sao_Paulo', 'YYYY-MM') > competence;

-- Mês da nota no alerta, para o botão "Ver notas" abrir no mês certo.
alter table public.alertas add column if not exists competencia text;
