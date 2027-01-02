import { Buffer } from 'node:buffer';
import { CHAVE, consultarAdn, cnpjAdn, temCnpjAdn, lerDocumentoAdnTolerante, dadosNotaAdn, ErroAdn } from './adn.mjs';
import { abrirA1, criarTransporte, validadeDoPem } from './certificado.mjs';

const COMP = /^20\d\d-(0[1-9]|1[0-2])$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cnpjSql = "upper(regexp_replace(coalesce(c.cnpj, ''), '[.[:space:]/-]', '', 'g'))";
const mesBrasil = "(now() at time zone 'America/Sao_Paulo')";
const cancelamentoDaNota = `ev.company_id = x.company_id and ev.cnpj = x.cnpj and ev.chave = x.chave
  and ev.evento and nacional.eh_cancelamento(ev.chave, ev.xml)`;
const notaCancelada = `exists (select 1 from nacional.documentos ev where ${cancelamentoDaNota})`;
// Cancelamento em análise fiscal: o último evento entre 101103 (solicitado), 105104 (deferido) e 105105 (indeferido)
// é o 101103. Nota já cancelada não conta.
const codigoAnalise = `nacional.codigo_evento(ev.chave, ev.xml)`;
const notaEmAnalise = `(not ${notaCancelada} and coalesce((select ${codigoAnalise} from nacional.documentos ev
  where ev.company_id = x.company_id and ev.cnpj = x.cnpj and ev.chave = x.chave and ev.evento
    and ${codigoAnalise} in ('101103', '105104', '105105') order by ev.nsu desc limit 1) = '101103', false))`;
