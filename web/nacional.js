// Portal Nacional (NFS-e): notas de serviço tomadas e prestadas. A busca roda na função do Supabase (supabase/functions/nacional).
import { NACIONAL_URL } from './config.js?v=202612291530';

const SIT = {   // situação: [cor do selo, texto, cor da bolinha]
  importadas: ['ok', 'Com notas', 'g'], sem_movimento: ['sm', 'Sem movimento', 'z'], nao_consultada: ['na', 'Não consultada', 'z'],
  andamento: ['mu', 'Buscando', 'y'], erro: ['er', 'Erro', 'r'], pendencia: ['pe', 'Pendência', 'y'], desativada: ['na', 'Desativada', 'z'],
};
const FREQ = { mensal: 'Todo mês', semanal: 'Toda semana', diaria: 'Todo dia' };
const DIAS_ISO = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

function situacao(e, temA1) {
  if (!e.apta) return 'pendencia';
  if (!e.ativa) return 'desativada';
  if (!temA1 || e.status === 'procuracao' || e.status === 'certificado') return 'pendencia';
  if (e.pendente) return 'andamento';
  if (e.status === 'erro' || e.status === 'limite') return 'erro';
  if (e.tomadas || e.prestadas) return 'importadas';
  return e.concluida_em ? 'sem_movimento' : 'nao_consultada';
}
function detalhe(e, temA1) {
  if (!e.apta) return 'CNPJ ausente ou inválido';
  if (!e.ativa) return '';
  if (!temA1) return 'Cadastre o certificado A1';
  if (e.pendente) return e.mensagem || (e.status === 'na_fila' ? 'Na fila' : 'Lendo as notas do portal');
  return e.mensagem || '';
}
const real = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const partes = r => [['ISS', r?.iss], ['INSS', r?.inss], ['IRRF', r?.irrf], ['PIS/COFINS/CSLL', r?.csll]].filter(x => x[1] > 0).map(([k, v]) => `${k} ${real(v)}`).join(' · ');
const retEmpresa = e => ({ iss: e.ret_iss, inss: e.ret_inss, irrf: e.ret_irrf, csll: e.ret_csll });
const plural = (x, um, varios) => `${x} ${x === 1 ? um : varios}`;

