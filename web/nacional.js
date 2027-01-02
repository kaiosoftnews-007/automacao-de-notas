// Portal Nacional (NFS-e): notas de serviço tomadas e prestadas. A busca roda na função do Supabase (supabase/functions/nacional).
import { NACIONAL_URL } from './config.js?v=202701020005';
import { cnpjValido } from './cnpj.js?v=202701020005';
import * as pc from './pasta-pc.js?v=202701020005';
import { resumir, relatorioHtml, gerarPdf, zipar } from './relatorio-nfse.js?v=202701020005';

const SIT = {   // situação: [cor do selo, texto, cor da bolinha]
  importadas: ['ok', 'Com notas', 'g'], sem_movimento: ['sm', 'Sem movimento', 'z'], nao_consultada: ['na', 'Não consultada', 'z'],
  andamento: ['mu', 'Buscando', 'y'], erro: ['er', 'Erro', 'r'], cnpj: ['er', 'CNPJ inválido', 'r'], sem_procuracao: ['pe', 'Sem procuração', 'y'], certificado: ['pe', 'Certificado', 'y'], desativada: ['na', 'Desativada', 'z'], cpf: ['', '—', 'z'],
};
const FREQ = { mensal: 'Todo mês', semanal: 'Toda semana', diaria: 'Todo dia' };
const DIAS_ISO = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

// Tem certificado para usar? O da empresa ou o do escritório, conforme o acesso.
const temCert = (e, temA1) => e.acesso === 'proprio' ? e.tem_a1 : temA1;
// Cadastro com CPF (11 dígitos, produtor rural): não entra no Portal Nacional, fica só com "—".
const ehCpf = e => /^\d{11}$/.test(String(e.cnpj || '').replace(/[.\s/-]/g, ''));
const cnpjOk = e => e.apta && cnpjValido(e.cnpj);
function situacao(e, temA1) {
  if (ehCpf(e)) return 'cpf';
  if (!cnpjOk(e)) return 'cnpj';
  if (!e.ativa) return 'desativada';
  if (!temCert(e, temA1)) return 'certificado';
  if (e.pendente && !e.espera_ate) return 'andamento';
  if (e.status === 'procuracao') return 'sem_procuracao';
  if (e.status === 'certificado') return 'certificado';
  if (e.status === 'erro' || e.status === 'limite') return 'erro';
  if (e.tomadas || e.prestadas) return 'importadas';
  return e.concluida_em ? 'sem_movimento' : 'nao_consultada';
}
function detalhe(e, temA1) {
  if (ehCpf(e)) return '';
  if (!e.cnpj) return 'Empresa sem CNPJ. Preencha no cadastro.';
  if (!cnpjOk(e)) return 'O dígito verificador não confere. Corrija o CNPJ no cadastro da empresa.';
  if (!e.ativa) return '';
  if (!temCert(e, temA1)) return e.acesso === 'proprio' ? 'Cadastre o certificado da empresa' : 'Cadastre o A1 do escritório';
  if (e.espera_ate) return `Nova consulta às ${hora(e.espera_ate)} (1 hora depois da última)`;
  if (e.pendente) return e.mensagem || (e.status === 'na_fila' ? 'Na fila' : 'Lendo as notas do portal');
  if (e.status === 'procuracao') return 'A empresa não tem procuração válida para o CNPJ do certificado do escritório.';
  return e.mensagem || '';
}
const real = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const partes = r => [['ISS', r?.iss], ['INSS', r?.inss], ['IRRF', r?.irrf], ['PIS/COFINS/CSLL', r?.csll],
  ['Outros', (r?.total || 0) - (r?.iss || 0) - (r?.inss || 0) - (r?.irrf || 0) - (r?.csll || 0)]].filter(x => x[1] > 0).map(([k, v]) => `${k} ${real(v)}`).join(' · ');
const data = d => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const quandoDia = d => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
const hora = d => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const diaMes = d => data(d).slice(0, 5);
const novasDe = e => (e.novas_tomadas || 0) + (e.novas_prestadas || 0);
const diasPara = d => Math.ceil((new Date(d) - Date.now()) / 86400000);
const vence = d => { if (!d) return ''; const x = diasPara(d); return x <= 0 ? `venceu em ${data(d)}` : x <= 30 ? `vence em ${x} ${x === 1 ? 'dia' : 'dias'}` : `vence em ${data(d)}`; };
const vencendo = d => !!d && diasPara(d) <= 30;
const plural = (x, um, varios) => `${x} ${x === 1 ? um : varios}`;