// Tem certificado para usar? O da empresa ou o do escritório, conforme o tipo de acesso.
const temCertificado = `case when n.acesso = 'proprio' then n.a1_cifrado is not null
  else exists (select 1 from nacional.acesso x where x.office_id = n.office_id and x.a1_cifrado is not null) end`;
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const INTERVALOS_REDE = [2, 5, 15, 30, 60];
export function criarNfse({ q, tx, exigir, cifrar, decifrar, moduloLiberado, montarZip, zipResposta, pastaEmpresa, mmaaaa, aoTerminar, consultar = consultarAdn }) {
  const conf = async (office) => (await q(`select a1_cifrado is not null as tem_a1, a1_validade, diaria, frequencia, dia_mes, dias_mes, inicia_em::text as inicia_em, to_char(hora_rotina, 'HH24:MI') as horario,
    case when diaria then array(select p from (select nacional.proxima_agenda_dias(hora_rotina, now(), frequencia, dias_mes, inicia_em) as p) a
      union select nacional.proxima_agenda_dias(hora_rotina, nacional.proxima_agenda_dias(hora_rotina, now(), frequencia, dias_mes, inicia_em), frequencia, dias_mes, inicia_em) order by 1) end as proximas
    from nacional.acesso where office_id = $1`, [office])).rows[0];
  const competencia = (d) => {
    exigir(COMP.test(d.competencia ?? ''), 'Competência inválida.');
    return d.competencia;
  };

  function lerA1(d) {
    exigir(typeof d.pfx === 'string' && d.pfx.length <= 350_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(d.pfx)
      && typeof d.senha === 'string' && d.senha.length <= 256, 'Arquivo A1 ou senha inválidos.');
    let a1;
    try { a1 = abrirA1(d.pfx, d.senha); } catch (e) { exigir(false, e.message); }
    // Guarda só a chave e o certificado; a senha do arquivo não é guardada.
    return { cnpj: a1.cnpj, validade: a1.validade, cifra: cifrar(JSON.stringify({ key: a1.key, cert: a1.cert })) };
  }

  /** Certificado do escritório cadastrado antes de o vencimento ser guardado: lê uma vez. */
  async function completarValidade(office, config) {
    if (!config?.tem_a1 || config.a1_validade) return;
    try {
      const { rows: [a] } = await q('select a1_cifrado from nacional.acesso where office_id = $1', [office]);
      config.a1_validade = validadeDoPem(JSON.parse(decifrar(a.a1_cifrado)).cert);
      await q('update nacional.acesso set a1_validade = $2 where office_id = $1 and a1_cifrado = $3', [office, config.a1_validade, a.a1_cifrado]);
    } catch (e) { console.warn('vencimento do certificado não lido:', e.message); }
  }

  async function painel(office, d) {
    const comp = competencia(d);
    const [config, empresas] = await Promise.all([
      conf(office),
      q(`select c.id, c.razao_social as nome, c.codigo as codigo, c.cnpj, c.pasta,
        coalesce(n.ativa, false) as ativa, coalesce(n.acesso, 'procuracao') as acesso, n.a1_cifrado is not null as tem_a1, n.a1_validade, n.status, n.mensagem, n.ultima_busca,
        -- Pedida menos de 1 hora depois da última consulta: espera até esta hora.
        case when n.status = 'na_fila' and n.proxima_busca > now() + interval '90 seconds' then n.proxima_busca end as espera_ate,
        coalesce(n.proxima_busca is not null and n.status in ('na_fila', 'sincronizando'), false) as pendente,
        s.concluida_em, s.fechada_em,
        coalesce(t.novas_tomadas, 0) as novas_tomadas, coalesce(t.novas_prestadas, 0) as novas_prestadas, coalesce(t.novas_valor, 0)::float8 as novas_valor,
        coalesce(t.canceladas_depois, 0) as canceladas_depois, t.novas_em,
        coalesce(t.servicos, 0) as servicos, coalesce(t.tomadas, 0) as tomadas, coalesce(t.prestadas, 0) as prestadas,
        coalesce(t.tomadas_canceladas, 0) as tomadas_canceladas,
        coalesce(t.prestadas_canceladas, 0) as prestadas_canceladas,
        coalesce(t.tomadas_em_analise, 0) as tomadas_em_analise,
        coalesce(t.prestadas_em_analise, 0) as prestadas_em_analise,
        coalesce(t.tomadas_com_retencao, 0) as tomadas_com_retencao,
        coalesce(t.ret_tomadas, 0)::float8 as ret_tomadas, coalesce(t.ret_prestadas, 0)::float8 as ret_prestadas,
        coalesce(t.ret_total, 0)::float8 as ret_total, coalesce(t.ret_iss, 0)::float8 as ret_iss,
        coalesce(t.ret_inss, 0)::float8 as ret_inss, coalesce(t.ret_irrf, 0)::float8 as ret_irrf,
        coalesce(t.ret_csll, 0)::float8 as ret_csll
        from public.empresas c
        left join nacional.empresas n on n.company_id = c.id and n.office_id = c.escritorio_id and n.cnpj = ${cnpjSql}
        left join nacional.consultas s on s.company_id = n.company_id and s.cnpj = n.cnpj and s.competence = $2
        left join lateral (
          select count(*)::int as servicos, count(*) filter (where tomada)::int as tomadas,
            count(*) filter (where prestada)::int as prestadas,
            count(*) filter (where tomada and cancelada)::int as tomadas_canceladas,
            count(*) filter (where prestada and cancelada)::int as prestadas_canceladas,
            count(*) filter (where tomada and em_analise)::int as tomadas_em_analise,
            count(*) filter (where prestada and em_analise)::int as prestadas_em_analise,
            -- Retenções das notas que valem, tomadas e prestadas (canceladas ficam de fora).
            count(*) filter (where tomada and not cancelada and ret_total > 0)::int as tomadas_com_retencao,
            sum(ret_total) filter (where not cancelada) as ret_total,
            sum(ret_total) filter (where tomada and not cancelada) as ret_tomadas, sum(ret_total) filter (where prestada and not cancelada) as ret_prestadas,
            sum(ret_iss) filter (where not cancelada) as ret_iss,
            sum(ret_inss) filter (where not cancelada) as ret_inss,
            sum(ret_irrf) filter (where not cancelada) as ret_irrf,
            sum(ret_csll) filter (where not cancelada) as ret_csll,
            -- Novidade: entrou (ou foi cancelada) depois da primeira busca feita com o mês já fechado.
            count(*) filter (where nova and tomada)::int as novas_tomadas, count(*) filter (where nova and prestada)::int as novas_prestadas,
            sum(valor) filter (where nova and (tomada or prestada)) as novas_valor,
            count(*) filter (where not nova and cancelada_em > s.fechada_em and (tomada or prestada))::int as canceladas_depois,
            greatest(max(entrou_em) filter (where nova), max(cancelada_em) filter (where cancelada_em > s.fechada_em)) as novas_em
          from (
            select x.tomada, x.prestada, x.entrou_em, coalesce(x.entrou_em > s.fechada_em, false) as nova, (x.resumo->>'valor')::numeric as valor,
              case when s.fechada_em is not null then (select min(ev.entrou_em) from nacional.documentos ev where ${cancelamentoDaNota}) end as cancelada_em,
              ${notaCancelada} as cancelada, ${notaEmAnalise} as em_analise,
              coalesce((x.retencoes->>'total')::bigint, 0) as ret_total, coalesce((x.retencoes->>'iss')::bigint, 0) as ret_iss,
              coalesce((x.retencoes->>'inss')::bigint, 0) as ret_inss, coalesce((x.retencoes->>'irrf')::bigint, 0) as ret_irrf,
              coalesce((x.retencoes->>'csll')::bigint, 0) as ret_csll
            from nacional.documentos x
            where x.company_id = n.company_id and x.cnpj = n.cnpj and x.competence = $2 and not x.evento
          ) notas
        ) t on true
        where c.escritorio_id = $1 and c.ativa order by c.razao_social`, [office, comp]),
    ]);
    await completarValidade(office, config);
    return { tem_a1: Boolean(config?.tem_a1), a1_validade: config?.a1_validade ?? null, diaria: Boolean(config?.diaria), frequencia: config?.frequencia ?? 'mensal', dia_mes: config?.dia_mes ?? 1, dias_mes: config?.dias_mes ?? [1], proximas: config?.proximas ?? [], inicia_em: config?.inicia_em ?? null, horario: config?.horario ?? null, empresas: empresas.rows.map((e) => ({ ...e, apta: temCnpjAdn(e.cnpj) })) };
  }

  async function configurar(office, d) {
    exigir(d.diaria === undefined || typeof d.diaria === 'boolean', 'Informe se a captura diária deve ficar ativa.');
    exigir(d.horario === undefined || typeof d.horario === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(d.horario), 'Horário da rotina inválido.');
    exigir(d.frequencia === undefined || ['mensal','semanal','diaria'].includes(d.frequencia), 'Frequência inválida.');
    exigir(d.dia_mes === undefined || Number.isInteger(d.dia_mes) && d.dia_mes >= 1 && d.dia_mes <= 31, 'Dia inválido.');
    exigir(d.dias_mes === undefined || Array.isArray(d.dias_mes) && d.dias_mes.length >= 1 && d.dias_mes.length <= 10 && d.dias_mes.every((x) => Number.isInteger(x) && x >= 1 && x <= 31), 'Dias do mês inválidos.');
    exigir(d.inicia_em === undefined || d.inicia_em === null || /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d.inicia_em), 'Data inicial inválida.');
    const novo = d.pfx === undefined ? null : lerA1(d);
    const cifra = novo?.cifra ?? null;
    const remover = d.remover === true;
    await tx(async (c) => {
      await c.query('insert into nacional.acesso (office_id) values ($1) on conflict do nothing', [office]);
      const { rows: [atual] } = await c.query("select a1_cifrado is not null as tem_a1, diaria, frequencia, dia_mes, dias_mes, inicia_em::text as inicia_em, to_char(hora_rotina, 'HH24:MI') as horario from nacional.acesso where office_id = $1 for update", [office]);
      const { rows: proprios } = await c.query("select 1 from nacional.empresas where office_id = $1 and ativa and acesso = 'proprio' and a1_cifrado is not null limit 1", [office]);
      const diaria = (d.diaria ?? atual.diaria) && !(remover && !proprios.length);
      const horario = d.horario ?? atual.horario ?? '08:00';
      const frequencia = d.frequencia ?? atual.frequencia;
      const dias = [...new Set(d.dias_mes ?? (d.dia_mes === undefined ? atual.dias_mes : [d.dia_mes]))].sort((a, b) => a - b);
      const inicio = d.inicia_em === undefined ? atual.inicia_em : d.inicia_em;
      exigir(!diaria || cifra || atual.tem_a1 || proprios.length, 'Cadastre um certificado A1 antes de ativar a rotina.');
      await c.query(`update nacional.acesso
        set a1_cifrado = case when $4 then null else coalesce($2, a1_cifrado) end, diaria = $3, hora_rotina = $5::time, frequencia = $6, dias_mes = $7::int[], dia_mes = ($7::int[])[1], inicia_em = $8::date,
          a1_validade = case when $4 then null when $2::text is null then a1_validade else $9::timestamptz end,
          a1_aviso = case when $4 or $2::text is not null then 0 else a1_aviso end
        where office_id = $1`, [office, cifra, diaria, remover, horario, frequencia, dias, inicio, novo?.validade ?? null]);
      if (remover) {
        await c.query(`update nacional.empresas set proxima_busca = null, status = 'certificado', mensagem = 'Certificado do escritório removido.'
          where office_id = $1 and acesso = 'procuracao'`, [office]);
      }
      if (atual.diaria && !diaria) {
        await c.query(`update nacional.empresas set proxima_busca = null
          where office_id = $1 and status in ('ok', 'nao_consultada', 'procuracao', 'certificado', 'cnpj')`, [office]);
      }
      if (remover || cifra) {
        await c.query(`update nacional.empresas set falhas_rede = 0
          where office_id = $1 and falhas_rede > 0 and acesso = 'procuracao'`, [office]);
      }
      if (!remover && cifra) {
        await c.query(`update nacional.empresas
          set consultar_apos = null, proxima_busca = null, status = 'nao_consultada', mensagem = null
          where office_id = $1 and status = 'certificado' and acesso = 'procuracao'`, [office]);
      }
      if (diaria && (!atual.diaria || horario !== atual.horario || frequencia !== atual.frequencia || dias.join() !== atual.dias_mes.join() || inicio !== atual.inicia_em || cifra)) {
        await c.query(`update nacional.empresas
          set proxima_busca = greatest(nacional.proxima_agenda_dias($2::time, now(), $3, $4::int[], $5::date), consultar_apos)
          where office_id = $1 and ativa and status not in ('na_fila', 'sincronizando')`, [office, horario, frequencia, dias, inicio]);
      }
    });
    return { ok: true };
  }

  async function empresa(office, d) {
    if (d.todas === true) {
      const r = await q(`insert into nacional.empresas as n (office_id, company_id, cnpj, ativa, proxima_busca)
        select c.escritorio_id, c.id, ${cnpjSql}, true,
          case when a.diaria then nacional.proxima_agenda_dias(a.hora_rotina, now(), a.frequencia, a.dias_mes, a.inicia_em) end
        from public.empresas c left join nacional.acesso a on a.office_id = c.escritorio_id
        where c.escritorio_id = $1 and c.ativa and ${cnpjSql} ~ '^[0-9A-Z]{12}[0-9]{2}$'
        on conflict (company_id) do update set ativa = true, proxima_busca = coalesce(n.proxima_busca, excluded.proxima_busca)
        where n.office_id = $1 and n.cnpj = excluded.cnpj and not n.ativa`, [office]);
      return { ok: true, novos: r.rowCount };
    }
    exigir(UUID.test(d.empresa ?? '') && typeof d.ativa === 'boolean', 'Empresa inválida.');
    const e = (await q('select cnpj from public.empresas where escritorio_id = $1 and id = $2 and ativa', [office, d.empresa])).rows[0];
    exigir(e && (!d.ativa || temCnpjAdn(e.cnpj)), 'A empresa precisa ter um CNPJ cadastrado.');
    const r = await q(`insert into nacional.empresas as n (office_id, company_id, cnpj, ativa, proxima_busca)
      values ($1, $2, $3, $4, case when $4 then (select nacional.proxima_agenda_dias(hora_rotina, now(), frequencia, dias_mes, inicia_em)
        from nacional.acesso where office_id = $1 and diaria) end)
      on conflict (company_id) do update set cnpj = excluded.cnpj, ativa = excluded.ativa,
        ultimo_nsu = case when n.cnpj = excluded.cnpj then n.ultimo_nsu else 0 end,
        falhas_rede = case when n.cnpj = excluded.cnpj then n.falhas_rede else 0 end,
        a1_cifrado = case when n.cnpj = excluded.cnpj then n.a1_cifrado end,
        a1_validade = case when n.cnpj = excluded.cnpj then n.a1_validade end,
        status = case when n.cnpj = excluded.cnpj then n.status else 'nao_consultada' end,
        mensagem = case when n.cnpj = excluded.cnpj then n.mensagem end,
        ultima_busca = case when n.cnpj = excluded.cnpj then n.ultima_busca end,
        consultar_apos = case when n.cnpj = excluded.cnpj then n.consultar_apos end,
        competencia_busca = case when n.cnpj = excluded.cnpj and excluded.ativa then n.competencia_busca end,
        proxima_busca = case when excluded.ativa then coalesce(excluded.proxima_busca, n.proxima_busca) end
      where n.office_id = $1`, [office, d.empresa, cnpjAdn(e.cnpj), d.ativa]);
    exigir(r.rowCount, 'A empresa não está disponível para este escritório.', 409);
    return { ok: true };
  }

  /** Tipo de acesso da empresa: 'procuracao' (A1 do escritório) ou 'proprio' (A1 da empresa). conferir: só valida o arquivo. */
  async function acesso(office, d) {
    exigir(UUID.test(d.empresa ?? '') && ['procuracao', 'proprio'].includes(d.acesso), 'Tipo de acesso inválido.');
    const e = (await q('select cnpj from public.empresas where escritorio_id = $1 and id = $2 and ativa', [office, d.empresa])).rows[0];
    exigir(e && temCnpjAdn(e.cnpj), 'A empresa precisa ter um CNPJ cadastrado.');
    const cnpj = cnpjAdn(e.cnpj);
    let novo = null;
    if (d.acesso === 'proprio' && d.pfx !== undefined) {
      novo = lerA1(d);
      exigir(novo.cnpj, 'Este certificado não é de empresa (e-CNPJ). Use o A1 da própria empresa.');
      // A matriz e as filiais têm o mesmo começo de CNPJ (8 primeiros).
      exigir(novo.cnpj.slice(0, 8) === cnpj.slice(0, 8), `Este certificado é de outro CNPJ (${novo.cnpj}). Confira a empresa.`);
    }
    if (d.conferir === true) return { ok: true, validade: novo?.validade ?? null };
    await empresa(office, { empresa: d.empresa, ativa: true });
    await q(`update nacional.empresas n set acesso = $3,
        a1_cifrado = case when $3 = 'proprio' then coalesce($4, a1_cifrado) end,
        a1_validade = case when $3 = 'proprio' then case when $4::text is null then a1_validade else $5::timestamptz end end,
        a1_aviso = case when $4::text is null and $3 = 'proprio' then a1_aviso else 0 end,
        falhas_rede = 0, consultar_apos = null, mensagem = null,
        status = case when status in ('na_fila', 'sincronizando') then status else 'nao_consultada' end
      where office_id = $1 and company_id = $2`, [office, d.empresa, d.acesso, novo?.cifra ?? null, novo?.validade ?? null]);
    return { ok: true, validade: novo?.validade ?? null };
  }

  async function enfileirar(office, d) {
    const comp = d.competencia === undefined ? null : competencia(d);
    exigir(d.empresas === null || (Array.isArray(d.empresas) && d.empresas.length <= 1000 && d.empresas.every((id) => UUID.test(id))), 'Seleção de empresas inválida.');
    const r = await q(`update nacional.empresas n set
      proxima_busca = greatest(now(), consultar_apos), status = 'na_fila', mensagem = null, competencia_busca = $3
      from public.empresas c
      where n.office_id = $1 and n.ativa and c.id = n.company_id and c.escritorio_id = n.office_id and c.ativa
        and n.cnpj = ${cnpjSql} and ($2::uuid[] is null or n.company_id = any($2))
        and n.status not in ('na_fila', 'sincronizando') and ${temCertificado}
        and ($3::text is null or $3 <= to_char(${mesBrasil}, 'YYYY-MM'))
      returning case when n.proxima_busca > now() + interval '90 seconds' then n.proxima_busca end as ate`, [office, d.empresas, comp]);
    if (!r.rowCount) {
      const { rows } = await q(`select 1 from nacional.empresas n where office_id = $1 and ativa and ($2::uuid[] is null or company_id = any($2)) and ${temCertificado} limit 1`, [office, d.empresas]);
      exigir(rows.length, 'Cadastre o certificado A1 antes de buscar.');
    }
    const esperas = r.rows.map((x) => x.ate).filter(Boolean).sort((a, b) => a - b);
    return { novos: r.rowCount, esperam: esperas.length, ate: esperas.at(-1) ?? null };
  }

  async function executar() {
    const candidatas = (await q(`select n.company_id, n.office_id
      from nacional.empresas n join public.empresas c on c.id = n.company_id and c.escritorio_id = n.office_id
      where n.ativa and c.ativa and n.cnpj = ${cnpjSql} and n.proxima_busca <= now()
        -- Primeiro as empresas por procuração; as de certificado próprio esperam as do mesmo escritório terminarem.
        and (n.acesso = 'procuracao' or not exists (select 1 from nacional.empresas p
          join public.empresas pc on pc.id = p.company_id and pc.ativa and pc.escritorio_id = p.office_id
          where p.office_id = n.office_id and p.ativa and p.acesso = 'procuracao'
            and p.status in ('na_fila', 'sincronizando') and p.proxima_busca <= now() + interval '10 seconds'))
      order by n.acesso = 'proprio', n.proxima_busca limit 6`)).rows;

    if (!candidatas.length) return 0;
    const conexoes = new Map();
    try {
      await executarLote(candidatas, conexoes);
    } finally {
      for (const { transporte } of conexoes.values()) transporte.fechar();
    }
    return candidatas.length;
  }

  /** Alerta quando entra (ou é cancelada) nota de um mês que já tinha sido buscado depois de fechado. Um por empresa e mês. */
  async function avisarNovidades(c, id, cnpj, office) {
    const { rows } = await c.query(`select x.competence, x.tomada, x.prestada, x.resumo, x.entrou_em > s.desde as nova
      from (select *, greatest(fechada_em, avisado_em) as desde from nacional.consultas where company_id = $1 and cnpj = $2 and fechada_em is not null) s
      join nacional.documentos x on x.company_id = s.company_id and x.cnpj = s.cnpj and x.competence = s.competence and not x.evento and (x.tomada or x.prestada)
      where x.entrou_em > s.desde
        or (select min(ev.entrou_em) from nacional.documentos ev where ${cancelamentoDaNota}) > s.desde
      order by x.competence, x.nsu`, [id, cnpj]);
    const reais = (v) => `R$ ${(v / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`, nomeMes = (m) => `${MESES[+m.slice(5) - 1]}/${m.slice(0, 4)}`;
    const qtd = (n, um, varios) => n ? `${n} ${n === 1 ? um : varios}` : '';
    for (const mes of new Set(rows.map((x) => x.competence))) {
      const doMes = rows.filter((x) => x.competence === mes), novas = doMes.filter((x) => x.nova), cancel = doMes.filter((x) => !x.nova);
      const avisar = (titulo, detalhe) => c.query(`insert into public.alertas (escritorio_id, empresa_id, tipo, titulo, detalhe, acao, competencia) values ($1, $2, 'mudanca', $3, $4, 'ver_notas', $5)`, [office, id, titulo, detalhe, mes]);
      if (novas.length) {
        await avisar(`Entrou nota nova de ${nomeMes(mes)} depois da primeira busca`, `${[qtd(novas.filter((x) => x.tomada).length, 'tomada', 'tomadas'), qtd(novas.filter((x) => x.prestada).length, 'prestada', 'prestadas')].filter(Boolean).join(' e ')}, ${reais(novas.reduce((t, x) => t + (x.resumo?.valor ?? 0), 0))}. Confira a apuração e baixe as notas de novo.`);
      }
      if (cancel.length) {
        await avisar(`Nota de ${nomeMes(mes)} cancelada depois da primeira busca`, `${cancel.slice(0, 5).map((x) => `${x.prestada ? 'prestada' : 'tomada'} nº ${x.resumo?.numero ?? '?'}, ${reais(x.resumo?.valor ?? 0)}`).join('; ')}${cancel.length > 5 ? ` e mais ${cancel.length - 5}` : ''}. Confira a apuração.`);
      }
    }
    await c.query('update nacional.consultas set avisado_em = now() where company_id = $1 and cnpj = $2 and fechada_em is not null', [id, cnpj]);
  }

  async function executarLote(candidatas, conexoes) {
    for (const { company_id: id, office_id: office } of candidatas) {
      if (!(await moduloLiberado(office))) {
        await q("update nacional.empresas set proxima_busca = now() + interval '1 day' where company_id = $1 and office_id = $2 and proxima_busca <= now()", [id, office]);
        continue;
      }
      await tx(async (c) => {
        const { rows: [e] } = await c.query(`select n.*, case when n.acesso = 'proprio' then n.a1_cifrado else a.a1_cifrado end as cifra, coalesce(a.diaria, false) as diaria, a.hora_rotina, a.frequencia, a.dias_mes, a.inicia_em
          from nacional.empresas n join public.empresas c on c.id = n.company_id and c.escritorio_id = n.office_id
          left join nacional.acesso a on a.office_id = n.office_id
          where n.company_id = $1 and n.office_id = $2 and n.ativa and c.ativa and n.cnpj = ${cnpjSql}
            and n.proxima_busca <= now() for update of n skip locked`, [id, office]);
        if (!e) return;

        let documentos, cursor = BigInt(e.ultimo_nsu);
        try {
          const proprio = e.acesso === 'proprio', chave = proprio ? id : office;
          const anterior = conexoes.get(chave);
          if (!anterior || anterior.cifra !== e.cifra) {
            anterior?.transporte.fechar();
            conexoes.delete(chave);
            const segredo = decifrar(e.cifra);
            if (!segredo) throw new ErroAdn(proprio ? 'Cadastre o certificado A1 da empresa.' : 'Cadastre o certificado A1 do escritório.', 'certificado', 60);
            conexoes.set(chave, { cifra: e.cifra, transporte: criarTransporte(JSON.parse(segredo)) });
          }
          const { transporte } = conexoes.get(chave);
          const lote = await consultar({ cnpj: e.cnpj, nsu: e.ultimo_nsu }, transporte.requisitar);
          documentos = lote.map((item) => lerDocumentoAdnTolerante(item, e.cnpj));
          for (const doc of documentos) if (doc.erroLeitura) console.warn('NFS-e Nacional: nota ilegível guardada', JSON.stringify({ empresa: id, nsu: doc.nsu, chave: doc.chave, motivo: doc.erroLeitura }));
          for (const doc of documentos) if (BigInt(doc.nsu) > cursor) cursor = BigInt(doc.nsu);
          if (documentos.length && cursor === BigInt(e.ultimo_nsu)) throw new ErroAdn('O ADN devolveu um lote sem avanço do NSU.');
        } catch (err) {
          if (err?.code === 'procuracao' && e.acesso === 'proprio') err = new ErroAdn('O portal não aceitou este certificado para o CNPJ da empresa.', 'certificado', 60);
          if (!(err instanceof ErroAdn)) console.error('NFS-e Nacional: falha inesperada na busca', JSON.stringify({ empresa: id, nsu: e.ultimo_nsu, erro: String(err?.stack || err).slice(0, 2000) }));
          const motivo = String(err?.message || err || '').replace(/\s+/g, ' ').slice(0, 160);
          const falha = err instanceof ErroAdn ? err
            : new ErroAdn(`Não foi possível ler um XML do ADN${motivo ? ` (${motivo})` : ''}. O lote será retomado sem perder documentos.`);
          const falhasRede = falha.transitoria ? Math.min(e.falhas_rede + 1, INTERVALOS_REDE.length) : 0;
          const espera = falhasRede ? INTERVALOS_REDE[falhasRede - 1] : Math.min(falha.espera, 1440);
          const mensagem = falha.message + (falhasRede ? ` Nova tentativa automática em ${espera} min.` : '');
          await c.query(`update nacional.empresas set status = $2, mensagem = $3,
            ultima_busca = now(), consultar_apos = now() + make_interval(mins => $4::int), falhas_rede = $6,
            proxima_busca = case when $5 then now() + make_interval(mins => $4::int) end where company_id = $1`,
          [id, falha.code, mensagem, espera, e.diaria || !['procuracao', 'certificado', 'cnpj'].includes(falha.code), falhasRede]);
          return;
        }

        for (const doc of documentos) {
          if (doc.ignorar) continue;
          await c.query(`insert into nacional.documentos (company_id, cnpj, nsu, chave, competence, evento, tomada, prestada, xml, erro_leitura, retencoes, resumo)
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict do nothing`,
          [id, e.cnpj, doc.nsu, doc.chave, doc.competencia ?? null, doc.evento, doc.tomada ?? false, doc.prestada ?? false, doc.xml, doc.erroLeitura ?? null,
            doc.retencoes ? JSON.stringify(doc.retencoes) : null, doc.resumo ? JSON.stringify(doc.resumo) : null]);
        }
        if (!documentos.length) {
          await c.query(`insert into nacional.consultas (company_id, cnpj, competence, concluida_em, fechada_em)
            select $1, $2, meses.competence, now(), case when meses.competence < to_char(${mesBrasil}, 'YYYY-MM') then now() end
            from (select distinct competence from unnest(array[
              $3::text, to_char(${mesBrasil}, 'YYYY-MM'), to_char(${mesBrasil} - interval '1 month', 'YYYY-MM')
            ]) as m(competence)
              where competence <= to_char(${mesBrasil}, 'YYYY-MM')) meses
            on conflict (company_id, cnpj, competence) do update set concluida_em = excluded.concluida_em,
              fechada_em = coalesce(nacional.consultas.fechada_em, excluded.fechada_em)`, [id, e.cnpj, e.competencia_busca]);
          await avisarNovidades(c, id, e.cnpj, office);
          // Drive: manda o mês anterior e o mês pedido na busca (o mês atual ainda está incompleto).
          const { rows: [m] } = await c.query(`select to_char(${mesBrasil}, 'YYYY-MM') as atual, to_char(${mesBrasil} - interval '1 month', 'YYYY-MM') as anterior`);
          await aoTerminar(c, id, office, [...new Set([m.anterior, e.competencia_busca])].filter((x) => x && x < m.atual));
        }
        await c.query(`update nacional.empresas set ultimo_nsu = $2, ultima_busca = now(),
          status = case when $3 then 'sincronizando' else 'ok' end, falhas_rede = 0,
          mensagem = (select case count(*) when 0 then null when 1 then '1 nota do ADN não pôde ser lida e ficou fora das listas (NSU ' || min(nsu) || ': ' || min(erro_leitura) || ').'
            else count(*) || ' notas do ADN não puderam ser lidas e ficaram fora das listas (NSU ' || string_agg(nsu::text, ', ' order by nsu) || ').' end
            from nacional.documentos where company_id = $1 and erro_leitura is not null),
          competencia_busca = case when $3 then competencia_busca end,
          consultar_apos = case when not $3 then now() + interval '1 hour' end,
          proxima_busca = case when $3 then now() + interval '2 seconds' when $4 then nacional.proxima_agenda_dias($5::time, now(), $6, $7::int[], $8::date) end
          where company_id = $1`, [id, cursor.toString(), Boolean(documentos.length), e.diaria, e.hora_rotina, e.frequencia, e.dias_mes, e.inicia_em]);
      });
    }
  }

  const documentosDoEscritorio = `
    from nacional.documentos x
    join nacional.empresas n on n.company_id = x.company_id and n.cnpj = x.cnpj
    join public.empresas c on c.id = n.company_id and c.escritorio_id = n.office_id
    where c.escritorio_id = $1 and c.ativa and x.cnpj = ${cnpjSql} and not x.evento
      and x.competence = $2 and c.id = $3`;

  async function documentos(office, d) {
    const comp = competencia(d);
    exigir(UUID.test(d.empresa ?? '') && ['tomadas', 'prestadas'].includes(d.tipo), 'Empresa ou tipo de nota inválido.');
    const pagina = d.pagina ?? 0;
    exigir(Number.isSafeInteger(pagina) && pagina >= 0 && Number.isSafeInteger(pagina * 25), 'Página inválida.');
    const { rows } = await q(`select x.nsu::text, x.chave, x.xml, ${notaCancelada} as cancelada, ${notaEmAnalise} as em_analise ${documentosDoEscritorio}
      and case when $4 = 'tomadas' then x.tomada else x.prestada end
      order by x.nsu desc limit 26 offset $5`, [office, comp, d.empresa, d.tipo, pagina * 25]);
    return { notas: rows.slice(0, 25).map(({ nsu, chave, xml, cancelada, em_analise }) => {
      const { numero, emissao, retencoes } = dadosNotaAdn(Buffer.from(xml), '');
      return { nsu, chave, numero, emissao, cancelada, em_analise, retencoes };
    }), temMais: rows.length > 25 };
  }

  async function xml(office, d) {
    const comp = competencia(d);
    exigir(UUID.test(d.empresa ?? '') && CHAVE.test(d.chave ?? ''), 'Nota inválida.');
    const { rows: [nota] } = await q(`select x.xml ${documentosDoEscritorio}
      and x.chave = $4 and (x.tomada or x.prestada)`, [office, comp, d.empresa, d.chave]);
    exigir(nota, 'XML de NFS-e indisponível para esta empresa.', 404);
    return new Response(nota.xml, { headers: {
      'content-type': 'application/xml',
      'content-disposition': `attachment; filename="nfse-${d.chave}.xml"`,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    } });
  }

  /** Notas da competência, empresa por empresa, para o PDF. Notas antigas sem resumo são lidas aos poucos: a tela chama de novo enquanto "continuar". */
  async function relatorio(office, d) {
    const comp = competencia(d);
    const { rows: ler } = await q(`select x.company_id, x.cnpj, x.nsu, x.xml from nacional.documentos x
      join nacional.empresas n on n.company_id = x.company_id and n.cnpj = x.cnpj
      where n.office_id = $1 and x.competence = $2 and x.resumo is null and not x.evento and x.erro_leitura is null limit 400`, [office, comp]);
    if (ler.length) {
      const lidas = ler.map((x) => {
        let resumo = {};
        try { ({ resumo } = dadosNotaAdn(Buffer.from(x.xml), '')); } catch { /* sem leitura: fica vazio para não tentar sempre */ }
        return { company_id: x.company_id, cnpj: x.cnpj, nsu: x.nsu, resumo };
      });
      await q(`update nacional.documentos x set resumo = l.resumo
        from jsonb_to_recordset($1::jsonb) as l(company_id uuid, cnpj text, nsu bigint, resumo jsonb)
        where x.company_id = l.company_id and x.cnpj = l.cnpj and x.nsu = l.nsu`, [JSON.stringify(lidas)]);
      if (ler.length === 400) return { continuar: true };
    }
    const [empresas, notas] = await Promise.all([
      q(`select c.id, c.razao_social as nome, c.codigo, c.cnpj, c.uf, s.concluida_em,
          (select count(*)::int from nacional.documentos x where x.company_id = n.company_id and x.cnpj = n.cnpj and not x.evento and x.competence = $2) as recebidas,
          (select count(*)::int from nacional.documentos x where x.company_id = n.company_id and x.cnpj = n.cnpj and not x.evento and x.erro_leitura is not null) as ilegiveis
        from public.empresas c join nacional.empresas n on n.company_id = c.id and n.office_id = c.escritorio_id and n.cnpj = ${cnpjSql}
        left join nacional.consultas s on s.company_id = n.company_id and s.cnpj = n.cnpj and s.competence = $2
        where c.escritorio_id = $1 and c.ativa and n.ativa order by c.razao_social, c.id`, [office, comp]),
      q(`select x.company_id, x.tomada, x.prestada, x.resumo, x.retencoes, ${notaCancelada} as cancelada, ${notaEmAnalise} as em_analise
        from nacional.documentos x join nacional.empresas n on n.company_id = x.company_id and n.cnpj = x.cnpj
        where n.office_id = $1 and n.ativa and x.competence = $2 and not x.evento and (x.tomada or x.prestada)
        order by x.company_id, x.nsu`, [office, comp]),
    ]);
    const por = new Map(empresas.rows.map((e) => [e.id, { ...e, baixadas: 0, notas: [] }]));
    for (const x of notas.rows) {
      const e = por.get(x.company_id);
      if (!e) continue;
      e.baixadas++;
      const { numero, emissao, prestador, tomador, valor, liquido } = x.resumo ?? {};
      const comum = { numero, emissao, valor: valor ?? 0, liquido, retencoes: x.retencoes, cancelada: x.cancelada, em_analise: x.em_analise };
      if (x.tomada) e.notas.push({ ...comum, tipo: 'tomadas', parte: prestador });
      if (x.prestada) e.notas.push({ ...comum, tipo: 'prestadas', parte: tomador });
    }
    return { empresas: [...por.values()] };
  }

  async function arquivos(office, d) {
    const comp = competencia(d);
    exigir(!d.empresa || UUID.test(d.empresa), 'Empresa inválida.');
    exigir(d.lote === undefined || d.lote === 'cancelamentos', 'Lote de NFS-e inválido.');
    const cancelamentos = d.lote === 'cancelamentos';
    const juntarCancelamento = cancelamentos ? `join lateral (
          select ev.xml from nacional.documentos ev
          where ${cancelamentoDaNota}
          order by ev.nsu desc limit 1
        ) cancelamento on true` : '';
    const { rows } = await q(`with notas as materialized (
        select c.id, c.razao_social as nome, c.codigo as codigo, x.chave,
          ${cancelamentos ? 'cancelamento.xml' : 'x.xml'}
        from nacional.documentos x
        join nacional.empresas n on n.company_id = x.company_id and n.cnpj = x.cnpj
        join public.empresas c on c.id = n.company_id and c.escritorio_id = n.office_id
        ${juntarCancelamento}
        where c.escritorio_id = $1 and c.ativa and x.cnpj = ${cnpjSql} and x.competence = $2 and not x.evento
          and (x.tomada or x.prestada) and ($3::uuid is null or c.id = $3)
      ), limites as (
        select count(*)::int as entradas, coalesce(sum(octet_length(xml)), 0) as bytes from notas
      )
      select limites.entradas, limites.bytes, notas.*
        from limites left join notas on limites.entradas < 20000 and limites.bytes <= 20000000
        order by notas.nome, notas.id, notas.chave`, [office, comp, d.empresa || null]);
    const { entradas, bytes } = rows[0];
    exigir(entradas, cancelamentos ? 'Nenhum XML de cancelamento disponível nessa competência.' : 'Nenhum XML de NFS-e disponível nessa competência.', 404);
    exigir(entradas < 20_000 && Number(bytes) <= 20_000_000, 'ZIP muito grande. Baixe por empresa.', 413);
    const pastas = new Map();
    const nomePasta = (x) => pastaEmpresa(x).replace(/[. ]+$/, '') || x.id;
    for (const x of rows) {
      const pasta = nomePasta(x).toLowerCase();
      if (!pastas.has(pasta)) pastas.set(pasta, new Set());
      pastas.get(pasta).add(x.id);
    }
    const sufixo = cancelamentos ? '-cancelamento' : '';
    const itens = rows.map((x) => {
      const nome = nomePasta(x);
      const pasta = pastas.get(nome.toLowerCase()).size > 1 ? `${nome}-${x.id}` : nome;
      return { caminho: `${pasta}/${mmaaaa(comp)}/${x.chave}${sufixo}.xml`, dados: x.xml };
    });
    return zipResposta(montarZip(itens), cancelamentos ? `nfse-cancelamentos-${comp}.zip` : `nfse-${comp}.zip`);
  }

  /** Um ZIP de uma empresa (tomadas, prestadas ou cancelamentos), para o painel gravar na pasta do computador. */
  async function arquivopc(office, d) {
    const comp = competencia(d);
    exigir(UUID.test(d.empresa ?? '') && ['tomadas', 'prestadas', 'cancelamentos'].includes(d.tipo), 'Empresa ou tipo de nota inválido.');
    const cancel = d.tipo === 'cancelamentos';
    const { rows } = await q(`with notas as materialized (
        select x.chave, ${cancel ? 'cancelamento.xml' : 'x.xml'} ${documentosDoEscritorio.replace('where', cancel ? `join lateral (
          select ev.xml from nacional.documentos ev where ${cancelamentoDaNota} order by ev.nsu desc limit 1) cancelamento on true where` : 'where')}
          and ${cancel ? '(x.tomada or x.prestada)' : d.tipo === 'tomadas' ? 'x.tomada' : 'x.prestada'}
      ), limites as (select count(*)::int as entradas, coalesce(sum(octet_length(xml)), 0) as bytes from notas)
      select limites.*, notas.* from limites left join notas on limites.entradas < 60000 and limites.bytes <= 40000000 order by notas.chave`, [office, comp, d.empresa]);
    exigir(rows[0].entradas, 'Nenhuma nota desta empresa nessa competência.', 404);
    exigir(rows[0].entradas < 60_000 && Number(rows[0].bytes) <= 40_000_000, 'Notas demais neste mês para um ZIP só.', 413);
    return zipResposta(montarZip(rows.map((x) => ({ caminho: `${x.chave}${cancel ? '-cancelamento' : ''}.xml`, dados: x.xml }))), `${d.tipo}-${comp}.zip`);
  }

  return { arquivopc, painel, configurar, empresa, acesso, enfileirar, executar, arquivos, documentos, xml, relatorio };
}