// "f" são as funções do app.js que esta tela usa.
export function criarTelaNacional(f) {
  const { sb, st, h, $, $$, q, n, quando, toast, layout, kpi, confirmar, compOpcoes, compNome, eAdmin, go, semAcento } = f;
  const u = { esc: '', busca: '', chip: 'todas', sel: new Set() };

  async function chamar(acao, dados = {}, arquivo = false) {
    const { data } = await sb.auth.getSession();
    let r;
    try {
      r = await fetch(`${NACIONAL_URL}/api/${acao}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${data?.session?.access_token || ''}` },
        body: JSON.stringify({ escritorio: u.esc, ...dados }) });
    } catch (_) { throw Object.assign(new Error('O serviço do Portal Nacional não respondeu.'), { fora: true }); }
    if (!r.ok) {
      const erro = (await r.json().catch(() => null))?.erro;
      throw Object.assign(new Error(erro || 'O serviço do Portal Nacional não respondeu.'), { fora: !erro });
    }
    return arquivo ? r : r.json();
  }
  const comp = () => st.comp.slice(0, 7);

  async function baixar(acao, dados, nome) {
    try {
      const r = await chamar(acao, { competencia: comp(), ...dados }, true);
      const url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
      a.href = url; a.download = nome; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) { toast(e.message); }
  }
  // Uma ação por vez: trava o botão, avisa e redesenha.
  async function agir(bt, acao, dados, texto) {
    bt.disabled = true;
    try { const r = await chamar(acao, dados); toast(typeof texto === 'function' ? texto(r) : texto); await st.nacional(); return true; }
    catch (e) { toast(e.message); bt.disabled = false; return false; }
  }

  function janela(titulo, corpo, largura = 460) {
    const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
    fundo.innerHTML = `<div class="card modal" role="dialog" aria-modal="true" aria-label="${h(titulo)}" style="max-width:${largura}px;max-height:90vh;overflow:auto"><h2>${h(titulo)}</h2>${corpo}</div>`;
    document.body.appendChild(fundo);
    fundo.onclick = e => { if (e.target === fundo) fundo.remove(); };
    fundo.onkeydown = e => { if (e.key === 'Escape') fundo.remove(); };
    return fundo;
  }

  async function verNotas(e, tipo) {
    const j = janela(`Notas ${tipo} · ${e.nome}`, '<div id="nl" class="empty">Carregando…</div>', 980);
    async function pagina(p) {
      let r;
      try { r = await chamar('documentos', { competencia: comp(), empresa: e.id, tipo, pagina: p }); }
      catch (x) { j.querySelector('#nl').textContent = x.message; return; }
      j.querySelector('#nl').className = '';
      j.querySelector('#nl').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Número</th><th>Emissão</th><th>Chave de acesso</th>${tipo === 'tomadas' ? '<th>Retido</th>' : ''}<th>Situação</th><th></th></tr></thead><tbody>
        ${r.notas.map(x => `<tr><td>${h(x.numero || '—')}</td><td>${x.emissao ? new Date(x.emissao).toLocaleDateString('pt-BR') : '—'}</td><td style="white-space:normal;overflow-wrap:anywhere;font-size:12px">${h(x.chave)}</td>
          ${tipo === 'tomadas' ? `<td>${x.retencoes?.total ? `<b>${real(x.retencoes.total)}</b><div class="sub" style="font-size:12px">${partes(x.retencoes)}</div>` : '—'}</td>` : ''}
          <td>${x.cancelada ? '<span class="pill er">Cancelada</span>' : x.em_analise ? '<span class="pill pe" title="A prefeitura ainda vai decidir. Confirme antes de fechar o mês.">Cancelamento em análise</span>' : '<span class="pill ok">Normal</span>'}</td>
          <td><button type="button" class="btn s" data-xml="${h(x.chave)}">XML</button></td></tr>`).join('')}</tbody></table></div>
        <div style="display:flex;gap:10px;justify-content:flex-end;align-items:center;margin-top:12px"><span class="sub">Página ${p + 1}</span><button type="button" class="btn s" id="na" ${p ? '' : 'disabled'}>Anterior</button><button type="button" class="btn s" id="np" ${r.temMais ? '' : 'disabled'}>Próxima</button><button type="button" class="btn s p" id="nf">Fechar</button></div>`;
      j.querySelectorAll('[data-xml]').forEach(b => b.onclick = () => baixar('xml', { empresa: e.id, chave: b.dataset.xml }, `nfse-${b.dataset.xml}.xml`));
      j.querySelector('#na').onclick = () => pagina(p - 1); j.querySelector('#np').onclick = () => pagina(p + 1);
      j.querySelector('#nf').onclick = () => j.remove();
    }
    pagina(0);
  }

  function relatorio(lista, temA1, nomeEsc) {
    const w = window.open('', '_blank');
    if (!w) return toast('O navegador bloqueou a janela do relatório. Libere os pop-ups deste site.');
    w.document.write(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>NFS-e ${comp()} - ${h(nomeEsc)}</title><style>
      @page{size:A4 landscape;margin:12mm}body{font:12px system-ui,sans-serif;color:#172033}h1{font-size:18px;margin:0}p{color:#5A6678;margin:4px 0 12px}table{width:100%;border-collapse:collapse}
      th{background:#1F3864;color:#fff;text-align:left}th,td{padding:6px 8px;border-bottom:1px solid #DDE3EA}td.c,th.c{text-align:center}tr{break-inside:avoid}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}</style>
      <h1>NFS-e do Portal Nacional · ${compNome(st.comp)}</h1><p>${h(nomeEsc)} · ${plural(lista.length, 'empresa', 'empresas')} · emitido em ${new Date().toLocaleString('pt-BR')}</p>
      <table><thead><tr><th>Código</th><th>Empresa</th><th>CNPJ</th><th>Situação</th><th class="c">Tomadas</th><th class="c">Prestadas</th><th>Retido</th><th>Observação</th></tr></thead><tbody>
      ${lista.map(e => { const sem = !e.concluida_em; const c = (v, x) => !v && sem ? '—' : v + (x ? ` (${plural(x, 'cancelada', 'canceladas')})` : '');
        return `<tr><td>${h(e.codigo || '—')}</td><td>${h(e.nome)}</td><td>${h(e.cnpj || '—')}</td><td>${SIT[situacao(e, temA1)][1]}</td><td class="c">${c(e.tomadas, e.tomadas_canceladas)}</td><td class="c">${c(e.prestadas, e.prestadas_canceladas)}</td><td>${e.ret_total ? real(e.ret_total) + '<br>' + partes(retEmpresa(e)) : '—'}</td><td>${h(detalhe(e, temA1) || '—')}</td></tr>`; }).join('')}</tbody></table></html>`);
    w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
  }

  function trocarCertificado() {
    const j = janela('Certificado A1 do escritório', `<form id="fa1" style="display:flex;flex-direction:column;gap:14px">
      <label class="f">Arquivo (.pfx ou .p12)<input type="file" name="arq" accept=".pfx,.p12" required style="padding:9px 12px"></label>
      <label class="f">Senha do certificado<input type="password" name="senha" autocomplete="off" maxlength="256"></label>
      <div class="msg err" id="ea1" hidden></div>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="ca1">Cancelar</button><button class="btn p">Salvar certificado</button></div></form>`);
    const erro = m => { const x = j.querySelector('#ea1'); x.textContent = m; x.hidden = false; };
    j.querySelector('#ca1').onclick = () => j.remove();
    j.querySelector('#fa1').onsubmit = async ev => {
      ev.preventDefault();
      const arq = ev.target.arq.files[0], bt = ev.target.querySelector('.btn.p');
      if (!arq || arq.size > 250000) return erro('Escolha um certificado A1 de até 250 KB.');
      bt.disabled = true;
      try {
        const pfx = btoa(Array.from(new Uint8Array(await arq.arrayBuffer()), b => String.fromCharCode(b)).join(''));
        await chamar('configurar', { pfx, senha: ev.target.senha.value });
        j.remove(); toast('Certificado salvo.'); await st.nacional();
      } catch (e) { erro(e.message); bt.disabled = false; }
    };
  }

  return async function telaNacional(params) {
    const vez = ++st.vez;
    const aba = params.get('aba') === 'config' ? 'config' : 'notas';
    st.nacional = () => telaNacional(params);
    const escs = await q(sb.from('escritorios').select('id,nome').order('nome'));
    const esc = eAdmin() ? (escs.find(e => e.id === (params.get('esc') || u.esc)) || escs[0])?.id : st.perfil.escritorio_id;
    if (esc !== u.esc) { u.esc = esc; u.sel.clear(); u.busca = ''; u.chip = 'todas'; }
    const nomeEsc = escs.find(e => e.id === esc)?.nome || '';
    let p = null, erro = null;
    if (esc) try { p = await chamar('painel', { competencia: comp() }); } catch (e) { erro = e; }
    if (vez !== st.vez) return;

    const topo = (acoes = '') => `<div class="top"><div><h1>Portal Nacional (NFS-e)</h1><div class="sub" style="margin-top:6px">Notas de serviço tomadas e prestadas, direto do Portal Nacional pelo certificado A1</div></div>
      <div class="filters">${eAdmin() ? `<label class="f">Escritório<select id="nesc">${escs.map(e => `<option value="${e.id}" ${e.id === esc ? 'selected' : ''}>${h(e.nome)}</option>`).join('')}</select></label>` : ''}
        <label class="f">Competência<select id="comp">${compOpcoes()}</select></label>${acoes}</div></div>
      <div class="tabs"><button type="button" class="tab ${aba === 'notas' ? 'on' : ''}" data-aba="notas">Notas</button><button type="button" class="tab ${aba === 'config' ? 'on' : ''}" data-aba="config">Certificado e rotina</button></div>`;
    const ir = (a = aba, x = esc) => { const alvo = `#/nacional?esc=${x}${a === 'config' ? '&aba=config' : ''}`; location.hash === alvo ? st.nacional() : go(alvo); };
    const ligarTopo = () => {
      if ($('#nesc')) $('#nesc').onchange = e => ir(aba, e.target.value);
      $('#comp').onchange = e => { st.comp = e.target.value; u.sel.clear(); st.nacional(); };
      $$('[data-aba]').forEach(b => b.onclick = () => ir(b.dataset.aba));
    };

    st.reexibir = aba === 'notas' ? st.nacional : null;   // formulário não se redesenha sozinho
    if (!p) {
      await layout(vez, 'nacional', `${topo()}<section class="card pad" style="display:flex;flex-direction:column;gap:8px"><h2>${!esc ? 'Nenhum escritório cadastrado' : erro.fora ? 'Serviço do Portal Nacional fora do ar' : 'Não foi possível abrir'}</h2>
        <div class="sub">${!esc ? 'Cadastre um escritório para começar.' : erro.fora ? 'O painel não conseguiu falar com o serviço que busca as NFS-e. O resto do painel funciona normalmente.' : h(erro.message)}</div></section>`);
      return ligarTopo();
    }
    const E = p.empresas, sit = e => situacao(e, p.tem_a1), conta = k => E.filter(e => sit(e) === k).length, soma = k => E.reduce((s, e) => s + e[k], 0);

    if (aba === 'config') {
      const aptas = E.filter(e => e.apta), ativas = E.filter(e => e.ativa && e.apta).length;
      await layout(vez, 'nacional', `${topo()}
        <div class="cols" style="grid-template-columns:1fr 1fr">
          <div style="display:flex;flex-direction:column;gap:24px">
            <section class="card pad" style="display:flex;flex-direction:column;gap:14px"><h2>Certificado A1 do escritório</h2><div><span class="pill ${p.tem_a1 ? 'ok' : 'pe'}">${p.tem_a1 ? 'Cadastrado' : 'Não cadastrado'}</span></div>
              <div class="sub">Um certificado por escritório. Ele consulta as empresas que deram procuração. O arquivo e a senha ficam cifrados e não voltam para a tela.</div>
              <div style="display:flex;gap:10px"><button type="button" class="btn ${p.tem_a1 ? '' : 'p'}" id="a1">${p.tem_a1 ? 'Trocar certificado' : 'Cadastrar certificado'}</button>${p.tem_a1 ? '<button type="button" class="btn del-o" id="a1x">Remover</button>' : ''}</div></section>
            <section class="card pad" style="display:flex;flex-direction:column;gap:14px"><h2>Empresas</h2><div class="sub">${ativas} de ${E.length} habilitadas. Entram todas as que têm CNPJ, inclusive as de serviço sem IE. Para desligar uma, use a aba Notas.</div>
              <div><button type="button" class="btn" id="todas" ${ativas < aptas.length ? '' : 'disabled'}>Habilitar todas as empresas com CNPJ</button></div></section>
          </div>
          <form class="card pad" id="frot" style="display:flex;flex-direction:column;gap:14px"><h2>Busca automática</h2>
            <label class="chk"><input type="checkbox" name="diaria" ${p.diaria ? 'checked' : ''} ${p.tem_a1 ? '' : 'disabled'}>Buscar sozinho nas empresas habilitadas</label>
            <div class="g2"><label class="f">Frequência<select name="frequencia">${Object.entries(FREQ).map(([k, l]) => `<option value="${k}" ${k === p.frequencia ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
              <label class="f" id="bdia"><span id="ldia"></span><select name="dia"></select></label></div>
            <div class="g2"><label class="f">Horário (Brasília)<input type="time" name="horario" required value="${h(p.horario || '08:00')}"></label>
              <label class="f">A partir de<input type="date" name="inicia" value="${h(p.inicia_em || '')}"></label></div>
            <div class="sub">Cada busca traz tudo o que é novo no portal. Depois é só escolher a competência na aba Notas.</div>
            <div><button class="btn p" ${p.tem_a1 ? '' : 'disabled title="Cadastre o certificado primeiro"'}>Salvar rotina</button></div></form>
        </div>`);
      ligarTopo();
      const fr = $('#frot');
      const dias = v => {
        const k = fr.frequencia.value; $('#bdia').hidden = k === 'diaria'; $('#ldia').textContent = k === 'semanal' ? 'Dia da semana' : 'Dia do mês';
        fr.dia.innerHTML = (k === 'semanal' ? DIAS_ISO : [...Array(31)].map((_, i) => `Dia ${i + 1}`)).map((l, i) => `<option value="${i + 1}" ${i + 1 === v ? 'selected' : ''}>${l}</option>`).join('');
      };
      dias(p.dia_mes); fr.frequencia.onchange = () => dias(1);
      fr.onsubmit = ev => { ev.preventDefault(); agir(fr.querySelector('.btn.p'), 'configurar', { diaria: fr.diaria.checked, frequencia: fr.frequencia.value, dia_mes: +fr.dia.value, horario: fr.horario.value.slice(0, 5), inicia_em: fr.inicia.value || null }, 'Rotina salva.'); };
      $('#a1').onclick = trocarCertificado;
      if ($('#a1x')) $('#a1x').onclick = async ev => { const bt = ev.currentTarget; if (await confirmar('Remover o certificado?', 'A busca automática é desligada. As notas já baixadas continuam no painel.', 'Remover')) agir(bt, 'configurar', { remover: true }, 'Certificado removido.'); };
      $('#todas').onclick = ev => agir(ev.currentTarget, 'empresa', { todas: true }, r => `${plural(r.novos, 'empresa habilitada', 'empresas habilitadas')}.`);
      return;
    }

    // ---- aba Notas ----
    for (const id of [...u.sel]) if (!E.some(e => e.id === id && e.ativa)) u.sel.delete(id);
    const temNotas = e => e.tomadas + e.prestadas > 0, ret = soma('ret_total'), com = E.filter(temNotas).length, acao = conta('erro') + conta('pendencia');
    const canc = k => soma(k + '_canceladas') ? plural(soma(k + '_canceladas'), 'cancelada', 'canceladas') : 'nenhuma cancelada';
    const passa = { todas: () => true, com: temNotas, tomadas: e => e.tomadas > 0, prestadas: e => e.prestadas > 0, retencao: e => e.ret_total > 0, acao: e => ['erro', 'pendencia'].includes(sit(e)) };
    const passaChip = e => (passa[u.chip] || (x => sit(x) === u.chip))(e);
    const cel = (e, k) => { if (!e[k] && !e.concluida_em) return '—';
      return `${e[k] ? `<button type="button" class="btn s" data-ver="${k}" data-id="${e.id}" aria-label="Ver notas ${k} de ${h(e.nome)}">${n(e[k])}</button>` : '0'}${e[k + '_canceladas'] ? `<div class="info er-t">${plural(e[k + '_canceladas'], 'cancelada', 'canceladas')}</div>` : ''}${e[k + '_em_analise'] ? `<div class="info er-t">${e[k + '_em_analise']} em análise</div>` : ''}`; };
    const podeBuscar = e => p.tem_a1 && e.ativa && e.apta && !e.pendente;
    await layout(vez, 'nacional', `${topo(`<button type="button" class="btn p" id="buscar" ${E.some(podeBuscar) ? '' : 'disabled'}>▶ Buscar todas</button>
        <button type="button" class="btn" id="zip" ${com ? '' : 'disabled'}>Baixar ZIP do mês</button>
        <button type="button" class="btn" id="zipc" ${soma('tomadas_canceladas') + soma('prestadas_canceladas') ? '' : 'disabled'}>Cancelamentos</button>
        <button type="button" class="btn" id="rel" ${E.length ? '' : 'disabled'}>Relatório PDF</button>`)}
      ${p.tem_a1 && E.some(e => e.ativa) ? '' : `<section class="card run" style="grid-template-columns:1fr auto"><div><div class="t">${p.tem_a1 ? 'Nenhuma empresa habilitada' : 'Falta o certificado A1 deste escritório'}</div><div class="d">${p.tem_a1 ? 'Habilite as empresas para poder buscar as notas.' : 'Sem ele não dá para consultar o Portal Nacional.'}</div></div><button type="button" class="btn s p" data-aba="config">Configurar</button></section>`}
      <section class="kpis">
        ${kpi({ ico: 'ok', cor: com ? 'vd' : 'cz', l: 'Com notas', v: com, de: 'de ' + E.length, attrs: 'data-k="com"', on: u.chip === 'com', sub: 'empresas' })}
        ${kpi({ ico: 'entra', l: 'Tomadas (entrada)', v: soma('tomadas'), attrs: 'data-k="tomadas"', on: u.chip === 'tomadas', sub: canc('tomadas') })}
        ${kpi({ ico: 'sai', l: 'Prestadas (saída)', v: soma('prestadas'), attrs: 'data-k="prestadas"', on: u.chip === 'prestadas', sub: canc('prestadas') })}
        ${kpi({ ico: 'notas', cor: ret ? 'am' : 'cz', l: 'Com imposto retido', v: E.filter(e => e.ret_total > 0).length, attrs: 'data-k="retencao"', on: u.chip === 'retencao', sub: ret ? real(ret) + ' nas tomadas' : 'nenhuma retenção' })}
        ${kpi({ ico: 'erro', cor: acao ? 'vm' : 'vd', l: 'Precisam de ação', v: acao, attrs: 'data-k="acao"', on: u.chip === 'acao', sub: acao ? 'erro ou pendência' : 'tudo certo' })}
      </section>
      <div class="chips"><label class="busca" style="flex:0 1 300px;height:38px"><input id="nq" placeholder="Buscar empresa, código ou CNPJ" aria-label="Buscar empresa" value="${h(u.busca)}"></label>
        <button type="button" class="chip ${u.chip === 'todas' ? 'on' : ''}" data-k="todas">Todas <em>${E.length}</em></button>
        ${Object.entries(SIT).filter(([k]) => conta(k)).map(([k, s]) => `<button type="button" class="chip ${u.chip === k ? 'on' : ''}" data-k="${k}"><i class="${s[2]}"></i>${s[1]} <em>${conta(k)}</em></button>`).join('')}</div>
      <div class="card selbar" id="nsel" hidden><span id="nselq"></span><button type="button" class="btn s p" id="nselb">Buscar selecionadas</button><button type="button" class="btn s" id="nsell">Limpar</button></div>
      <section class="card tbl-wrap">${E.length ? `<table class="tbl"><thead><tr><th class="chk-col" data-nosort><input type="checkbox" id="nt" aria-label="Selecionar todas"></th><th>Código</th><th>Empresa</th><th>Situação</th><th class="c">Tomadas</th><th class="c">Prestadas</th><th>Retido</th><th data-nosort></th></tr></thead><tbody>
        ${E.map(e => { const s = sit(e), d = detalhe(e, p.tem_a1);
          return `<tr data-linha="${e.id}" class="${s === 'erro' ? 'lin-er' : ''}"><td class="chk-col"><input type="checkbox" data-sel="${e.id}" aria-label="Selecionar ${h(e.nome)}" ${podeBuscar(e) ? '' : 'disabled'} ${u.sel.has(e.id) ? 'checked' : ''}></td><td>${h(e.codigo || '—')}</td>
          <td data-ord="${h(e.nome)}"><b>${h(e.nome)}</b><div class="info sub">${h(e.cnpj || 'Sem CNPJ')}</div></td>
          <td data-ord="${SIT[s][1]}"><span class="pill ${SIT[s][0]}">${SIT[s][1]}</span>${d ? `<div class="info sub" style="max-width:210px" title="${h(d)}">${h(d)}</div>` : e.concluida_em ? `<div class="info sub">${quando(e.concluida_em)}</div>` : ''}</td>
          <td class="c" data-ord="${e.tomadas}">${cel(e, 'tomadas')}</td><td class="c" data-ord="${e.prestadas}">${cel(e, 'prestadas')}</td>
          <td data-ord="${e.ret_total}">${e.ret_total ? `${real(e.ret_total)}<div class="info sub" title="${h(partes(retEmpresa(e)))}">${h(partes(retEmpresa(e)))}</div>` : '—'}</td>
          <td><div class="acts">${e.ativa ? `<button type="button" class="btn s" data-buscar="${e.id}" ${podeBuscar(e) ? '' : 'disabled'}>Buscar</button><button type="button" class="btn s" data-zip="${e.id}" ${temNotas(e) ? '' : 'disabled'}>Baixar XMLs</button>` : ''}
            <button type="button" class="btn s" data-liga="${e.id}" ${e.apta || e.ativa ? '' : 'disabled'}>${e.ativa ? 'Desligar' : 'Habilitar'}</button></div></td></tr>`; }).join('')}
        </tbody></table><div class="empty" id="nvazio" hidden>Nenhuma empresa com esse filtro.</div>` : '<div class="empty">Nenhuma empresa neste escritório.</div>'}</section>`);
    ligarTopo();
    const achar = id => E.find(e => e.id === id);
    const visiveis = () => { const t = semAcento(u.busca.trim()), num = u.busca.replace(/[.\s/-]/g, '').toLowerCase();
      return E.filter(e => passaChip(e) && (!t || semAcento(`${e.codigo || ''} ${e.nome}`).includes(t) || (num && String(e.cnpj || '').replace(/[.\s/-]/g, '').toLowerCase().includes(num)))); };
    const pintarSel = () => {
      $('#nsel').hidden = !u.sel.size; $('#nselq').textContent = plural(u.sel.size, 'empresa selecionada', 'empresas selecionadas');
      const cx = $$('[data-sel]').filter(c => !c.disabled && !c.closest('tr').hidden); if ($('#nt')) $('#nt').checked = cx.length > 0 && cx.every(c => c.checked);
    };
    const filtrar = () => { const ids = new Set(visiveis().map(e => e.id)); $$('[data-linha]').forEach(tr => { tr.hidden = !ids.has(tr.dataset.linha); }); if ($('#nvazio')) $('#nvazio').hidden = ids.size > 0; pintarSel(); };
    filtrar();
    const buscar = (bt, ids) => agir(bt, 'buscar', { empresas: ids, competencia: comp() }, r => r.novos ? `${plural(r.novos, 'empresa entrou', 'empresas entraram')} na fila.` : 'Nenhuma busca nova entrou na fila.');
    $('#nq').oninput = e => { u.busca = e.target.value; filtrar(); };
    $$('[data-k]').forEach(b => b.onclick = () => { u.chip = u.chip === b.dataset.k ? 'todas' : b.dataset.k; st.nacional(); });
    $$('[data-sel]').forEach(c => c.onchange = () => { c.checked ? u.sel.add(c.dataset.sel) : u.sel.delete(c.dataset.sel); pintarSel(); });
    if ($('#nt')) $('#nt').onchange = ev => { $$('[data-sel]').filter(c => !c.disabled && !c.closest('tr').hidden).forEach(c => { c.checked = ev.target.checked; c.checked ? u.sel.add(c.dataset.sel) : u.sel.delete(c.dataset.sel); }); pintarSel(); };
    $('#nsell').onclick = () => { u.sel.clear(); $$('[data-sel]').forEach(c => { c.checked = false; }); pintarSel(); };
    $('#nselb').onclick = async ev => { if (await buscar(ev.currentTarget, [...u.sel])) { u.sel.clear(); st.nacional(); } };
    $('#buscar').onclick = ev => buscar(ev.currentTarget, null);
    $('#zip').onclick = () => baixar('arquivos', {}, `nfse-${comp()}.zip`);
    $('#zipc').onclick = () => baixar('arquivos', { lote: 'cancelamentos' }, `nfse-cancelamentos-${comp()}.zip`);
    $('#rel').onclick = () => relatorio(visiveis(), p.tem_a1, nomeEsc);
    $$('[data-buscar]').forEach(b => b.onclick = () => buscar(b, [b.dataset.buscar]));
    $$('[data-zip]').forEach(b => b.onclick = () => { const e = achar(b.dataset.zip); baixar('arquivos', { empresa: e.id }, `nfse-${e.codigo || String(e.cnpj || '').replace(/\D/g, '')}-${comp()}.zip`); });
    $$('[data-ver]').forEach(b => b.onclick = () => verNotas(achar(b.dataset.id), b.dataset.ver));
    $$('[data-liga]').forEach(b => b.onclick = () => { const e = achar(b.dataset.liga); agir(b, 'empresa', { empresa: e.id, ativa: !e.ativa }, e.ativa ? 'Empresa desligada do Portal Nacional.' : 'Empresa habilitada.'); });
  };
}