// "f" são as funções do app.js que esta tela usa.
export function criarTelaNacional(f) {
  const { sb, st, h, $, $$, q, n, quando, toast, layout, kpi, confirmar, compNome, compOpcoes, eAdmin, go, semAcento, topoImportacao, ligarImportacao, limparCache, guardado } = f;
  const u = { esc: '', busca: '', chip: 'todas', sel: new Set() };
  const novoRel = () => ({ sel: null, modelo: 'completo', uf: '', tipo: '', soRetencao: false, porEmpresa: false, busca: '', abertas: new Set() });
  let rel = novoRel();   // escolhas da aba Relatório

  const LEITURA = ['painel', 'documentos', 'relatorio', 'drive', 'arquivos', 'arquivopc', 'xml'];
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
    if (!LEITURA.includes(acao)) limparCache();
    return arquivo ? r : r.json();
  }
  const comp = () => st.comp.slice(0, 7);

  function salvar(blob, nome) {
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // Biblioteca do PDF: só carrega na hora de baixar.
  const script = src => new Promise((ok, erro) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { s.remove(); erro(new Error('Não foi possível carregar o gerador de PDF. Confira a internet e tente de novo.')); }; document.head.appendChild(s); });
  let pdfP;
  const carregarPdf = () => (pdfP ??= script('vendor/jspdf-4.2.1.min.js').then(() => script('vendor/jspdf-autotable-5.0.9.min.js')).then(() => window.jspdf.jsPDF).catch(e => { pdfP = null; throw e; }));
  async function dadosRelatorio() {
    for (;;) { const r = await chamar('relatorio', { competencia: comp() }); if (!r.continuar) return r.empresas; }
  }
  async function baixar(acao, dados, nome) {
    try {
      const r = await chamar(acao, { competencia: comp(), ...dados }, true);
      salvar(await r.blob(), nome);
    } catch (e) { toast(e.message); }
  }
  // Uma ação por vez: trava o botão, avisa e redesenha.
  async function agir(bt, acao, dados, texto) {
    bt.disabled = true;
    const onde = location.hash;
    try { const r = await chamar(acao, dados); limparCache(); toast(typeof texto === 'function' ? texto(r) : texto); if (location.hash === onde) await st.nacional(); return true; }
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
      j.querySelector('#nl').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Número</th><th>Emissão</th><th>Chave de acesso</th><th>Retido</th><th>Situação</th><th></th></tr></thead><tbody>
        ${r.notas.map(x => `<tr><td>${h(x.numero || '—')}</td><td>${x.emissao ? new Date(x.emissao).toLocaleDateString('pt-BR') : '—'}</td><td style="white-space:normal;overflow-wrap:anywhere;font-size:12px">${h(x.chave)}</td>
          <td>${x.retencoes?.total ? `<b>${real(x.retencoes.total)}</b><div class="sub" style="font-size:12px">${partes(x.retencoes)}</div>` : '—'}</td>
          <td>${x.cancelada ? '<span class="pill er">Cancelada</span>' : x.em_analise ? '<span class="pill pe" title="A prefeitura ainda vai decidir. Confirme antes de fechar o mês.">Cancelamento em análise</span>' : '<span class="pill ok">Normal</span>'}</td>
          <td><button type="button" class="btn s" data-xml="${h(x.chave)}">XML</button></td></tr>`).join('')}</tbody></table></div>
        <div style="display:flex;gap:10px;justify-content:flex-end;align-items:center;margin-top:12px"><span class="sub">Página ${p + 1}</span><button type="button" class="btn s" id="na" ${p ? '' : 'disabled'}>Anterior</button><button type="button" class="btn s" id="np" ${r.temMais ? '' : 'disabled'}>Próxima</button><button type="button" class="btn s p" id="nf">Fechar</button></div>`;
      j.querySelectorAll('[data-xml]').forEach(b => b.onclick = () => baixar('xml', { empresa: e.id, chave: b.dataset.xml }, `nfse-${b.dataset.xml}.xml`));
      j.querySelector('#na').onclick = () => pagina(p - 1); j.querySelector('#np').onclick = () => pagina(p + 1);
      j.querySelector('#nf').onclick = () => j.remove();
    }
    pagina(0);
  }

  // Tela Relatórios importação: aparece na tela conforme a seleção; o PDF sai com o mesmo conteúdo.
  const topoRelatorio = (escs, esc) => `<div class="top"><div><h1>Relatórios importação</h1><div class="sub" style="margin-top:6px">Notas de serviço (NFS-e) importadas do Portal Nacional</div></div>
      <div class="filters">${eAdmin() ? `<label class="f">Escritório<select id="resc">${escs.map(e => `<option value="${e.id}" ${e.id === esc ? 'selected' : ''}>${h(e.nome)}</option>`).join('')}</select></label>` : ''}<label class="f">Competência<select id="comp">${compOpcoes()}</select></label></div></div>`;
  async function abaRelatorio(vez, topo, ligarTopo, nomeEsc) {
    let todas;
    try { todas = await dadosRelatorio(); } catch (e) { if (vez !== st.vez) return; await layout(vez, 'relatorios', `${topo()}<section class="card pad"><h2>Não foi possível montar o relatório</h2><div class="sub" style="margin-top:8px">${h(e.message)}</div></section>`); return ligarTopo(); }
    if (vez !== st.vez) return;
    const ids = new Set(todas.map(e => e.id));
    if (rel.sel) { rel.sel = new Set([...rel.sel].filter(id => ids.has(id))); if (!rel.sel.size) rel.sel = null; }
    const sel = rel.sel ??= new Set(ids);
    const ufs = [...new Set(todas.map(e => e.uf).filter(Boolean))].sort();
    if (rel.uf && !ufs.includes(rel.uf)) rel.uf = '';
    const segs = (nome, atual, ops) => `<div class="seg" role="group">${ops.map(([v, l]) => `<button type="button" data-seg="${nome}" data-v="${v}" class="${String(atual) === v ? 'on' : ''}" aria-pressed="${String(atual) === v}">${l}</button>`).join('')}</div>`;
    await layout(vez, 'relatorios', `${topo()}${!todas.length ? '<section class="card"><div class="empty">Nenhuma empresa habilitada no Portal Nacional. Habilite em Importação, Portal Nacional, Certificados e rotina.</div></section>' : `
      <section class="card pad rel-filtros"><div class="rel-col"><h2>O que sai no relatório</h2>
          <div class="f">Conteúdo${segs('modelo', rel.modelo, [['completo', 'Completo'], ['resumo', 'Só o resumo']])}</div>
          <div class="g2"><label class="f">Estado da empresa<select id="ruf"><option value="">Todos</option>${ufs.map(x => `<option ${x === rel.uf ? 'selected' : ''}>${h(x)}</option>`).join('')}</select></label>
            <label class="f">Tipo de nota<select id="rtipo"><option value="">Tomadas e prestadas</option><option value="tomadas" ${rel.tipo === 'tomadas' ? 'selected' : ''}>Só tomadas</option><option value="prestadas" ${rel.tipo === 'prestadas' ? 'selected' : ''}>Só prestadas</option></select></label></div>
          <label class="chk"><input type="checkbox" id="rret" ${rel.soRetencao ? 'checked' : ''}>Só notas com imposto retido</label>
          <div class="f">Arquivo PDF${segs('porEmpresa', rel.porEmpresa, [['false', 'Um PDF com todas'], ['true', 'Um PDF por empresa']])}</div></div>
        <div class="rel-col"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h2 id="rqtd" style="margin-right:auto"></h2><button type="button" class="btn s" id="rtodas">Todas</button><button type="button" class="btn s" id="rnenhuma">Nenhuma</button></div>
          <label class="busca" style="height:40px;flex:none"><input id="rq" placeholder="Buscar empresa, código ou CNPJ" aria-label="Buscar empresa" value="${h(rel.busca)}"></label>
          <div class="rel-lista">${todas.map(e => `<label class="chk" data-remp="${e.id}"><input type="checkbox" value="${e.id}" ${sel.has(e.id) ? 'checked' : ''}><span>${h((e.codigo ? e.codigo + ' - ' : '') + e.nome)}</span><span class="sub">${h(e.uf || '')}</span></label>`).join('')}</div></div></section>
      <div class="rel-barra"><div><h2>Relatório</h2><div class="sub" id="rsub"></div></div><button type="button" class="btn p" id="rpdf">Baixar PDF</button></div>
      <div id="rcorpo"></div>`}`);
    ligarTopo();
    if (!todas.length) return;
    let atuais = [];
    const dig = t => String(t || '').replace(/[.\s/-]/g, '').toLowerCase();
    const noEstado = e => !rel.uf || e.uf === rel.uf;
    const pintar = () => {
      const t = semAcento(rel.busca.trim()), num = dig(rel.busca);
      for (const l of $$('[data-remp]')) { const e = todas.find(x => x.id === l.dataset.remp); l.hidden = !noEstado(e) || !(!t || semAcento(`${e.codigo || ''} ${e.nome}`).includes(t) || (num && dig(e.cnpj).includes(num))); l.querySelector('input').checked = sel.has(e.id); }
      const op = { modelo: rel.modelo, soRetencao: rel.soRetencao, tipo: rel.tipo }, dis = todas.filter(noEstado), marc = dis.filter(e => sel.has(e.id));
      atuais = marc.map(e => ({ ...e, r: resumir(e, op) })).filter(e => !rel.soRetencao || e.r.t.todas.length + e.r.p.todas.length);
      $('#rqtd').textContent = `Empresas (${marc.length} de ${dis.length})`;
      $('#rsub').textContent = [nomeEsc, compNome(st.comp), rel.uf && 'estado ' + rel.uf, rel.tipo && 'só ' + rel.tipo, rel.soRetencao && 'só com retenção'].filter(Boolean).join(' · ');
      $('#rpdf').disabled = !atuais.length; $('#rpdf').textContent = rel.porEmpresa && atuais.length > 1 ? `Baixar ${atuais.length} PDFs (ZIP)` : 'Baixar PDF';
      $('#rcorpo').innerHTML = atuais.length ? relatorioHtml(atuais, { h, op, abertas: rel.abertas }) : `<section class="card"><div class="empty">${marc.length ? 'Nenhuma nota com imposto retido nas empresas escolhidas.' : 'Escolha pelo menos uma empresa para ver o relatório.'}</div></section>`;
      $$('[data-rel]').forEach(x => x.ontoggle = () => { x.open ? rel.abertas.add(x.dataset.rel) : rel.abertas.delete(x.dataset.rel); });
    };
    $$('[data-seg]').forEach(b => b.onclick = () => { const k = b.dataset.seg; rel[k] = k === 'porEmpresa' ? b.dataset.v === 'true' : b.dataset.v;
      $$(`[data-seg=${k}]`).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); pintar(); });
    $('#ruf').onchange = e => { rel.uf = e.target.value; pintar(); };
    $('#rtipo').onchange = e => { rel.tipo = e.target.value; pintar(); };
    $('#rret').onchange = e => { rel.soRetencao = e.target.checked; pintar(); };
    $('#rq').oninput = e => { rel.busca = e.target.value; pintar(); };
    const visiveis = () => $$('[data-remp]').filter(l => !l.hidden).map(l => l.dataset.remp);
    $('#rtodas').onclick = () => { visiveis().forEach(id => sel.add(id)); pintar(); };
    $('#rnenhuma').onclick = () => { visiveis().forEach(id => sel.delete(id)); pintar(); };
    $$('[data-remp] input').forEach(c => c.onchange = () => { c.checked ? sel.add(c.value) : sel.delete(c.value); pintar(); });
    $('#rpdf').onclick = async ev => {
      const bt = ev.currentTarget, txt = bt.textContent, lista = atuais, mes = comp();
      bt.disabled = true; bt.textContent = 'Gerando…';
      try {
        const jsPDF = await carregarPdf(), auto = (doc, o) => doc.autoTable(o);
        const dados = { escritorio: nomeEsc, competencia: compNome(st.comp), uf: rel.uf, emitido: new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).replace(',', '') };
        const op = { soRetencao: rel.soRetencao, tipo: rel.tipo };
        const nome = e => `nfse-${mes}-${`${e.codigo ? e.codigo + '-' : ''}${e.nome}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}`;
        if (lista.length === 1 || !rel.porEmpresa) {
          const so = lista.length === 1 && rel.modelo !== 'resumo';
          salvar(gerarPdf(jsPDF, auto, { ...dados, empresas: lista }, { ...op, modelo: so ? 'individual' : rel.modelo }).output('blob'), `${lista.length === 1 ? nome(lista[0]) : 'relatorio-nfse-' + mes}.pdf`);
        } else {
          const usados = new Set(), arqs = [];
          for (const e of lista) {
            let nm = nome(e); if (usados.has(nm)) nm += '-' + e.id.slice(0, 8); usados.add(nm);
            arqs.push({ nome: nm + '.pdf', dados: new Uint8Array(gerarPdf(jsPDF, auto, { ...dados, empresas: [e] }, { ...op, modelo: rel.modelo === 'resumo' ? 'resumo' : 'individual' }).output('arraybuffer')) });
            await new Promise(ok => setTimeout(ok));   // não trava a tela
          }
          salvar(zipar(arqs), `relatorios-nfse-${mes}.zip`);
        }
        toast('Relatório gerado.');
      } catch (e) { console.error(e); toast(e.message || 'Não foi possível gerar o PDF.'); }
      bt.disabled = false; bt.textContent = txt;
    };
    pintar();
  }

  const lerPfx = async arq => btoa(Array.from(new Uint8Array(await arq.arrayBuffer()), b => String.fromCharCode(b)).join(''));
  const CAMPOS_A1 = `<label class="f">Arquivo (.pfx ou .p12)<input type="file" name="arq" accept=".pfx,.p12" style="padding:9px 12px"></label>
      <label class="f">Senha do certificado<input type="password" name="senha" autocomplete="off" maxlength="256"></label>`;

  function trocarCertificado() {
    const j = janela('Certificado A1 do escritório', `<form id="fa1" style="display:flex;flex-direction:column;gap:14px">${CAMPOS_A1}
      <div class="msg err" id="ea1" hidden></div>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="ca1">Cancelar</button><button class="btn p">Salvar certificado</button></div></form>`);
    const erro = m => { const x = j.querySelector('#ea1'); x.textContent = m; x.hidden = false; };
    j.querySelector('#ca1').onclick = () => j.remove();
    j.querySelector('#fa1').onsubmit = async ev => {
      ev.preventDefault();
      const fm = ev.target, arq = fm.arq.files[0], bt = fm.querySelector('.btn.p');
      if (!arq || arq.size > 250000) return erro('Escolha um certificado A1 de até 250 KB.');
      bt.disabled = true;
      try {
        await chamar('configurar', { pfx: await lerPfx(arq), senha: fm.senha.value });
        j.remove(); toast('Certificado salvo.'); await st.nacional();
      } catch (e) { erro(e.message); bt.disabled = false; }
    };
  }

  // Procuração (A1 do escritório) ou certificado da própria empresa.
  function editarAcesso(e, comecar = e.acesso) {
    const opcao = (v, t, d, extra = '') => `<div class="opcao"><label class="chk" style="align-items:flex-start"><input type="radio" name="acesso" value="${v}" ${comecar === v ? 'checked' : ''} style="margin-top:2px"><span><b>${t}</b><div class="sub">${d}</div></span></label>${extra}</div>`;
    const j = janela('Acesso ao Portal Nacional', `<div class="sub">${h(e.nome)} · ${h(e.cnpj)}</div><form id="fac" style="display:flex;flex-direction:column;gap:14px">
      ${opcao('procuracao', 'Procuração', 'Busca com o A1 do escritório.')}
      ${opcao('proprio', 'Certificado da própria empresa', 'Para quem não tem procuração.', `<div id="cprop" style="display:flex;flex-direction:column;gap:12px">${e.tem_a1 ? `<div class="sub">Já tem certificado, ${vence(e.a1_validade)}. Escolha um arquivo só para trocar.</div>` : ''}${CAMPOS_A1}</div>`)}
      <div class="msg" id="eac" hidden></div>
      <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap">${e.ativa ? '<button type="button" class="btn del-o" id="dac" style="margin-right:auto">Desligar do Portal</button>' : ''}<button type="button" class="btn" id="cac">Cancelar</button><button class="btn p" id="sac">Salvar</button></div></form>`, 540);
    const fm = j.querySelector('#fac'), aviso = (m, ok) => { const x = j.querySelector('#eac'); x.hidden = !m; x.textContent = m; x.className = 'msg ' + (ok ? 'ok' : 'err'); };
    const proprio = () => fm.acesso.value === 'proprio';
    const mudar = () => { j.querySelector('#cprop').hidden = !proprio(); aviso(!proprio() && e.tem_a1 ? 'Ao salvar, o certificado desta empresa é apagado do painel.' : ''); };
    fm.querySelectorAll('[name=acesso]').forEach(x => { x.onchange = mudar; }); mudar();
    // Com arquivo e senha preenchidos, já confere se é da empresa certa.
    let vezConf = 0;
    const conferir = async () => {
      const arq = fm.arq.files[0], minha = ++vezConf; if (!arq || !fm.senha.value) return;
      if (arq.size > 250000) return aviso('Escolha um certificado A1 de até 250 KB.');
      try { const x = await chamar('acesso', { empresa: e.id, acesso: 'proprio', pfx: await lerPfx(arq), senha: fm.senha.value, conferir: true }); if (minha === vezConf && proprio()) aviso(`Certificado confere com o CNPJ da empresa. Vence em ${data(x.validade)}.`, true); }
      catch (x) { if (minha === vezConf && proprio()) aviso(x.message); }
    };
    fm.arq.onchange = conferir; fm.senha.onchange = conferir;
    j.querySelector('#cac').onclick = () => j.remove();
    if (j.querySelector('#dac')) j.querySelector('#dac').onclick = async ev => { if (await agir(ev.currentTarget, 'empresa', { empresa: e.id, ativa: false }, 'Empresa desligada do Portal Nacional.')) j.remove(); };
    fm.onsubmit = async ev => {
      ev.preventDefault();
      const arq = fm.arq.files[0], bt = j.querySelector('#sac');
      if (proprio() && arq && arq.size > 250000) return aviso('Escolha um certificado A1 de até 250 KB.');
      bt.disabled = true; vezConf++;
      try {
        await chamar('acesso', { empresa: e.id, acesso: fm.acesso.value, ...(proprio() && arq && { pfx: await lerPfx(arq), senha: fm.senha.value }) });
        limparCache(); j.remove(); toast(proprio() && !arq && !e.tem_a1 ? 'Salvo. Falta cadastrar o certificado da empresa.' : 'Acesso salvo.'); await st.nacional();
      } catch (x) { aviso(x.message); bt.disabled = false; }
    };
  }

  // ---- Google Drive ----
  const mesPasta = c => c.slice(5, 7) + c.slice(0, 4);
  const mesAnterior = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const situacaoDrive = d => d.erro ? `<div class="msg err">${h(d.erro)}${d.pendentes && !d.reconectar ? ' O painel tenta de novo sozinho.' : ''}</div>`
    : d.pendentes ? `<div class="proxima">Enviando: ${plural(d.pendentes, 'empresa na fila', 'empresas na fila')}.</div>`
    : d.ultimo_envio ? `<div class="msg ok">Último envio: ${quando(d.ultimo_envio)} · nada pendente</div>` : '<div class="sub">Nada enviado ainda.</div>';
  function cartaoDrive(d) {
    const topo = selo => `<div style="display:flex;align-items:center;gap:10px"><h2 style="margin-right:auto">Salvar no Google Drive</h2>${selo}</div>`;
    const caixa = c => `<section class="card pad" id="cdrive" style="display:flex;flex-direction:column;gap:14px">${c}</section>`;
    if (!d) return caixa(`${topo('')}<div class="sub">Não foi possível ler a situação do Drive. Atualize a página.</div>`);
    const cred = d.admin ? `<button type="button" class="btn s" id="dcred">${d.credencial ? 'Trocar credencial do Google' : 'Cadastrar credencial do Google'}</button>` : '';
    if (!d.credencial) return caixa(`${topo('<span class="pill na">Não configurado</span>')}<div class="sub">Salva os ZIPs direto na pasta de cada empresa, sem computador ligado.${d.admin ? ' Primeiro cadastre a credencial do Google. É uma vez só, para todos os escritórios.' : ' Peça ao administrador para liberar.'}</div>${cred ? `<div>${cred}</div>` : ''}`);
    if (!d.conectado) return caixa(`${topo('<span class="pill pe">Não conectado</span>')}<div class="sub">Conecte a conta Google onde ficam as pastas das empresas. O painel precisa de acesso ao Drive dessa conta para achar as pastas que já existem.</div><div style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="btn p" id="dcon">Conectar conta Google</button>${cred}</div>`);
    return caixa(`${topo(`<span class="pill ${d.reconectar ? 'er' : 'ok'}">${d.reconectar ? 'Desconectado' : 'Conectado'}</span>`)}<div class="sub">${h(d.email || 'Conta conectada')} · <a href="#" id="dcon">${d.reconectar ? 'Conectar de novo' : 'Trocar conta'}</a> · <a href="#" id="dsai">Desconectar</a></div>
      <form id="fdr" style="display:flex;flex-direction:column;gap:14px"><label class="chk"><input type="checkbox" name="ativo" ${d.ativo ? 'checked' : ''}>Salvar sozinho quando a busca terminar</label>
        <label class="f">Pasta mãe no Drive<input name="pasta" value="${h(d.pasta)}" placeholder="CLIENTES / NILZA" autocomplete="off"><span class="sub" style="font-weight:400">Empresa com pasta do Meu Drive no cadastro usa a do cadastro.</span></label>
        <div class="proxima" id="dex"></div><div class="sub">Usa as pastas que já existem e só cria a que faltar. Não apaga nem substitui os arquivos da Sefaz.</div>
        <div id="dsit">${situacaoDrive(d)}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn p">Salvar</button><button type="button" class="btn" id="denv" ${d.reconectar ? 'disabled' : ''} title="Envia as notas da competência escolhida no topo">Enviar ${compNome(st.comp)} agora</button>${cred}</div></form>`);
  }
  function credencialGoogle(d) {
    const j = janela('Credencial do Google', `<form id="fcr" style="display:flex;flex-direction:column;gap:14px"><div class="sub">No Google Cloud, crie um cliente OAuth do tipo "Aplicativo da Web" e coloque este endereço em "URIs de redirecionamento autorizados":</div>
      <div class="mono" style="overflow-wrap:anywhere">${h(d.retorno)}</div><div><button type="button" class="btn s" id="cop">Copiar endereço</button></div>
      <label class="f">ID do cliente<input name="id" required autocomplete="off" value="${h(d.client_id || '')}" placeholder="....apps.googleusercontent.com"></label><label class="f">Chave secreta do cliente<input type="password" name="segredo" required autocomplete="off"></label>
      <div class="msg err" id="ecr" hidden></div><div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="ccr">Cancelar</button><button class="btn p">Salvar</button></div></form>`, 540);
    j.querySelector('#cop').onclick = () => navigator.clipboard.writeText(d.retorno).then(() => toast('Endereço copiado.'), () => toast('Não deu para copiar. Selecione o texto e copie.'));
    j.querySelector('#ccr').onclick = () => j.remove();
    j.querySelector('#fcr').onsubmit = async ev => {
      ev.preventDefault(); const fm = ev.target, bt = fm.querySelector('.btn.p'); bt.disabled = true;
      try { await chamar('drivecredencial', { client_id: fm.elements.id.value, client_secret: fm.segredo.value }); j.remove(); toast('Credencial salva.'); await st.nacional(); }
      catch (e) { const x = j.querySelector('#ecr'); x.textContent = e.message; x.hidden = false; bt.disabled = false; }
    };
  }
  function ligarDrive(d, exemplo, vez) {
    if (!d) return;
    if ($('#dcred')) $('#dcred').onclick = () => credencialGoogle(d);
    if ($('#dcon')) $('#dcon').onclick = async ev => { ev.preventDefault(); try { location.href = (await chamar('driveconectar')).url; } catch (e) { toast(e.message); } };
    if ($('#dsai')) $('#dsai').onclick = async ev => { ev.preventDefault(); const bt = ev.currentTarget; if (await confirmar('Desconectar o Google Drive?', 'O painel para de salvar no Drive deste escritório. Os arquivos que já estão lá continuam.', 'Desconectar')) agir(bt, 'drivedesconectar', {}, 'Google Drive desconectado.'); };
    const fm = $('#fdr'); if (!fm) return;
    const pintar = () => {
      const m = mesPasta(mesAnterior()), mae = (doCadastro(exemplo) || fm.pasta.value).replace(/^[A-Za-z]:[\\/]+/, '').replace(/^\s*Meu Drive\s*[\\/]*/i, '').split(/[\\/]+/).map(x => x.trim()).filter(Boolean);
      $('#dex').innerHTML = `<b>Vai ficar assim:</b><br>${h(['Meu Drive', ...(mae.length ? mae : ['(pasta mãe)']), exemplo ? `${exemplo.codigo ? exemplo.codigo + ' - ' : ''}${exemplo.nome}` : '(empresa)', 'NOTAS', m].join(' / '))}<br><b>Tomadas_${m}.zip · Prestadas_${m}.zip · Cancelamentos_${m}.zip</b>`;
    };
    fm.pasta.oninput = pintar; pintar();
    fm.onsubmit = ev => { ev.preventDefault(); agir(fm.querySelector('.btn.p'), 'drivesalvar', { ativo: fm.ativo.checked, pasta: fm.pasta.value }, 'Google Drive salvo.'); };
    $('#denv').onclick = ev => agir(ev.currentTarget, 'driveenviar', { competencia: comp() }, x => x.novos || x.sefaz ? `Na fila do Drive: ${[x.novos && plural(x.novos, 'empresa do Portal', 'empresas do Portal'), x.sefaz && plural(x.sefaz, 'arquivo da Sefaz', 'arquivos da Sefaz')].filter(Boolean).join(' e ')}.` : `Nenhuma nota de ${compNome(st.comp)} para enviar.`);
    // Enquanto há envio pendente, atualiza só a linha de situação (não mexe no que está sendo digitado).
    const acompanhar = async () => {
      if (vez !== st.vez || !$('#dsit')) return;
      try { const x = await chamar('drive'); if (vez !== st.vez || !$('#dsit')) return; $('#dsit').innerHTML = situacaoDrive(x); if (!x.pendentes || x.reconectar) return; } catch (_) { /* tenta na próxima */ }
      setTimeout(acompanhar, 6000);
    };
    if (d.pendentes && !d.reconectar) setTimeout(acompanhar, 4000);
  }
  // ---- Salvar neste computador (para quem não usa o Drive) ----
  const $d = x => document.querySelector(x);   // o cartão também abre em janela, fora do painel
  let salvandoPc = null;   // { esc, comp, r, fim, faltam, erro }: continua valendo se a pessoa trocar de tela
  const naoFechar = ev => { ev.preventDefault(); ev.returnValue = ''; };
  function andamentoPc() {
    const s = salvandoPc, cx = $d('#cpc'); if (!s || !cx || s.esc !== cx.dataset.esc || s.fonte !== cx.dataset.fonte) return '';
    const r = s.r, lista = l => l.slice(0, 8).join('') + (l.length > 8 ? `<div class="sub">e mais ${l.length - 8}</div>` : '');
    if (s.erro) return `<div class="msg err">${h(s.erro)}</div>`;
    if (!r) return '<div class="proxima">Preparando…</div>';
    const pct = r.total ? Math.round(r.feitas / r.total * 100) : 100;
    return `${s.fim ? `<div class="msg ${r.erros.length ? 'err' : 'ok'}">${r.total ? `${compNome(s.comp + '-01')}: ${plural(r.salvos, 'arquivo salvo', 'arquivos salvos')} de ${plural(r.total, 'empresa', 'empresas')}${r.iguais ? `, ${plural(r.iguais, 'já estava lá', 'já estavam lá')}` : ''}${r.erros.length ? `, ${plural(r.erros.length, 'empresa com erro', 'empresas com erro')}` : ''}.` : `Nenhuma nota de ${compNome(s.comp + '-01')} para salvar.`}</div>`
      : `<div><div style="display:flex;justify-content:space-between;gap:10px"><b>Salvando ${compNome(s.comp + '-01')}</b><span class="sub">${r.feitas} de ${r.total} empresas</span></div>
        <div style="height:8px;border-radius:9px;background:var(--grp);margin:8px 0"><div style="width:${pct}%;height:8px;border-radius:9px;background:var(--ok)"></div></div><div class="sub">Deixe o painel aberto até terminar.</div></div>`}
      ${r.erros.length ? `<div>${lista(r.erros.map(x => `<div style="font-size:13px"><b>${h(x.nome)}</b>: ${h(x.motivo)}</div>`))}</div>` : ''}
      ${s.fim && s.faltam.length ? `<div><div class="sub">Ainda sem busca concluída neste mês (${s.faltam.length}):</div>${lista(s.faltam.map(x => `<div style="font-size:13px">${h(x)}</div>`))}</div>` : ''}`;
  }
  const pintarPc = () => { if ($d('#pcand')) $d('#pcand').innerHTML = andamentoPc(); if ($d('#pcsalvar')) $d('#pcsalvar').disabled = !!salvandoPc && !salvandoPc.fim; if ($d('#pcpasta')) $d('#pcpasta').disabled = !!salvandoPc && !salvandoPc.fim; };
  // fonte: 'portal' (Tomadas, Prestadas, Cancelamentos) ou 'sefaz' (Entrada, Saida)
  async function cartaoPc(exemplo, esc = u.esc, fonte = 'portal') {
    const cx = $d('#cpc'); if (!cx) return;
    cx.dataset.esc = esc; cx.dataset.fonte = fonte;
    const pasta = pc.suportado() ? await pc.lembrada(esc) : null;
    if (!cx.isConnected) return;
    const topo = (cor, t) => `<div style="display:flex;align-items:center;gap:10px"><h2 style="margin-right:auto">Salvar neste computador</h2><span class="pill ${cor}">${t}</span></div>`;
    if (!pc.suportado()) { cx.innerHTML = `${topo('na', 'Indisponível')}<div class="sub">Abra o painel no Chrome ou no Edge do computador que vai receber as notas.</div>`; return; }
    const m = pc.mesPasta(comp());
    cx.innerHTML = `${topo(pasta ? 'ok' : 'pe', pasta ? 'Pasta escolhida' : 'Escolha a pasta')}
      <div class="sub">Para quem não usa o Google Drive. Copia as notas que já estão na automação para as pastas do computador em que o painel está aberto.</div>
      <div class="f">Pasta mãe neste computador<button type="button" id="pcpasta" title="Clique para escolher a pasta" style="display:flex;align-items:stretch;width:100%;height:44px;padding:0;border:1px solid var(--field);border-radius:8px;background:var(--card);font:inherit;font-size:14px;color:var(--ink);cursor:pointer;overflow:hidden;text-align:left">
        <span style="flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:0 12px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a1 1 0 011-1h5l2 3h9a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1z"/></svg><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap${pasta ? '' : ';color:var(--muted)'}">${pasta ? h(pasta.name) : 'Nenhuma pasta escolhida'}</span></span>
        <span style="display:flex;align-items:center;padding:0 16px;border-left:1px solid var(--field);background:var(--soft);font-weight:600">Procurar...</span></button>
        <span class="sub" style="font-weight:400">${pasta ? 'O navegador mostra só o nome da pasta, não o caminho inteiro.' : 'Ex.: abra C:, empresas, clique em cleber e em "Selecionar pasta".'}</span></div>
      <div class="proxima"><b>Vai ficar assim:</b><br>${h([pasta ? pasta.name : '(pasta mãe)', exemplo ? pc.nomePasta(exemplo) : '(empresa)', 'NOTAS', m].join('\\'))}<br><b>${(fonte === 'sefaz' ? ['Entrada', 'Saida'] : ['Tomadas', 'Prestadas', 'Cancelamentos']).map(t => `${t}_${m}.zip`).join(' · ')}</b>${fonte === 'sefaz' && exemplo?.df ? `<br>No DF, a saída vem em dois: <b>Saida_NFE_${m}.zip · Saida_NFCE_${m}.zip</b>` : ''}</div>
      <div class="sub">Usa as pastas que já existem e cria só as que faltarem. Não substitui nada: arquivo com o mesmo nome e conteúdo diferente é salvo como "(2)".</div>
      ${pasta ? `<div><button type="button" class="btn p" id="pcsalvar">Baixar ${compNome(st.comp)} neste computador</button></div>` : ''}<div id="pcand" style="display:flex;flex-direction:column;gap:10px"></div>`;
    pintarPc();
    $d('#pcpasta').onclick = async () => { try { if (await pc.escolher(esc)) cartaoPc(exemplo, esc, fonte); } catch (e) { toast(e.message); } };
    if (pasta) $d('#pcsalvar').onclick = () => salvarNoPc(esc, pasta, fonte);
  }
  async function doPortal(esc, mes) {
    const { empresas } = await chamar('painel', { escritorio: esc, competencia: mes });
    const ativas = empresas.filter(e => e.ativa);
    return { faltam: ativas.filter(e => !e.concluida_em).map(e => e.nome),
      empresas: ativas.filter(e => e.tomadas + e.prestadas > 0).map(e => ({ ...e, zips: [['tomadas', 'Tomadas', e.tomadas], ['prestadas', 'Prestadas', e.prestadas], ['cancelamentos', 'Cancelamentos', e.tomadas_canceladas + e.prestadas_canceladas]].filter(x => x[2]) })),
      baixar: async (e, tipo) => new Uint8Array(await (await chamar('arquivopc', { escritorio: esc, competencia: mes, empresa: e.id, tipo }, true)).arrayBuffer()) };
  }
  async function daSefaz(esc, mes) {
    const b = await f.carregarBase(esc, mes + '-01', true), vale = Date.now() - 30 * 86400000;
    const emps = b.empresas.filter(e => e.ie || f.ehDF(e)), TIT = { entrada: 'Entrada', saida: 'Saida', saida_nfe: 'Saida_NFE', saida_nfce: 'Saida_NFCE' };
    // No DF a saída tem dois arquivos (partes). O que foi para o Google Drive já saiu do site.
    const zips = e => ['entrada', 'saida'].flatMap(t => { const d = b.dlMap[e.id + t]; return d?.status === 'concluido' && d.guardado_em && !d.drive_em && new Date(d.guardado_em) > vale ? d.partes || [t] : []; }).map(t => [t, TIT[t]]);
    return { faltam: emps.filter(e => f.faltaSefaz(b, e)).map(e => e.razao_social),
      empresas: emps.map(e => ({ id: e.id, codigo: e.codigo, nome: e.razao_social, zips: zips(e) })).filter(e => e.zips.length),
      baixar: async (e, tipo) => { const { data, error } = await sb.storage.from('notas-sefaz').download(`${esc}/${mes}/${e.id}/${tipo}.zip`); if (error) throw new Error('Não consegui baixar o ZIP do site. Tente de novo.'); return new Uint8Array(await data.arrayBuffer()); } };
  }
  async function salvarNoPc(esc, pasta, fonte) {
    if (salvandoPc && !salvandoPc.fim) return;
    const s = salvandoPc = { esc, fonte, comp: comp(), r: null, fim: false, faltam: [], erro: '' };
    pintarPc(); addEventListener('beforeunload', naoFechar);
    try {
      if (!await pc.permitir(pasta)) throw new Error('O navegador não recebeu a permissão para gravar na pasta. Clique de novo e escolha "Permitir".');
      const x = await (fonte === 'sefaz' ? daSefaz : doPortal)(esc, s.comp);
      s.faltam = x.faltam;
      s.r = await pc.salvarTudo(pasta, x.empresas, s.comp, x.baixar, r => { s.r = r; pintarPc(); });
    } catch (e) { s.erro = pc.motivo(e); }
    s.fim = true; removeEventListener('beforeunload', naoFechar); pintarPc();
  }
  /** Cartão da tela da Sefaz: com Drive, mostra para onde vai; sem Drive, "Salvar neste computador". */
  async function destinoSefaz(esc, exemplo) {
    const cx = $d('#cdest'); if (!cx) return;
    let d = null;
    try { d = await chamar('drive', { escritorio: esc }); } catch (e) { console.warn(e.message); }
    if (!cx.isConnected) return;
    const ligar = `#/importacao?fonte=portal&esc=${esc}&aba=config`;
    if (!d?.conectado || !d.ativo) {
      cx.innerHTML = `<section class="card pad" id="cpc" style="display:flex;flex-direction:column;gap:14px"></section><div class="sub">${d?.conectado ? 'O Google Drive está conectado, mas desligado.' : 'Prefere que vá direto para o Google Drive?'} <a href="${ligar}">${d?.conectado ? 'Ligar o salvamento no Drive' : 'Conectar o Google Drive'}</a></div>`;
      return cartaoPc(exemplo, esc, 'sefaz');
    }
    cx.innerHTML = `<section class="card pad" style="display:flex;flex-direction:column;gap:14px"><div style="display:flex;align-items:center;gap:10px"><h2 style="margin-right:auto">Salvar no Google Drive</h2><span class="pill ${d.reconectar ? 'er' : 'ok'}">${d.reconectar ? 'Desconectado' : 'Conectado'}</span></div>
      <div class="sub">${h(d.email || 'Conta conectada')} · a mesma conexão do Portal Nacional. As notas vão direto para a pasta da empresa, em NOTAS e no mês, e não ficam guardadas no site.${exemplo?.df ? ' No DF, a saída vem em dois arquivos: Saida_NFE e Saida_NFCE.' : ''}</div>
      ${d.sefaz_erro ? `<div class="msg err">${h(d.sefaz_erro)}</div>` : ''}<div class="sub">${d.sefaz_pendentes ? `${plural(d.sefaz_pendentes, 'arquivo na fila', 'arquivos na fila')} para o Drive.` : 'Nenhum arquivo na fila.'}</div>
      <div><a class="btn s" style="display:inline-flex;align-items:center;text-decoration:none" href="${ligar}">${d.reconectar ? 'Conectar de novo' : 'Configurar o Drive'}</a></div></section>`;
  }
  // ---- Entrou nota depois da primeira busca do mês fechado? ----
  function cartaoNovidades(E, temA1) {
    const A = E.filter(e => e.ativa && !ehCpf(e)), mes = compNome(st.comp), fechado = comp() < new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7);
    const feitas = A.filter(e => e.fechada_em), ultima = feitas.map(e => e.concluida_em).sort().at(-1), de2 = feitas.filter(e => new Date(e.concluida_em) > new Date(e.fechada_em));
    const com = feitas.filter(e => novasDe(e) || e.canceladas_depois), total = com.reduce((t, e) => t + novasDe(e), 0), canc = com.reduce((t, e) => t + e.canceladas_depois, 0);
    const andando = A.filter(e => e.pendente && !e.espera_ate).length, problema = A.filter(e => !e.pendente && ['cnpj', 'sem_procuracao', 'certificado', 'erro'].includes(situacao(e, temA1))).length;
    const linha = e => `<div><b>${h(e.nome)}</b>: ${[novasDe(e) ? `${[e.novas_tomadas && plural(e.novas_tomadas, 'tomada', 'tomadas'), e.novas_prestadas && plural(e.novas_prestadas, 'prestada', 'prestadas')].filter(Boolean).join(' e ')} · ${real(e.novas_valor)}` : '', e.canceladas_depois ? plural(e.canceladas_depois, 'nota cancelada', 'notas canceladas') : ''].filter(Boolean).join(' · ')}${e.novas_em ? ` <span class="sub">em ${diaMes(e.novas_em)}</span>` : ''}</div>`;
    const corpo = !fechado ? `<div class="sub">${mes} ainda não acabou. O aviso vale para mês fechado: escolha a competência no topo.</div>`
      : !feitas.length ? `<div class="sub">Ainda não houve busca depois do fim de ${mes}. A primeira serve de base; nas próximas, o painel mostra o que entrou de novo.</div>`
      : `<div class="sub">${quandoDia(ultima)} · competência ${mes}</div>
        ${com.length ? `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span class="pill pe">${total ? 'Entrou nota nova' : 'Nota cancelada'}</span><b>${[total && plural(total, 'nota nova', 'notas novas'), canc && plural(canc, 'cancelada', 'canceladas')].filter(Boolean).join(' e ')} em ${plural(com.length, 'empresa', 'empresas')}</b></div>
          <div style="font-size:14px;line-height:1.7;max-height:260px;overflow:auto">${com.map(linha).join('')}</div>`
        : de2.length ? '<div><span class="pill ok">Nenhuma nota nova</span></div>' : '<div><span class="pill mu">Primeira busca do mês</span></div>'}
        <div class="sub">${com.length || de2.length ? `Comparado com a primeira busca depois do fim do mês${feitas.length ? ` (${diaMes(feitas.map(e => e.fechada_em).sort()[0])})` : ''}.` : 'Serve de base. Na próxima busca, o painel mostra o que entrou de novo.'}</div>`;
    return `<section class="card pad" id="cnov" style="display:flex;flex-direction:column;gap:12px"><h2>Resultado da última busca</h2>${corpo}
      ${andando ? `<div class="sub">Busca em andamento em ${plural(andando, 'empresa', 'empresas')}.</div>` : ''}${fechado && problema ? `<div class="sub er-t">${plural(problema, 'empresa não foi conferida', 'empresas não foram conferidas')}: sem procuração, certificado, CNPJ ou erro. Veja na aba Notas.</div>` : ''}</section>`;
  }
  const doCadastro = e => /^[A-Za-z]:[\\/]+(Meu Drive|My Drive)([\\/]|$)/i.test(e?.pasta || '') ? e.pasta : '';

  const painelDe = (escritorio, competencia) => () => chamar('painel', { escritorio, competencia });
  const tela = async function telaNacional(esc, aba) {
    const vez = ++st.vez;
    st.nacional = () => telaNacional(esc, aba);
    st.reexibir = aba === 'notas' ? st.nacional : null;   // formulário não se redesenha sozinho
    const escs = await guardado('escs', () => q(sb.from('escritorios').select('id,nome').order('nome')));
    if (vez !== st.vez) return;
    if (esc !== u.esc) { u.esc = esc; u.sel.clear(); u.busca = ''; u.chip = 'todas'; rel = novoRel(); }
    const nomeEsc = escs.find(e => e.id === esc)?.nome || '';
    let p = null, erro = null, drv = null;
    if (esc && aba !== 'relatorio') try { [p, drv] = await Promise.all([aba === 'notas' ? guardado(`nac|${esc}|${comp()}`, painelDe(esc, comp())) : chamar('painel', { competencia: comp() }), aba === 'config' ? chamar('drive').catch(() => null) : null]); } catch (e) { erro = e; }
    if (vez !== st.vez) return;
    st.nacAndando = !!p?.empresas.some(e => e.pendente && !e.espera_ate);   // busca em andamento: o painel atualiza a cada 10 s

    const topo = (acoes = '') => aba === 'relatorio' ? topoRelatorio(escs, esc) : `${topoImportacao(escs, esc, 'portal', acoes)}
      <div class="tabs"><button type="button" class="tab ${aba === 'notas' ? 'on' : ''}" data-aba="notas">Notas</button><button type="button" class="tab ${aba === 'config' ? 'on' : ''}" data-aba="config">Certificados e rotina</button></div>`;
    const ligarTopo = () => {
      if (aba !== 'relatorio') ligarImportacao(esc);
      else if ($('#resc')) $('#resc').onchange = e => go('#/relatorios?esc=' + e.target.value);
      $('#comp').onchange = e => { st.comp = e.target.value; u.sel.clear(); st.nacional(); };
      $$('[data-aba]').forEach(x => x.onclick = () => { if (x.dataset.aba !== aba) go(`#/importacao?fonte=portal&esc=${esc}${x.dataset.aba === 'config' ? '&aba=config' : ''}`); });
    };

    if (aba === 'relatorio' && esc) return abaRelatorio(vez, topo, ligarTopo, nomeEsc);
    if (!p) {
      await layout(vez, 'importacao', `${topo()}<section class="card pad" style="display:flex;flex-direction:column;gap:8px"><h2>${!esc ? 'Nenhum escritório cadastrado' : erro.fora ? 'Portal Nacional fora do ar' : 'Não foi possível abrir'}</h2>
        <div class="sub">${!esc ? 'Cadastre um escritório para começar.' : erro.fora ? 'O painel não conseguiu falar com a busca das NFS-e. A importação da Sefaz funciona normalmente.' : h(erro.message)}</div></section>`);
      return ligarTopo();
    }
    const E = p.empresas, sit = e => situacao(e, p.tem_a1), conta = k => E.filter(e => sit(e) === k).length, soma = k => E.reduce((s, e) => s + e[k], 0);

    if (aba === 'config') {
      const proprias = E.filter(e => e.ativa && e.acesso === 'proprio'), algum = p.tem_a1 || proprias.some(e => e.tem_a1);
      const aptas = E.filter(e => e.apta), ativas = E.filter(e => e.ativa && e.apta).length;
      await layout(vez, 'importacao', `${topo()}
        <div class="cols" style="grid-template-columns:1fr 1fr">
          <div style="display:flex;flex-direction:column;gap:24px">
            <section class="card pad" style="display:flex;flex-direction:column;gap:14px"><h2>Certificado A1 do escritório</h2><div><span class="pill ${p.tem_a1 ? 'ok' : 'pe'}">${p.tem_a1 ? 'Cadastrado' : 'Não cadastrado'}</span> ${p.tem_a1 && p.a1_validade ? `<span class="sub ${vencendo(p.a1_validade) ? 'er-t' : ''}" style="margin-left:8px">${vence(p.a1_validade)}</span>` : ''}</div>
              <div class="sub">Usado nas empresas com acesso por procuração. Fica cifrado e não volta para a tela; a senha não é guardada.</div>
              <div style="display:flex;gap:10px"><button type="button" class="btn ${p.tem_a1 ? '' : 'p'}" id="a1">${p.tem_a1 ? 'Trocar certificado' : 'Cadastrar certificado'}</button>${p.tem_a1 ? '<button type="button" class="btn del-o" id="a1x">Remover</button>' : ''}</div></section>
            <section class="card pad" style="display:flex;flex-direction:column;gap:14px"><h2>Empresas</h2><div class="sub">${ativas} de ${E.length} habilitadas. Entram todas as que têm CNPJ, inclusive as de serviço sem IE. Para desligar uma, clique no acesso dela na aba Notas.</div>
              <div><button type="button" class="btn" id="todas" ${ativas < aptas.length ? '' : 'disabled'}>Habilitar todas as empresas com CNPJ</button></div></section>
          </div>
          <div style="display:flex;flex-direction:column;gap:24px"><form class="card pad" id="frot" style="display:flex;flex-direction:column;gap:14px"><h2>Busca automática</h2>
            <label class="chk"><input type="checkbox" name="diaria" ${p.diaria ? 'checked' : ''} ${algum ? '' : 'disabled'}>Buscar sozinho nas empresas habilitadas</label>
            <div class="g2"><label class="f">Frequência<select name="frequencia">${Object.entries(FREQ).map(([k, l]) => `<option value="${k}" ${k === p.frequencia ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
              <label class="f">Horário (Brasília)<input type="time" name="horario" required value="${h(p.horario || '08:00')}"></label></div>
            <div class="f" id="bdias">Dias do mês<div id="ldias" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"></div></div>
            <div class="g2"><label class="f" id="bdia">Dia da semana<select name="dia">${DIAS_ISO.map((l, i) => `<option value="${i + 1}" ${p.frequencia === 'semanal' && i + 1 === p.dia_mes ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
              <label class="f">A partir de<input type="date" name="inicia" value="${h(p.inicia_em || '')}"></label></div>
            ${p.diaria && p.proximas?.length ? `<div class="sub">Próximas buscas: ${p.proximas.map(quandoDia).join(' e ')}.</div>` : ''}
            <div class="sub">Cada busca traz tudo o que é novo no portal. Depois é só escolher a competência na aba Notas.</div>
            <div><button class="btn p" ${algum ? '' : 'disabled title="Cadastre o certificado primeiro"'}>Salvar rotina</button></div></form>
          ${cartaoNovidades(E, p.tem_a1)}
          ${drv?.conectado ? '' : '<section class="card pad" id="cpc" style="display:flex;flex-direction:column;gap:14px"></section>'}${cartaoDrive(drv)}</div>
        </div>
        <section class="card tbl-wrap"><div class="pad" style="padding-bottom:8px"><h2>Empresas com certificado próprio</h2></div>${proprias.length ? `<table class="tbl"><thead><tr><th>Cód.</th><th>Empresa</th><th>CNPJ</th><th>Certificado</th><th data-nosort></th></tr></thead><tbody>
          ${proprias.map(e => `<tr><td>${h(e.codigo || '—')}</td><td><b>${h(e.nome)}</b></td><td>${h(e.cnpj)}</td><td data-ord="${e.a1_validade ? new Date(e.a1_validade).getTime() : 0}">${e.tem_a1 ? `<span class="${vencendo(e.a1_validade) ? 'er-t' : ''}">${vence(e.a1_validade)}</span>` : '<span class="pill pe">Falta cadastrar</span>'}</td><td><div class="acts"><button type="button" class="btn s ${e.tem_a1 ? '' : 'p'}" data-acesso="${e.id}">${e.tem_a1 ? 'Trocar' : 'Cadastrar A1'}</button></div></td></tr>`).join('')}</tbody></table>`
          : '<div class="empty">Nenhuma. Na aba Notas, clique no acesso da empresa para trocar de procuração para certificado próprio.</div>'}</section>`);
      ligarTopo();
      $$('[data-acesso]').forEach(x => x.onclick = () => editarAcesso(E.find(e => e.id === x.dataset.acesso)));
      ligarDrive(drv, E.find(e => e.ativa) || E[0], vez);
      cartaoPc(E.find(e => e.ativa) || E[0]);
      const fr = $('#frot');
      let dias = p.frequencia === 'mensal' ? [...(p.dias_mes || [p.dia_mes])] : [1];
      const pintarDias = () => {
        $('#bdias').hidden = fr.frequencia.value !== 'mensal'; $('#bdia').hidden = fr.frequencia.value !== 'semanal';
        $('#ldias').innerHTML = dias.map(d => `<button type="button" class="chip on" data-tira="${d}" ${dias.length > 1 ? `title="Tirar o dia ${d}" aria-label="Tirar o dia ${d}"` : 'disabled'}>Dia ${d}${dias.length > 1 ? ' ×' : ''}</button>`).join('')
          + (dias.length < 10 ? `<select id="maisdia" aria-label="Adicionar dia" style="width:auto"><option value="">+ Adicionar dia</option>${[...Array(31)].map((_, i) => i + 1).filter(d => !dias.includes(d)).map(d => `<option value="${d}">Dia ${d}</option>`).join('')}</select>` : '');
        $$('[data-tira]').forEach(b => b.onclick = () => { dias = dias.filter(d => d !== +b.dataset.tira); pintarDias(); });
        if ($('#maisdia')) $('#maisdia').onchange = ev => { dias = [...dias, +ev.target.value].sort((a, b) => a - b); pintarDias(); };
      };
      pintarDias(); fr.frequencia.onchange = pintarDias;
      fr.onsubmit = ev => { ev.preventDefault(); const k = fr.frequencia.value; agir(fr.querySelector('.btn.p'), 'configurar', { diaria: fr.diaria.checked, frequencia: k, dias_mes: k === 'mensal' ? dias : k === 'semanal' ? [+fr.dia.value] : [1], horario: fr.horario.value.slice(0, 5), inicia_em: fr.inicia.value || null }, 'Rotina salva.'); };
      $('#a1').onclick = trocarCertificado;
      if ($('#a1x')) $('#a1x').onclick = async ev => { const bt = ev.currentTarget; if (await confirmar('Remover o certificado?', 'As empresas por procuração param de ser buscadas. As notas já baixadas continuam no painel.', 'Remover')) agir(bt, 'configurar', { remover: true }, 'Certificado removido.'); };
      $('#todas').onclick = ev => agir(ev.currentTarget, 'empresa', { todas: true }, r => `${plural(r.novos, 'empresa habilitada', 'empresas habilitadas')}.`);
      return;
    }

    // ---- aba Notas ----
    for (const id of [...u.sel]) if (!E.some(e => e.id === id && e.ativa)) u.sel.delete(id);
    const temNotas = e => e.tomadas + e.prestadas > 0, ret = soma('ret_total'), com = E.filter(temNotas).length;
    const proc = E.filter(e => e.ativa && e.acesso !== 'proprio'), prop = E.filter(e => e.ativa && e.acesso === 'proprio');
    const faltaA1 = prop.filter(e => !e.tem_a1).length, vencem = prop.filter(e => e.tem_a1 && vencendo(e.a1_validade)).length;
    const canc = k => soma(k + '_canceladas') ? plural(soma(k + '_canceladas'), 'cancelada', 'canceladas') : 'nenhuma cancelada';
    const passa = { todas: () => true, com: temNotas, tomadas: e => e.tomadas > 0, prestadas: e => e.prestadas > 0, retencao: e => e.ret_total > 0, procuracao: e => e.ativa && e.acesso !== 'proprio', proprio: e => e.ativa && e.acesso === 'proprio' };
    passa.hoje = e => conta1(e) && foiHoje(e); passa.falta = e => conta1(e) && !foiHoje(e);
    const passaChip = e => (passa[u.chip] || (x => sit(x) === u.chip))(e);
    const cel = (e, k) => { if (!e[k] && !e.concluida_em) return '—';
      return `${e[k] ? `<button type="button" class="btn s" data-ver="${k}" data-id="${e.id}" aria-label="Ver notas ${k} de ${h(e.nome)}">${n(e[k])}</button>` : '0'}`; };
    // Canceladas: tomadas e prestadas juntas. Retidos: todos os impostos, de tomadas e prestadas que valem.
    const cancDe = e => e.tomadas_canceladas + e.prestadas_canceladas, analiseDe = e => e.tomadas_em_analise + e.prestadas_em_analise;
    const celCanc = e => { if (!e.concluida_em && !temNotas(e)) return '—'; const x = cancDe(e), y = analiseDe(e);
      return `<span class="${x ? 'er-t' : ''}" title="${plural(e.tomadas_canceladas, 'tomada', 'tomadas')} · ${plural(e.prestadas_canceladas, 'prestada', 'prestadas')}">${x ? `<b>${n(x)}</b>` : '0'}</span>${y ? `<div class="info er-t">${y} em análise</div>` : ''}`; };
    const celRet = e => { if (!e.concluida_em && !temNotas(e)) return '—'; return e.ret_total ? `<b>${real(e.ret_total)}</b><div class="info sub">Tomados ${real(e.ret_tomadas || 0)}<br>Prestados ${real(e.ret_prestadas || 0)}</div>` : real(0); };
    // Entram na conta de "buscadas hoje" as empresas que o painel consegue buscar.
    const conta1 = e => e.ativa && !ehCpf(e) && cnpjOk(e), hojeBr = data(Date.now()), foiHoje = e => !!e.ultima_busca && data(e.ultima_busca) === hojeBr;
    const nHoje = E.filter(e => conta1(e) && foiHoje(e)).length, nFalta = E.filter(e => conta1(e) && !foiHoje(e)).length;
    const podeBuscar = e => temCert(e, p.tem_a1) && e.ativa && cnpjOk(e) && !e.pendente;
    await layout(vez, 'importacao', `${topo(`<button type="button" class="btn p" id="buscar" ${E.some(podeBuscar) ? '' : 'disabled'}>▶ Buscar todas</button>
        <button type="button" class="btn" id="zip" ${com ? '' : 'disabled'}>Baixar ZIP do mês</button>
        <button type="button" class="btn" id="zipc" ${soma('tomadas_canceladas') + soma('prestadas_canceladas') ? '' : 'disabled'}>Cancelamentos</button>
        <button type="button" class="btn" id="rel" ${E.some(e => e.ativa) ? '' : 'disabled'}>Relatório</button>`)}
      ${!E.some(e => e.ativa) || (!p.tem_a1 && proc.length) ? `<section class="card run" style="grid-template-columns:1fr auto"><div><div class="t">${!E.some(e => e.ativa) ? 'Nenhuma empresa habilitada' : 'Falta o certificado A1 deste escritório'}</div><div class="d">${!E.some(e => e.ativa) ? 'Habilite as empresas e cadastre o certificado para buscar as notas.' : 'Sem ele, as empresas por procuração não são buscadas.'}</div></div><button type="button" class="btn s p" data-aba="config">Configurar</button></section>` : ''}
      <section class="kpis">
        ${kpi({ ico: 'ok', cor: com ? 'vd' : 'cz', l: 'Com notas', v: com, de: 'de ' + E.length, attrs: 'data-k="com"', on: u.chip === 'com', sub: 'empresas' })}
        ${kpi({ ico: 'entra', l: 'Tomadas (entrada)', v: soma('tomadas'), attrs: 'data-k="tomadas"', on: u.chip === 'tomadas', sub: canc('tomadas') })}
        ${kpi({ ico: 'sai', l: 'Prestadas (saída)', v: soma('prestadas'), attrs: 'data-k="prestadas"', on: u.chip === 'prestadas', sub: canc('prestadas') })}
        ${kpi({ ico: 'troca', cor: 'az', l: 'Por procuração', v: proc.length, attrs: 'data-k="procuracao"', on: u.chip === 'procuracao', sub: p.tem_a1 ? 'A1 do escritório' + (vencendo(p.a1_validade) ? ' · ' + vence(p.a1_validade) : '') : proc.length ? 'falta o A1 do escritório' : 'nenhuma empresa' })}
        ${kpi({ ico: 'emp', cor: faltaA1 || vencem ? 'am' : prop.length ? 'az' : 'cz', l: 'Certificado próprio', v: prop.length, attrs: 'data-k="proprio"', on: u.chip === 'proprio', sub: [faltaA1 && `${faltaA1} falta cadastrar`, vencem && `${vencem} vencendo`].filter(Boolean).join(' · ') || (prop.length ? 'tudo em dia' : 'nenhuma empresa') })}
      </section>
      <div class="chips"><label class="busca" style="flex:0 1 300px;height:38px"><input id="nq" placeholder="Buscar empresa, código ou CNPJ" aria-label="Buscar empresa" value="${h(u.busca)}"></label>
        <button type="button" class="chip ${u.chip === 'todas' ? 'on' : ''}" data-k="todas">Todas <em>${E.length}</em></button>
        ${ret ? `<button type="button" class="chip ${u.chip === 'retencao' ? 'on' : ''}" data-k="retencao">Com retenção <em>${E.filter(e => e.ret_total > 0).length}</em></button>` : ''}
        <button type="button" class="chip ${u.chip === 'hoje' ? 'on' : ''}" data-k="hoje" title="Empresas consultadas no Portal Nacional hoje">Buscadas hoje <em>${nHoje}</em></button>
        ${nFalta ? `<button type="button" class="chip ${u.chip === 'falta' ? 'on' : ''}" data-k="falta" title="Empresas que ainda não foram consultadas hoje">Falta buscar hoje <em>${nFalta}</em></button>` : ''}
        ${Object.entries(SIT).filter(([k]) => k !== 'cpf' && conta(k)).map(([k, s]) => `<button type="button" class="chip ${u.chip === k ? 'on' : ''}" data-k="${k}"><i class="${s[2]}"></i>${s[1]} <em>${conta(k)}</em></button>`).join('')}</div>
      <div class="card selbar" id="nsel" hidden><span id="nselq"></span><button type="button" class="btn s p" id="nselb">Buscar selecionadas</button><button type="button" class="btn s" id="nsell">Limpar</button></div>
      <section class="card tbl-wrap">${E.length ? `<table class="tbl tnac"><thead><tr><th class="chk-col" data-nosort><input type="checkbox" id="nt" aria-label="Selecionar todas"></th><th>Código</th><th>Empresa</th><th>Acesso</th><th>Situação</th><th class="c">Tomadas</th><th class="c">Prestadas</th><th class="c">Canceladas</th><th class="dir">Retidos</th><th data-nosort></th></tr></thead><tbody>
        ${E.map(e => { const s = sit(e), d = detalhe(e, p.tem_a1);
          return `<tr data-linha="${e.id}" class="${s === 'erro' || s === 'cnpj' ? 'lin-er' : ''}"><td class="chk-col"><input type="checkbox" data-sel="${e.id}" aria-label="Selecionar ${h(e.nome)}" ${podeBuscar(e) ? '' : 'disabled'} ${u.sel.has(e.id) ? 'checked' : ''}></td><td>${h(e.codigo || '—')}</td>
          <td class="nome" data-ord="${h(e.nome)}"><b>${h(e.nome)}</b><div class="info sub">${ehCpf(e) ? 'CPF ' : ''}${h(e.cnpj || 'Sem CNPJ')}</div></td>
          <td data-ord="${e.ativa ? e.acesso : ''}">${!e.ativa || s === 'cpf' ? '—' : `<button type="button" class="acesso" data-acesso="${e.id}" title="Clique para mudar o acesso">${e.acesso === 'proprio' ? `<span class="pill ${e.tem_a1 ? 'mu' : 'pe'}">Certificado próprio</span><div class="info ${e.tem_a1 && vencendo(e.a1_validade) ? 'er-t' : 'sub'}">${e.tem_a1 ? vence(e.a1_validade) : 'falta cadastrar'}</div>` : '<span class="pill cont">Procuração</span><div class="info sub">pelo A1 do escritório</div>'}</button>`}</td>
          <td data-ord="${SIT[s][1]}">${s === 'cpf' ? '<span title="Cadastro com CPF: não importa do Portal Nacional">—</span>' : `<span class="pill ${SIT[s][0]}">${SIT[s][1]}</span>${novasDe(e) ? ` <span class="pill pe" title="Entrou depois da primeira busca do mês fechado">${plural(novasDe(e), 'nova', 'novas')} em ${diaMes(e.novas_em)}</span>` : ''}${e.canceladas_depois ? ` <span class="pill pe" title="Cancelada depois da primeira busca do mês fechado">${plural(e.canceladas_depois, 'cancelada', 'canceladas')} depois</span>` : ''}`}${d ? `<div class="info sub" title="${h(d)}">${h(d)}</div>` : ''}${conta1(e) ? `<div class="info sub">${e.ultima_busca ? 'Última busca: ' + quando(e.ultima_busca) : 'Ainda não buscada'}</div>` : ''}</td>
          <td class="c" data-ord="${e.tomadas}">${cel(e, 'tomadas')}</td><td class="c" data-ord="${e.prestadas}">${cel(e, 'prestadas')}</td>
          <td class="c" data-ord="${cancDe(e)}">${celCanc(e)}</td><td class="dir" data-ord="${e.ret_total}">${celRet(e)}</td>
          <td><div class="acts">${s === 'cpf' ? '' : s === 'cnpj' ? `<a class="btn s p" style="display:inline-flex;align-items:center;text-decoration:none" href="#/empresa/${e.id}">Corrigir cadastro</a>` : !e.ativa ? `<button type="button" class="btn s" data-liga="${e.id}" ${e.apta ? '' : 'disabled'}>Habilitar</button>`
            : e.acesso === 'proprio' && !e.tem_a1 ? `<button type="button" class="btn s p" data-acesso="${e.id}">Cadastrar A1</button>`
            : e.status === 'procuracao' && !e.pendente ? `<button type="button" class="btn s" data-buscar="${e.id}">Buscar</button><button type="button" class="btn s p" data-acesso="${e.id}" data-comecar="proprio">Usar A1 da empresa</button>`
            : `<button type="button" class="btn s" data-buscar="${e.id}" ${podeBuscar(e) ? '' : 'disabled'}>Buscar</button><button type="button" class="btn s" data-zip="${e.id}" ${temNotas(e) ? '' : 'disabled'} title="Baixar os XMLs desta empresa">XMLs</button>`}</div></td></tr>`; }).join('')}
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
    const buscar = (bt, ids) => agir(bt, 'buscar', { empresas: ids, competencia: comp() }, r => r.novos ? `${plural(r.novos, 'empresa entrou', 'empresas entraram')} na fila.${r.esperam ? ` ${plural(r.esperam, 'foi consultada', 'foram consultadas')} há menos de 1 hora e ${r.esperam === 1 ? 'espera' : 'esperam'} até ${hora(r.ate)}.` : ''}` : 'Nenhuma busca nova entrou na fila.');
    $('#nq').oninput = e => { u.busca = e.target.value; filtrar(); };
    $$('[data-k]').forEach(b => b.onclick = () => { u.chip = u.chip === b.dataset.k ? 'todas' : b.dataset.k; st.nacional(); });
    $$('[data-sel]').forEach(c => c.onchange = () => { c.checked ? u.sel.add(c.dataset.sel) : u.sel.delete(c.dataset.sel); pintarSel(); });
    if ($('#nt')) $('#nt').onchange = ev => { $$('[data-sel]').filter(c => !c.disabled && !c.closest('tr').hidden).forEach(c => { c.checked = ev.target.checked; c.checked ? u.sel.add(c.dataset.sel) : u.sel.delete(c.dataset.sel); }); pintarSel(); };
    $('#nsell').onclick = () => { u.sel.clear(); $$('[data-sel]').forEach(c => { c.checked = false; }); pintarSel(); };
    $('#nselb').onclick = async ev => { if (await buscar(ev.currentTarget, [...u.sel])) { u.sel.clear(); st.nacional(); } };
    $('#buscar').onclick = ev => buscar(ev.currentTarget, null);
    $('#zip').onclick = () => baixar('arquivos', {}, `nfse-${comp()}.zip`);
    $('#zipc').onclick = () => baixar('arquivos', { lote: 'cancelamentos' }, `nfse-cancelamentos-${comp()}.zip`);
    // Leva para o relatório as empresas marcadas; sem marcar nenhuma, vão todas.
    $('#rel').onclick = () => { rel.sel = u.sel.size ? new Set(u.sel) : null; go('#/relatorios?esc=' + esc); };
    $$('[data-buscar]').forEach(b => b.onclick = () => buscar(b, [b.dataset.buscar]));
    $$('[data-zip]').forEach(b => b.onclick = () => { const e = achar(b.dataset.zip); baixar('arquivos', { empresa: e.id }, `nfse-${e.codigo || String(e.cnpj || '').replace(/\D/g, '')}-${comp()}.zip`); });
    $$('[data-ver]').forEach(b => b.onclick = () => verNotas(achar(b.dataset.id), b.dataset.ver));
    $$('[data-liga]').forEach(b => b.onclick = () => { const e = achar(b.dataset.liga); agir(b, 'empresa', { empresa: e.id, ativa: true }, 'Empresa habilitada.'); });
    $$('[data-acesso]').forEach(b => b.onclick = () => editarAcesso(achar(b.dataset.acesso), b.dataset.comecar));
  };
  tela.destinoSefaz = destinoSefaz;
  return tela;
}
