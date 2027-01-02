import { cnpjValido } from './cnpj.js?v=202701020050';
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js?v=202701020050';
import { criarTelaNacional } from './nacional.js?v=202701020050';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
// Toda gravação feita pelo painel joga fora os dados guardados (guardado()), para a tela seguinte vir atualizada.
{
  const from = sb.from.bind(sb), rpc = sb.rpc.bind(sb);
  sb.from = t => { const c = from(t); for (const m of ['insert', 'update', 'upsert', 'delete']) { const f = c[m]; c[m] = (...a) => { limparCache(); return f.apply(c, a); }; } return c; };
  sb.rpc = (nome, ...a) => { if (!['nacional_resumo', 'extensao_login_ler'].includes(nome)) limparCache(); return rpc(nome, ...a); };
}
const root = document.getElementById('root');

// ---------- constantes ----------
const OBRIG = [
  ['impt_nfs', 'Impt. Sefaz'], ['impt_nacional', 'Impt. Portal'], ['apuracao', 'Apuração'], ['pgdas', 'PGDAS'],
  ['efd_icms_ipi', 'EFD ICMS IPI'], ['efd_contrib', 'EFD Contrib.'], ['mit', 'MIT'], ['efd_reinf', 'EFD Reinf'],
];
// Impt. Portal não vem do cadastro: vale para as empresas habilitadas no Portal Nacional.
const OBRIG_CAD = OBRIG.filter(([k]) => k !== 'impt_nacional');
const REGIMES = { simples: 'Simples', presumido: 'Presumido', real: 'Real', mei: 'MEI', outro: 'Outro' };
const ST_ENT = { ok: ['ok', 'OK'], pendente: ['pe', 'Pend.'], atrasado: ['er', 'Atraso'], na: ['na', '—'], semmov: ['sm', 'Sem mov.'] };
const CICLO = { pendente: 'ok', ok: 'na', na: 'atrasado', atrasado: 'pendente', semmov: 'ok' };
const FEITO = s => s === 'ok' || s === 'semmov';   // conta como entregue
const ST_DL = {
  fila: ['pe', 'Na fila'], processando: ['pe', 'Baixando'], concluido: ['ok', 'OK'],
  sem_notas: ['pe', 'Sem notas'], erro: ['er', 'Erro'],
};
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#142744" stroke-width="2" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M12 12v6"/><path d="M9 15l3 3 3-3"/></svg>';

// ---------- estado ----------
const st = { session: null, perfil: null, comp: compPadrao(), vez: 0, cache: new Map(), partes: new Map(), fEsc: {}, reexibir: null };
const selecao = {};   // empresas marcadas em cada escritório (IEs), para o botão Baixar selecionadas

function compPadrao() { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return iso(d); }
function iso(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; }
function compNome(c) { const [y, m] = c.split('-'); return `${['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][+m - 1]}/${y}`; }
function compOpcoes() {
  const out = []; const d = new Date(); d.setDate(1);
  for (let i = 0; i < 13; i++) { out.push(iso(d)); d.setMonth(d.getMonth() - 1); }
  return out.map(c => `<option value="${c}" ${c === st.comp ? 'selected' : ''}>${compNome(c)}</option>`).join('');
}

// ---------- utilidades ----------
const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = s => root.querySelector(s);
const $$ = s => [...root.querySelectorAll(s)];
const n = v => Number(v || 0).toLocaleString('pt-BR');
const quando = t => {
  if (!t) return '—';
  const d = new Date(t), hoje = new Date();
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === hoje.toDateString()) return `hoje, ${hm}`;
  const ontem = new Date(hoje); ontem.setDate(hoje.getDate() - 1);
  if (d.toDateString() === ontem.toDateString()) return `ontem, ${hm}`;
  return d.toLocaleDateString('pt-BR') + ' ' + hm;
};
const mascCpf = c => { const d = String(c || '').replace(/\D/g, ''); return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : h(c); };
function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 3500);
}
async function q(promise) {
  const { data, error } = await promise;
  if (error) { console.error(error); toast('Erro: ' + error.message); throw error; }
  return data;
}
// O Supabase devolve no máximo 1.000 linhas por consulta. Aqui busca de 1.000 em 1.000 até acabar,
// para os números do painel não ficarem errados (sem aviso) quando houver mais empresas e downloads.
// "montar" devolve a consulta nova a cada página; ela precisa ter uma ordem fixa (por isso o .order('id')).
async function todos(montar) {
  const tudo = [];
  for (let de = 0; ; de += 1000) {
    const parte = await q(montar().range(de, de + 999));
    tudo.push(...parte);
    if (parte.length < 1000) return tudo;
  }
}
const eAdmin = () => st.perfil?.papel === 'admin';

// Janela para editar os dados do escritório. Devolve true se salvou.
function editarEscritorio(es) {
  return new Promise(resolve => {
    const fundo = document.createElement('div');
    fundo.className = 'modal-fundo';
    fundo.innerHTML = `<form class="card modal" role="dialog" aria-modal="true" aria-labelledby="et">
      <h2 id="et" style="font-size:18px">Editar escritório</h2>
      <label class="f">Nome<input name="nome" required value="${h(es.nome)}"></label>
      <label class="f">CNPJ<input name="cnpj" value="${h(es.cnpj)}"></label>
      <label class="f">E-mail de contato<input name="email_contato" type="email" value="${h(es.email_contato)}"></label>
      <div class="sub">O login da Sefaz desse escritório fica em <a href="#/importacao?esc=${es.id}&aba=config">Importação, Sefaz, Acesso e rotina</a>.</div>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="ecanc">Cancelar</button><button type="submit" class="btn p">Salvar</button></div>
    </form>`;
    document.body.appendChild(fundo);
    const form = fundo.querySelector('form'); form.nome.focus();
    const fechar = ok => { fundo.remove(); resolve(ok); };
    fundo.querySelector('#ecanc').onclick = () => fechar(false);
    fundo.querySelector('a').onclick = () => fechar(false);
    fundo.onclick = e => { if (e.target === fundo) fechar(false); };
    form.onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(form);
      await q(sb.from('escritorios').update({ nome: fd.get('nome').trim(), cnpj: fd.get('cnpj') || null, email_contato: fd.get('email_contato') || null }).eq('id', es.id));
      limparCache(); toast('Escritório atualizado.'); fechar(true);
    };
  });
}

// Pede a senha de quem está logado antes de uma exclusão. Devolve true só se a senha estiver certa.
function confirmarComSenha(titulo, texto) {
  return new Promise(resolve => {
    const fundo = document.createElement('div');
    fundo.className = 'modal-fundo';
    fundo.innerHTML = `<form class="card modal" role="dialog" aria-modal="true" aria-labelledby="mt">
      <h2 id="mt" style="font-size:18px">${h(titulo)}</h2>
      <div class="msg err">${h(texto)}</div>
      <label class="f">Digite sua senha para confirmar<input type="password" name="senha" required autocomplete="current-password"></label>
      <div class="sub" id="merr" style="color:var(--err-t)"></div>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="mcanc">Cancelar</button><button type="submit" class="btn del">Excluir</button></div>
    </form>`;
    document.body.appendChild(fundo);
    const form = fundo.querySelector('form'), inp = form.senha;
    inp.focus();
    const fechar = ok => { fundo.remove(); resolve(ok); };
    fundo.querySelector('#mcanc').onclick = () => fechar(false);
    fundo.onclick = e => { if (e.target === fundo) fechar(false); };
    form.onsubmit = async e => {
      e.preventDefault();
      const bt = form.querySelector('.del'); bt.disabled = true; bt.textContent = 'Conferindo…';
      st.reautenticando = true;
      const { error } = await sb.auth.signInWithPassword({ email: st.session.user.email, password: inp.value });
      setTimeout(() => { st.reautenticando = false; }, 500);
      if (error) { bt.disabled = false; bt.textContent = 'Excluir'; fundo.querySelector('#merr').textContent = 'Senha incorreta.'; inp.value = ''; inp.focus(); return; }
      fechar(true);
    };
  });
}
const go = r => { location.hash = r; };

// ---------- layout ----------
// Menu, computadores, alertas e o download que está rodando. Passados 60 s, mostra o que tem e renova por trás.
function carregarMenu(forcar = false) {
  if (!forcar && st.menuP) { if (Date.now() - st.menuEm >= 60000) renovarMenu().then(mudou => mudou && redesenhar()); return st.menuP; }
  st.menuEm = Date.now(); st.principal = null;
  return st.menuP = buscarMenu();
}
// Devolve true se algo do menu mudou.
function renovarMenu() {
  const antes = st.menuTxt, p0 = st.menuP; st.menuEm = Date.now();
  return buscarMenu().then(m => { if (st.menuP !== p0) return false; st.menuP = Promise.resolve(m); return st.menuTxt !== antes; }).catch(() => false);
}
// Versão mais nova da extensão: muda pouco, vale 10 min.
function versaoPrincipal() {
  if (st.principal && Date.now() - st.principal.em < 600e3) return st.principal.p;
  const p = Promise.all([sb.from('extensao_versoes').select('versao').eq('principal', true).maybeSingle(), versaoPublicada()])
    .then(([r, pub]) => pub?.versao && (!r?.data?.versao || cmpVer(pub.versao, r.data.versao) > 0) ? pub.versao : r?.data?.versao || null);
  st.principal = { em: Date.now(), p }; p.catch(() => { st.principal = null; });
  return p;
}
const txtPcs = pcs => JSON.stringify(pcs.map(p => ({ ...p, ultimo_sinal: pcOnline(p) })));   // o sinal muda todo minuto; só importa online/offline
function buscarMenu() {
  return (async () => {
    const desde = new Date(Date.now() - 12 * 3600e3).toISOString();
    const [al, pcsR, principal, exeR] = await Promise.all([
      sb.from('alertas').select('id', { count: 'exact', head: true }).is('resolvido_em', null),
      sb.from('computadores').select('*').order('nome'),
      versaoPrincipal(),
      sb.from('execucoes').select('id,escritorio_id,status,pc_id,ie,competencia,solicitada_em,iniciada_em,escritorios(nome)')
        .in('status', ['pendente', 'rodando', 'aguardando_pc']).gte('solicitada_em', desde).order('solicitada_em', { ascending: false }).limit(10),
    ]);
    // 1/12/2026: um cartão para cada execução rodando (vários computadores ao mesmo tempo).
    const exes = exeR?.data || [];
    const vivos = await Promise.all(exes.filter(x => ['rodando', 'pendente'].includes(x.status)).map(async rod => {   // andamento: empresas terminadas / empresas do pedido
      const [dl, tot] = await Promise.all([
        sb.from('downloads').select('empresa_id,status,mensagem,atualizado_em').eq('execucao_id', rod.id).order('atualizado_em').limit(1000),
        sb.from('empresas').select('id', { count: 'exact', head: true }).eq('escritorio_id', rod.escritorio_id).eq('ativa', true).not('ie', 'is', null),
      ]);
      const lista = dl?.data || [], ehDf = d => /^DF\b|Agênci@Net/.test(d.mensagem || '');
      const porEmp = {};
      for (const d of lista) if (!ehDf(d)) (porEmp[d.empresa_id] = porEmp[d.empresa_id] || []).push(d);
      const feitas = Object.values(porEmp).filter(l => l.every(d => !['fila', 'processando'].includes(d.status))).length;
      const dfFila = new Set(lista.filter(d => ehDf(d) && ['fila', 'processando'].includes(d.status)).map(d => d.empresa_id)).size;
      const aguardandoOrganizador = lista.filter(d => d.status === 'processando' && /^ZIP baixado\. Aguardando o organizador/i.test(d.mensagem || '')).length;
      const doPedido = (rod.ie || '').split(',').filter(Boolean), deGoias = doPedido.filter(x => x.replace(/\D/g, '').length < 14);   // CNPJ = DF, contado à parte
      const total = rod.ie ? (deGoias.length || doPedido.length) : (tot?.count || 0);
      return { exe: rod, feitas, total: Math.max(total, feitas), fora: doPedido.length > 1 ? Math.max(0, (tot?.count || 0) - total) : 0, dfFila, aguardandoOrganizador, ult: lista.at(-1) || null };
    }));
    // Download andando de verdade: teve novidade (ou foi pedido) nos últimos 15 min. Só aí o painel atualiza a cada 10 s.
    st.andando = vivos.some(v => Date.now() - new Date(v.ult?.atualizado_em || v.exe.iniciada_em || v.exe.solicitada_em) < 15 * 60000);
    const m = { alertas: al?.count || 0, pcs: pcsR?.data || [], principal, exes, vivos };
    st.menuTxt = JSON.stringify({ ...m, pcs: txtPcs(m.pcs) });
    return m;
  })();
}

// Troca de tela instantânea: mantém o menu e mostra "carregando" enquanto busca os dados
// (só aparece se demorar mais de 150 ms; com dados guardados a tela nova já abre direto)
function mostrarCarregando() {
  clearTimeout(st.espera);
  st.espera = setTimeout(pintarCarregando, 150);
  root.querySelector('#side')?.classList.remove('open');
}
function pintarCarregando() {
  const m = root.querySelector('main');
  if (m) m.innerHTML = '<div class="esq"><i></i><i></i><i></i><i></i></div><div class="empty" style="padding:40px">Carregando…</div>';
}

const ic = d => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const ICO = {
  painel: 'M3 12l9-8 9 8M5 10v10h14V10', entregas: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', escritorios: 'M4 21V5h10v16M14 9h6v12M8 9h2M8 13h2M8 17h2',
  alertas: 'M12 3l9 16H3zM12 10v4M12 17h.01', acesso: 'M7 11V7a5 5 0 0110 0v4M5 11h14v10H5z', atualizacoes: 'M12 3v12M7 10l5 5 5-5M4 21h16',
  certificados: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  rotina: 'M12 7v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18z', relatorios: 'M4 21V10M10 21V4M16 21v-8M21 21H3', importacao: 'M12 3v11M8 10l4 4 4-4M4 14v6h16v-6',
};
const haQuanto = t => {
  if (!t) return '—';
  const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60000));
  return m < 1 ? 'agora' : m < 60 ? `há ${m} min` : m < 1440 ? `há ${Math.round(m / 60)} h` : `há ${Math.round(m / 1440)} d`;
};
// Cada tela pega um número ao começar; se outra tela começou depois, a antiga não desenha por cima.
const CANCELADA = 'tela-cancelada';
window.addEventListener('unhandledrejection', e => { if (e.reason === CANCELADA) e.preventDefault(); });

// Menu lateral e faixas do topo (verificação, execuções em andamento, fila).
function partesDoMenu(m, ativo) {
  const pcs = m.pcs;
  const atrasados = m.principal ? pcs.filter(p => desatualizado(p, m.principal)).length : 0;
  const parados = pcs.filter(p => p.verificacao_desde && pcOnline(p));
  const itens = eAdmin()
    ? [['#/', 'Painel geral', 'painel'], ['#/entregas', 'Atividades mensais', 'entregas'], ['#/escritorios', 'Escritórios', 'escritorios'], ['#/importacao', 'Importação', 'importacao'], ['#/relatorios', 'Relatórios importação', 'relatorios'],
       ['#/alertas', 'Alertas', 'alertas'], ['#/atualizacoes', 'Atualizações', 'atualizacoes'], ['#/certificados', 'Certificados', 'certificados']]
    : [['#/entregas', 'Atividades mensais', 'entregas'], ['#/escritorio/' + st.perfil.escritorio_id, 'Meu escritório', 'escritorios'], ['#/importacao', 'Importação', 'importacao'], ['#/relatorios', 'Relatórios importação', 'relatorios'],
       ['#/alertas', 'Alertas', 'alertas'], ['#/rotina/' + st.perfil.escritorio_id, 'Rotina automática', 'rotina']];
  st.itensMenu = itens;
  const estadoPc = p => !pcOnline(p) ? 'offline' : p.verificacao_desde ? 'verificação' :
    m.exes.some(x => x.status === 'rodando' && x.pc_id === p.id) ? 'em andamento' : 'livre';
  const lado = `
      <div class="brand"><i>${ICON}</i>Automação de Notas</div>
      <nav class="nav">${itens.map(([href, label, k]) =>
        `<a href="${href}" class="${k === ativo ? 'on' : ''}">${ic(ICO[k])}<span>${label}</span>${k === 'alertas' && m.alertas ? ` <span class="badge">${m.alertas}</span>` : ''}${k === 'atualizacoes' && atrasados ? ` <span class="badge" style="background:var(--gold)">${atrasados}</span>` : ''}</a>`).join('')}</nav>
      <div class="me">
        ${pcs.length ? `<div class="me-t">Computadores</div><div class="pcs">${pcs.map(p => `<div title="Último sinal: ${h(quando(p.ultimo_sinal))}"><span class="dot ${pcOnline(p) ? 'on' : ''}"></span>${h(p.nome)}<small>${estadoPc(p)}</small></div>`).join('')}</div>` : ''}
        <div ${pcs.length ? 'style="border-top:1px solid #34507E;padding-top:8px"' : ''}>${h(st.perfil.nome || st.perfil.email)}</div>
        <button type="button" id="sair">Sair</button>
      </div>`;
  const fila = m.exes.filter(x => x.status === 'aguardando_pc');
  const pcPorId = id => pcs.find(p => p.id === id);
  const faixaVivo = (m.vivos || []).map(v => {
    const pc = pcPorId(v.exe.pc_id);
    const offline = !!pc && !pcOnline(pc);
    const semNovidade = v.ult && Date.now() - new Date(v.ult.atualizado_em) > 15 * 60000;
    const titulo = offline ? 'Computador offline' : v.exe.status === 'pendente' ? 'Aguardando início' :
      v.aguardandoOrganizador ? 'ZIPs aguardando o Organizador' : 'Execução em andamento';
    const orientacao = offline ? `Abra o Chrome em ${h(pc.nome)} e confirme que a extensão está ativa.` :
      semNovidade ? 'Sem novidade há mais de 15 min. Confira o computador.' : '';
    return `<div class="card run"><div class="spin${offline || v.exe.status === 'pendente' ? ' pausado' : ''}" aria-hidden="true"></div><div style="min-width:0">
        <div class="t">${titulo} · ${h(v.exe.escritorios?.nome || '')}${pc ? ' · ' + h(pc.nome) : ''}${v.exe.competencia ? ' · ' + compNome(v.exe.competencia) : ''}</div>
        <div class="d">${v.total ? `${v.feitas} de ${v.total} ${v.total === 1 ? 'empresa terminada' : 'empresas terminadas'}` : 'Aguardando dados da execução'}${v.fora ? ` · as outras ${v.fora} não serão refeitas` : ''}${v.aguardandoOrganizador ? ` · ${v.aguardandoOrganizador} ${v.aguardandoOrganizador === 1 ? 'download aguarda' : 'downloads aguardam'} o Organizador` : ''}${v.dfFila ? ` · DF: ${v.dfFila} na fila do Agênci@Net` : ''}${v.ult ? ` · última novidade ${haQuanto(v.ult.atualizado_em)}${v.ult.mensagem ? ': ' + h(v.ult.mensagem) : ''}` : ''}</div>
        ${orientacao ? `<div class="d"><b>${orientacao}</b></div>` : ''}
        <div class="pb"><span style="width:${v.total ? Math.round(v.feitas / v.total * 100) : 3}%"></span></div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn s lk" href="#/rotina/${v.exe.escritorio_id}?execucao=${encodeURIComponent(v.exe.id)}">Ver detalhes</a><button type="button" class="btn s del-o" data-cancelar-exe="${v.exe.id}" data-nome="${h(v.exe.escritorios?.nome || '')}" title="Cancela só este pedido">Cancelar</button></div></div>`; }).join('');
  const grupos = {};
  for (const x of fila) { const k = x.escritorio_id + '|' + x.pc_id; (grupos[k] = grupos[k] || { x, n: 0 }).n++; }
  const faixaFila = fila.length ? `<div class="sub">Na fila: ${Object.values(grupos).map(({ x, n }) => {
    const pc = pcPorId(x.pc_id);
    return `${h(x.escritorios?.nome || '')} aguardando ${h(pc?.nome || 'o computador')}${pc && !pcOnline(pc) ? ' (offline)' : ''}${n > 1 ? ` (${n} pedidos)` : ''}`;
  }).join(' · ')}</div>` : '';
  const faixas = parados.map(p => `<div class="card faixa-err"><b>${h(p.nome)} parou na verificação "Confirme que é humano".</b> Entre por acesso remoto nele e clique na caixinha da aba da Sefaz; o download continua sozinho.</div>`).join('') + faixaVivo + faixaFila;
  return { lado, faixas };
}
async function cancelarExe(id) {
  await q(sb.from('execucoes').update({ status: 'falhou', finalizada_em: new Date().toISOString() }).eq('id', id).in('status', ['pendente', 'aguardando_pc', 'rodando']));
  await q(sb.from('downloads').update({ status: 'erro', mensagem: 'Cancelado pelo painel' }).eq('execucao_id', id).in('status', ['fila', 'processando']));
}
document.addEventListener('click', async ev => {
  const bt = ev.target.closest('[data-cancelar-exe]'); if (!bt) return;
  if (!await confirmar('Cancelar este pedido?', `${bt.dataset.nome}: o computador para em até 1 minuto. Se estiver desligado, não retoma quando ligar. O que já foi importado continua guardado.`, 'Sim, cancelar pedido')) return;
  const id = bt.dataset.cancelarExe;
  try {
    await cancelarExe(id);
  } catch (_) { return; }
  toast('Pedido cancelado.'); limparCache();
  if (st.reexibir) atualizarSozinho(true); else renovarFaixas().catch(() => {});
});
// Telas com formulário (rotina, cadastro) não se redesenham: nelas só o menu e as faixas se atualizam.
async function renovarFaixas() {
  atualizouEm = Date.now();
  if (!await renovarMenu() || st.reexibir || !$('#faixas')) return;
  const { lado, faixas } = partesDoMenu(await st.menuP, st.ativo);
  $('#side').innerHTML = lado; $('#faixas').innerHTML = faixas; $('#sair').onclick = async () => { await sb.auth.signOut(); };
}

async function layout(vez, ativo, conteudo) {
  const m = await carregarMenu();
  if (vez !== st.vez) throw CANCELADA;
  clearTimeout(st.espera); st.desenhouEm = Date.now(); st.ativo = ativo;
  const { lado, faixas } = partesDoMenu(m, ativo);
  const topo = `<div class="topbar">
        <button type="button" class="btn menu-btn" id="menu" aria-label="Abrir menu">☰</button>
        <button type="button" class="busca" id="abrirBusca" title="Buscar em todo o painel (Ctrl K)">${ic('M21 21l-4.3-4.3M11 18a7 7 0 100-14 7 7 0 000 14z')}<span>Buscar empresa, CNPJ, IE, escritório ou tela…</span><kbd>Ctrl K</kbd></button>
        ${st.reexibir ? `<button type="button" class="vivo" id="vivo" title="Esta tela se atualiza sozinha a cada 30 segundos. Clique para atualizar agora."><i></i><span>Ao vivo · ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span></button>` : ''}
        <button type="button" class="ico" id="tema" title="Modo claro / escuro" aria-label="Modo claro ou escuro">${document.documentElement.dataset.tema === 'escuro' ? '☀' : '☾'}</button>
        <button type="button" class="ico" id="ajuda" title="Como usar o painel" aria-label="Ajuda">?</button>
      </div>`;
  if (!root.querySelector('.app')) root.innerHTML = '<div class="app"><aside class="side" id="side"></aside><main></main></div>';
  $('#side').innerHTML = lado;
  root.querySelector('main').innerHTML = `${topo}
      <div id="faixas" style="display:contents">${faixas}</div>
      ${conteudo}`;
  $('#sair').onclick = async () => { await sb.auth.signOut(); };
  $('#menu').onclick = () => $('#side').classList.toggle('open');
  $('#abrirBusca').onclick = abrirBusca;
  $('#ajuda').onclick = abrirAjuda;
  $('#tema').onclick = () => {
    const t = document.documentElement.dataset.tema === 'escuro' ? 'claro' : 'escuro';
    document.documentElement.dataset.tema = t; gravarLocal('automacao-tema', t); $('#tema').textContent = t === 'escuro' ? '☀' : '☾';
  };
  if ($('#vivo')) $('#vivo').onclick = () => atualizarSozinho(true);
  ligarOrdenacao(); animarNumeros();
  return true;
}

// ---------- atualização automática (sem F5) ----------
// Só nas telas de acompanhamento (painel, escritório, entregas, alertas). Não mexe na tela enquanto
// a pessoa digita, escolhe numa lista ou está com uma janela aberta.
// 3.13.12: antes pulava sempre que uma lista (ex.: competência) continuava com o foco, e só o F5 resolvia.
// Agora só espera se a pessoa mexeu na tela há menos de 10 s. Com download em andamento, atualiza a cada 10 s.
let mexeuEm = 0, atualizouEm = Date.now();
['keydown', 'input', 'pointerdown', 'wheel'].forEach(ev => document.addEventListener(ev, () => { mexeuEm = Date.now(); }, { passive: true, capture: true }));
async function atualizarSozinho(forcar = false) {
  if (!st.reexibir || !st.session) return;
  if (!forcar && (document.hidden || document.querySelector('.modal-fundo') || Date.now() - mexeuEm < 10000 || root.querySelector('details[open]'))) return;
  atualizouEm = Date.now();
  const chaves = [...st.cache].filter(([, c]) => c.vez === st.vez);
  if (!forcar && chaves.length) {   // busca de novo o que a tela usa e só redesenha se algo mudou (ou a cada 3 min, por causa dos "há X min")
    const vez = st.vez;
    const mudou = await Promise.all([renovarMenu(), ...chaves.map(([k, c]) => renovar(k, c))]);
    if (vez !== st.vez) return;
    if (mudou.some(Boolean) || Date.now() - (st.desenhouEm || 0) > 180e3) return redesenhar();
    const rel = $('#vivo span'); if (rel) rel.textContent = 'Ao vivo · ' + new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return;
  }
  limparCache(); carregarMenu(true);
  st.quieto = !forcar;
  try { await st.reexibir(); } catch (e) { if (e !== CANCELADA) console.error(e); } finally { st.quieto = false; }
}
// Redesenha a tela aberta com os dados já renovados. Espera se a pessoa está digitando ou com uma janela aberta.
function redesenhar() {
  clearTimeout(st.redesenho);
  st.redesenho = setTimeout(async () => {
    if (!st.reexibir || !st.session) return;
    const campo = document.activeElement?.matches?.('main input:not([type=checkbox]),main select,main textarea') && Date.now() - mexeuEm < 10000;
    if (campo || document.querySelector('.modal-fundo') || root.querySelector('details[open]')) { st.redesenho = setTimeout(redesenhar, 3000); return; }
    st.quieto = true;
    try { await st.reexibir(); } catch (e) { if (e !== CANCELADA) console.error(e); } finally { st.quieto = false; }
  }, 80);
}
setInterval(() => {
  if (Date.now() - atualizouEm >= (st.andando || st.nacAndando ? 10000 : 30000)) { if (st.reexibir) atualizarSozinho(); else if (st.session && !document.hidden) renovarFaixas().catch(() => {}); }
}, 10000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (st.menuEm || 0) > 30000) atualizarSozinho(); });

// ---------- busca rápida (Ctrl K) ----------
const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function carregarIndice() {
  if (st.indice && Date.now() - st.indiceEm < 5 * 60000) return st.indice;
  st.indiceEm = Date.now();
  st.indice = Promise.all([
    todos(() => sb.from('empresas').select('id,razao_social,cnpj,ie,codigo,escritorio_id').eq('ativa', true).order('id')),
    q(sb.from('escritorios').select('id,nome').order('nome')),
  ]).then(([emps, escs]) => {
    const nome = Object.fromEntries(escs.map(e => [e.id, e.nome]));
    return { escs, emps: emps.map(e => ({ ...e, esc: nome[e.escritorio_id] || '', t: semAcento([e.razao_social, e.codigo, e.ie, e.cnpj].join(' ')), dig: [e.ie, e.cnpj].map(x => String(x || '').replace(/\D/g, '')).join(' ') })) };
  });
  st.indice.catch(() => { st.indice = null; });
  return st.indice;
}
function abrirBusca() {
  if (document.querySelector('.modal-fundo')) return;
  const fundo = document.createElement('div'); fundo.className = 'modal-fundo alto';
  fundo.innerHTML = `<div class="card pal" role="dialog" aria-modal="true" aria-label="Busca rápida">
    <input id="palq" type="text" placeholder="Digite o nome, código, CNPJ ou IE da empresa, um escritório ou uma tela" autocomplete="off" spellcheck="false">
    <div id="pall"></div><div class="pal-pe">↑ ↓ escolher · Enter abrir · Esc fechar</div></div>`;
  document.body.appendChild(fundo);
  const inp = fundo.querySelector('#palq'), lista = fundo.querySelector('#pall');
  let itens = [], pos = 0, idx = null;
  const fechar = () => { fundo.remove(); };
  const desenhar = () => {
    lista.innerHTML = itens.length ? itens.map((it, i) => `<button type="button" class="it ${i === pos ? 'on' : ''}" data-i="${i}"><b>${it.ico}</b><span>${h(it.nome)}</span><small>${h(it.info || '')}</small></button>`).join('')
      : `<div class="empty" style="padding:20px">${idx ? 'Nada encontrado.' : 'Carregando empresas…'}</div>`;
    lista.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const buscar = () => {
    const t = semAcento(inp.value.trim()), dig = t.replace(/\D/g, '');
    const telas = (st.itensMenu || []).map(([href, nome]) => ({ ico: '▸', nome: 'Ir para ' + nome, info: 'tela', ir: href }));
    itens = [];
    if (!t) itens = telas;
    else if (idx) {
      const emps = idx.emps.filter(e => e.t.includes(t) || (dig.length >= 3 && e.dig.includes(dig))).slice(0, 8);
      itens.push(...emps.map(e => ({ ico: '🏢', nome: e.razao_social, info: [e.esc, e.ie ? 'IE ' + e.ie : ''].filter(Boolean).join(' · '), ir: '#/empresa/' + e.id })));
      if (emps.length === 1 && emps[0].ie) itens.push({ ico: '▶', nome: 'Baixar as notas de ' + emps[0].razao_social, info: compNome(st.comp), fazer: () => pedirExecucao(emps[0].escritorio_id, emps[0].ie) });
      if (eAdmin()) itens.push(...idx.escs.filter(e => semAcento(e.nome).includes(t)).slice(0, 4).map(e => ({ ico: '🗂', nome: e.nome, info: 'escritório', ir: '#/escritorio/' + e.id })));
      itens.push(...telas.filter(x => semAcento(x.nome).includes(t)));
    }
    pos = 0; desenhar();
  };
  const escolher = i => { const it = itens[i]; if (!it) return; fechar(); if (it.fazer) it.fazer(); else go(it.ir); };
  inp.oninput = buscar;
  inp.onkeydown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); pos = Math.min(pos + 1, itens.length - 1); desenhar(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pos = Math.max(pos - 1, 0); desenhar(); }
    else if (e.key === 'Enter') { e.preventDefault(); escolher(pos); }
    else if (e.key === 'Escape') fechar();
  };
  lista.onclick = e => { const b = e.target.closest('[data-i]'); if (b) escolher(+b.dataset.i); };
  fundo.onclick = e => { if (e.target === fundo) fechar(); };
  buscar(); inp.focus();
  carregarIndice().then(x => { idx = x; if (fundo.isConnected) buscar(); }).catch(() => {});
}
document.addEventListener('keydown', e => {
  if (!st.perfil || !root.querySelector('.app')) return;
  const digitando = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); abrirBusca(); }
  else if (e.key === '/' && !digitando && !document.querySelector('.modal-fundo')) { e.preventDefault(); abrirBusca(); }
});

function abrirAjuda() {
  if (document.querySelector('.modal-fundo')) return;
  const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
  fundo.innerHTML = `<div class="card modal" role="dialog" aria-modal="true" style="max-width:560px"><h2 style="font-size:18px">Como usar o painel</h2>
    <div class="ajuda">
      <p><b>Buscar:</b> aperte <kbd>Ctrl</kbd> + <kbd>K</kbd> (ou <kbd>/</kbd>) em qualquer tela e digite o nome, o código, o CNPJ ou a IE da empresa.</p>
      <p><b>Ao vivo:</b> Painel geral, importação, atividades e alertas se atualizam sozinhos a cada 30 segundos. Clique em "Ao vivo" para atualizar na hora.</p>
      <p><b>Cartões:</b> clique num cartão de número para abrir a lista só com aquelas empresas.</p>
      <p><b>Cores do download:</b> <span class="pill ok">OK</span> nota importada · <span class="pill pe">Na fila</span> pedido feito, esperando · <span class="pill pe">Atenção</span> um lado veio sem notas · <span class="pill er">Erro</span> precisa refazer · <span class="pill na">Não baixado</span> ainda não pedido.</p>
      <p><b>Atividades mensais:</b> clique no quadradinho da obrigação para trocar: Pendente → OK → N/A → Atraso. Impt. Sefaz e Impt. Portal se marcam sozinhas pela importação.</p>
      <p><b>Várias empresas:</b> marque as caixinhas na Importação para baixar ou exportar só as escolhidas, e nas Atividades mensais para marcar todas de uma vez.</p>
      <p><b>Tabelas:</b> clique no título de uma coluna para ordenar; clique de novo para inverter.</p>
    </div>
    <div style="display:flex;justify-content:flex-end"><button type="button" class="btn p" id="mok">Entendi</button></div></div>`;
  document.body.appendChild(fundo);
  fundo.querySelector('#mok').onclick = () => fundo.remove();
  fundo.onclick = e => { if (e.target === fundo) fundo.remove(); };
  fundo.querySelector('#mok').focus();
}

// Botões de entrega (quadradinhos): clicar troca o status. Vale na Visão de entregas e na tela do escritório.
function ligarEntregas(b, depois) {
  $$('button.s[data-ob]').forEach(bt => bt.onclick = async ev => {
    ev.stopPropagation();
    const novo = CICLO[bt.dataset.st];
    await q(sb.from('entregas').upsert({ empresa_id: bt.dataset.emp, competencia: st.comp, obrigacao: bt.dataset.ob, status: novo, atualizado_por: st.session.user.id, atualizado_em: new Date().toISOString() }));
    bt.dataset.st = novo; bt.className = 's ' + ST_ENT[novo][0];
    if (bt.dataset.curto) bt.title = `${bt.dataset.curto}: ${ST_ENT[novo][1]} (clique para mudar)`; else bt.textContent = ST_ENT[novo][1];
    b.entMap[bt.dataset.emp + bt.dataset.ob] = novo;
    if (depois) depois(bt);
  });
}
// Botões dos alertas: ação (refazer, atualizar senha) e Resolvido. Vale no Painel geral e na tela de Alertas.
function ligarAlertas(depois) {
  $$('[data-resolver]').forEach(bt => bt.onclick = async () => {
    await q(sb.from('alertas').update({ resolvido_em: new Date().toISOString(), resolvido_por: st.session.user.id }).eq('id', bt.dataset.resolver));
    carregarMenu(true); depois();
  });
  $$('[data-acao]').forEach(bt => bt.onclick = async () => {
    if (bt.dataset.acao === 'atualizar_senha') return go('#/importacao?esc=' + bt.dataset.esc + '&aba=config');
    if (['certificado_a1', 'google_drive'].includes(bt.dataset.acao)) return go('#/importacao?fonte=portal&esc=' + bt.dataset.esc + '&aba=config');
    if (bt.dataset.acao === 'ver_notas') { if (bt.dataset.comp) st.comp = bt.dataset.comp + '-01'; return go('#/importacao?fonte=portal&esc=' + bt.dataset.esc); }
    if (bt.dataset.acao === 'tentar_de_novo') { if (!await baixarTodas(bt.dataset.esc, true)) return; }
    else await pedirExecucao(bt.dataset.esc);
    await q(sb.from('alertas').update({ resolvido_em: new Date().toISOString(), resolvido_por: st.session.user.id }).eq('id', bt.dataset.id));
    carregarMenu(true); depois();
  });
}
const ACAO_ALERTA = { atualizar_senha: 'Atualizar senha', tentar_de_novo: 'Tentar de novo', baixar_novas: 'Baixar as novas', certificado_a1: 'Ver certificado', google_drive: 'Conectar de novo', ver_notas: 'Ver notas' };

// ---------- ordenar tabelas clicando no título da coluna ----------
// Vale para toda tabela do painel (menos as agrupadas, como a Visão de entregas). Clicar de novo inverte.
// A escolha fica guardada por tela, então continua igual ao trocar a competência ou voltar à tela.
const ORD_DATA = /^(\d{2})\/(\d{2})\/(\d{4})(?:\D+(\d{2}):(\d{2}))?/;
const MESES = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
function valorOrdem(td) {
  if (!td) return null;
  const t = (td.dataset.ord ?? td.innerText).trim();
  if (!t || t === '—' || t === '-') return null;
  if (td.dataset.ord != null && !isNaN(+t)) return +t;
  let m = t.match(ORD_DATA);
  if (m) return new Date(+m[3], m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)).getTime();
  m = t.match(/^([a-zç]{3})\/(\d{4})$/i);
  if (m && MESES.includes(m[1].toLowerCase())) return +m[2] * 12 + MESES.indexOf(m[1].toLowerCase());
  if (/^-?\d{1,3}(\.\d{3})*(,\d+)?$/.test(t) || /^-?\d+(,\d+)?$/.test(t)) return +t.replace(/\./g, '').replace(',', '.');
  return t;
}
function ordenarTabela(tab, col, dir) {
  const corpo = tab.tBodies[0]; if (!corpo) return;
  [...corpo.rows].sort((a, b) => {
    const x = valorOrdem(a.cells[col]), y = valorOrdem(b.cells[col]);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;   // vazio sempre no fim
    const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true, sensitivity: 'base' });
    return dir * r;
  }).forEach(tr => corpo.appendChild(tr));
  [...tab.tHead.rows[0].cells].forEach((th, i) => {
    th.querySelector('.seta')?.remove();
    if (th.classList.contains('ord')) th.setAttribute('aria-sort', i === col ? (dir > 0 ? 'ascending' : 'descending') : 'none');
    if (i === col) th.insertAdjacentHTML('beforeend', `<span class="seta">${dir > 0 ? ' ▲' : ' ▼'}</span>`);
  });
}
function ligarOrdenacao() {
  const tela = location.hash.split('?')[0].replace(/\/[0-9a-f-]{36}/gi, '/:id') || '#/';
  $$('main table.tbl').forEach((tab, n) => {
    if (!tab.tHead || !tab.tBodies[0] || tab.querySelector('tr.grp')) return;
    const chave = `automacao-ordem:${tela}:${n}`;
    [...tab.tHead.rows[0].cells].forEach((th, i) => {
      if (th.hasAttribute('data-nosort') || !th.textContent.trim()) return;
      th.classList.add('ord'); th.title = 'Clique para ordenar';
      th.onclick = () => {
        let atual = null; try { atual = JSON.parse(lerLocal(chave) || 'null'); } catch (_) {}
        const dir = atual?.col === i ? -atual.dir : 1;
        gravarLocal(chave, JSON.stringify({ col: i, dir })); ordenarTabela(tab, i, dir);
      };
    });
    if (!tab.hasAttribute('data-semlembrar')) try { const o = JSON.parse(lerLocal(chave) || 'null'); if (o && tab.tHead.rows[0].cells[o.col]?.classList.contains('ord')) ordenarTabela(tab, o.col, o.dir); } catch (_) {}
  });
}

// ---------- login ----------
function telaLogin(erro = '') {
  root.innerHTML = `
  <div class="login"><form class="card" id="f">
    <div class="brand" style="color:var(--ink);padding:0"><i>${ICON}</i>Automação de Notas</div>
    <h1 style="font-size:22px">Entrar</h1>
    ${erro ? `<div class="msg err">${h(erro)}</div>` : ''}
    <label class="f">E-mail<input type="email" name="email" required autocomplete="email"></label>
    <label class="f">Senha<input type="password" name="senha" required autocomplete="current-password"></label>
    <button class="btn p" type="submit">Entrar</button>
    <button class="btn" type="button" id="esqueci">Esqueci minha senha</button>
  </form></div>`;
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const { error } = await sb.auth.signInWithPassword({ email: fd.get('email'), password: fd.get('senha') });
    if (error) telaLogin(error.code === 'email_not_confirmed' || /not confirmed/i.test(error.message)
      ? 'Esse login ainda não foi confirmado. No Supabase, em Authentication → Users, confirme o usuário (ou crie de novo marcando Auto Confirm User).'
      : 'E-mail ou senha incorretos. Se o login ainda não existe, ele precisa ser criado no Supabase (Authentication → Users → Add user).');
  };
  $('#esqueci').onclick = async () => {
    const email = $('[name=email]').value;
    if (!email) return toast('Digite seu e-mail primeiro.');
    await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    toast('Enviamos um link para seu e-mail.');
  };
}

function telaNovaSenha() {
  root.innerHTML = `
  <div class="login"><form class="card" id="f">
    <h1 style="font-size:22px">Criar nova senha</h1>
    <label class="f">Nova senha<input type="password" name="senha" minlength="8" required autocomplete="new-password"></label>
    <button class="btn p" type="submit">Salvar</button>
  </form></div>`;
  $('#f').onsubmit = async e => {
    e.preventDefault();
    await q(sb.auth.updateUser({ password: new FormData(e.target).get('senha') }));
    toast('Senha alterada.'); go('#/'); rota();
  };
}

// ---------- dados comuns ----------
// Os dados de uma tela ficam guardados por 20 s: trocar de aba, filtrar ou voltar não busca tudo de novo.
// Qualquer gravação (empresa, escritório, pedido de download) limpa o que estava guardado.
function limparCache() { st.cache.clear(); st.partes.clear(); }
// Dados das telas. Até 20 s: usa o que tem. Até 10 min: mostra o que tem na hora, busca de novo por trás e redesenha se mudou
// (só nas telas que se redesenham sozinhas: st.reexibir). Mais que isso, ou depois de gravar algo: busca e espera.
function guardado(k, buscar, txt = JSON.stringify) {
  const c = st.cache.get(k), idade = c ? Date.now() - c.em : Infinity;
  if (c) c.vez = st.vez;
  if (idade < 20e3) return c.p;
  if (c?.t !== undefined && idade < 600e3 && st.reexibir) { renovar(k, c).then(mudou => mudou && redesenhar()); return c.p; }
  const n = { em: Date.now(), p: buscar(), buscar, txt, vez: st.vez };
  st.cache.set(k, n);
  n.p.then(v => { n.t = txt(v); }, () => { if (st.cache.get(k) === n) st.cache.delete(k); });
  return n.p;
}
// Busca de novo. Devolve true se veio diferente. Se falhar, fica com o que tinha.
function renovar(k, c) {
  return c.nova ??= c.buscar().then(v => {
    if (st.cache.get(k) !== c) return false;   // alguém gravou no meio: a próxima tela busca de novo
    const t = c.txt(v), mudou = t !== c.t;
    Object.assign(c, { em: Date.now(), t, ...(mudou && { p: Promise.resolve(v) }) });
    return mudou;
  }).catch(() => false).finally(() => { c.nova = null; });
}
// Cadastro (escritórios e empresas) muda pouco: na atualização automática vale 1 min.
function parte(k, buscar) {
  const c = st.partes.get(k);
  if (c && Date.now() - c.em < 60e3) return c.p;
  const p = buscar(); st.partes.set(k, { em: Date.now(), p });
  p.catch(() => st.partes.delete(k));
  return p;
}
function carregarBase(escritorioId) {
  const comp = st.comp;
  return guardado('base|' + (escritorioId || '*') + '|' + comp, () => buscarBase(escritorioId, comp));
}
// Situação do Portal Nacional na competência, por empresa habilitada: ok, semmov ou pendente. Se falhar, o resto do painel segue.
async function resumoNacional(comp) {
  const mapa = {};
  for (let de = 0; ; de += 1000) {
    const { data, error } = await sb.rpc('nacional_resumo', { p_competencia: comp }).order('empresa_id').range(de, de + 999);
    if (error) { console.error(error); return mapa; }
    for (const x of data) mapa[x.empresa_id] = x.status;
    if (data.length < 1000) return mapa;
  }
}
async function buscarBase(escritorioId, comp) {
  const doEsc = c => escritorioId ? c.eq('escritorio_id', escritorioId) : c;
  const emp = () => doEsc(sb.from('empresas').select('*').eq('ativa', true)).order('razao_social').order('id');
  const dl = () => doEsc(sb.from('downloads').select('empresa_id,tipo,status,qtd_notas,mensagem,atualizado_em,guardado_em,drive_em,drive_erro,partes').eq('competencia', comp)).order('atualizado_em').order('id');
  const [escritorios, empresas, downloads, entregas, nacional] = await Promise.all([
    parte('escs', () => q(sb.from('escritorios').select('*').order('nome'))),
    parte('emps|' + (escritorioId || '*'), () => todos(emp)), todos(dl),
    todos(() => sb.from('entregas').select('empresa_id,obrigacao,status').eq('competencia', comp).order('empresa_id').order('obrigacao')),
    resumoNacional(comp),
  ]);
  // último download de cada empresa/tipo
  const dlMap = {};
  for (const d of downloads) dlMap[d.empresa_id + d.tipo] = d;
  const entMap = {};
  for (const e of entregas) entMap[e.empresa_id + e.obrigacao] = e.status;
  return { escritorios, empresas, dlMap, entMap, nacional };
}
// Sem movimento: o download da competência terminou sem notas.
const semMov = (b, emp, tipo) => { const d = b.dlMap[emp.id + tipo]; return !!d && (d.status === 'sem_notas' || (d.status === 'concluido' && !d.qtd_notas)); };
const semMovTudo = (b, emp) => { const t = ['entrada', 'saida'].filter(x => emp['baixar_' + x]); return !!t.length && t.every(x => semMov(b, emp, x)); };
// Impt. Sefaz automática (enquanto ninguém marcou na mão), pelo download da competência:
//   entrada e saída sem notas → "Sem mov."; download confirmado com notas em pelo menos um lado → OK;
//   algum lado com erro, na fila ou ainda não baixado → Pend.
function statusImpt(b, emp) {
  const lados = ['entrada', 'saida'].filter(x => emp['baixar_' + x]).map(x => b.dlMap[emp.id + x]);
  if (!lados.length || lados.some(d => !d || !['concluido', 'sem_notas'].includes(d.status))) return 'pendente';
  return semMovTudo(b, emp) ? 'semmov' : 'ok';
}
const ehDF = e => String(e.uf || '').toUpperCase() === 'DF';
const baixaSefaz = e => !!e.ie || ehDF(e);   // sem IE (só serviço) não tem nota na Sefaz; o DF baixa pelo CNPJ
const temOb = (b, emp, ob) => ob === 'impt_nacional' ? emp.id in b.nacional : emp.obrigacoes.includes(ob) && (ob !== 'impt_nfs' || baixaSefaz(emp));
const statusEnt = (b, emp, ob) => b.entMap[emp.id + ob] || (!temOb(b, emp, ob) ? 'na' : ob === 'impt_nfs' ? statusImpt(b, emp) : ob === 'impt_nacional' ? b.nacional[emp.id] : 'pendente');
function statusDownload(b, emp) {
  if (!emp.ie && String(emp.uf || '').toUpperCase() !== 'DF') return ['na', 'Sem IE'];   // DF baixa pelo CNPJ, não tem IE
  const e = b.dlMap[emp.id + 'entrada'], s = b.dlMap[emp.id + 'saida'];
  const lista = [emp.baixar_entrada && e, emp.baixar_saida && s].filter(x => x !== false);
  if (!lista.length) return ['na', 'Desligado'];
  if (lista.some(x => x?.status === 'erro')) return ['er', 'Erro'];
  if (lista.some(x => !x)) return ['na', 'Não baixado'];
  if (lista.some(x => ['fila', 'processando'].includes(x.status))) return ['pe', 'Na fila'];
  if (lista.some(x => x.status === 'sem_notas')) return ['pe', 'Atenção'];
  return ['ok', 'OK'];
}
// Falta importar da Sefaz neste mês? Só vale o que já foi para o site (Goiás desde a extensão 3.15.0, DF desde a 3.16.0).
const faltaSefaz = (b, e) => baixaSefaz(e) && ['entrada', 'saida'].some(t => { const d = b.dlMap[e.id + t];
  return e['baixar_' + t] && !(d && (d.status === 'sem_notas' || d.status === 'concluido' && d.guardado_em)); });
const ieOuCnpj = e => e.ie || String(e.cnpj || '').replace(/\D/g, '');
// "Baixar todas": se parte do mês já foi importada, pergunta se continua de onde parou ou refaz tudo.
async function baixarTodas(escId, soContinuar = false) {
  limparCache(); const b = await carregarBase(escId), lista = b.empresas.filter(e => baixaSefaz(e) && (e.baixar_entrada || e.baixar_saida)), falta = lista.filter(e => faltaSefaz(b, e));
  let modo = falta.length === lista.length ? 'tudo' : 'continuar';
  if (!soContinuar && falta.length < lista.length) modo = await new Promise(ok => {
    const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
    fundo.innerHTML = `<div class="card modal" role="dialog" aria-modal="true"><h2 style="font-size:18px">${falta.length ? 'Continuar de onde parou?' : 'Este mês já foi importado'}</h2>
      <div class="sub">${compNome(st.comp)}: ${n(lista.length - falta.length)} de ${n(lista.length)} empresas já importadas${falta.length ? `. Faltam ${n(falta.length)}.` : '. Baixar de novo busca tudo outra vez, com o que entrou depois.'}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap"><button type="button" class="btn" data-m="">Cancelar</button><button type="button" class="btn ${falta.length ? '' : 'p'}" data-m="tudo">Baixar todas de novo</button>${falta.length ? `<button type="button" class="btn p" data-m="continuar">Continuar (${falta.length})</button>` : ''}</div></div>`;
    document.body.appendChild(fundo);
    const fechar = v => { fundo.remove(); ok(v); };
    fundo.querySelectorAll('[data-m]').forEach(x => x.onclick = () => fechar(x.dataset.m));
    fundo.onclick = e => { if (e.target === fundo) fechar(''); }; fundo.onkeydown = e => { if (e.key === 'Escape') fechar(''); };
    fundo.querySelector('.btn.p').focus();
  });
  if (!modo) return false;
  if (modo === 'continuar' && !falta.length) { toast('Não falta nenhuma empresa neste mês.'); return false; }
  return await pedirExecucao(escId, modo === 'continuar' ? falta.map(ieOuCnpj).join(',') : null) !== false;
}
const qtd = (b, emp, tipo) => { const d = b.dlMap[emp.id + tipo]; return d && d.status !== 'erro' ? (d.qtd_notas ?? 0) : null; };

window.addEventListener('message', e => {
  if (e.source === window && e.data?.tipo === 'automacao-notas:erro') toast('Extensão: ' + e.data.msg);
});

// ---------- computadores com a extensão (baixar em outro computador) ----------
const pcOnline = p => !!p?.ultimo_sinal && Date.now() - new Date(p.ultimo_sinal) < 3 * 60 * 1000;
const temExtensaoAqui = () => !!document.documentElement.dataset.automacaoNotas;
const meuPc = () => document.documentElement.dataset.automacaoPc || null;   // extensão 3.8.0+ informa qual é este computador
async function carregarPcs() { const { data } = await sb.from('computadores').select('*').order('nome'); return data || []; }
// Compara versões (3.8.1 > 3.8.0 > 3.7.7). Sem versão informada conta como desatualizado.
const cmpVer = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
const desatualizado = (p, principal) => !!principal && cmpVer(p.versao, principal) < 0;
// Janela de confirmação (Cancelar / ação em vermelho). Devolve true se confirmou.
function confirmar(titulo, texto, botao, cor = 'del', voltar = 'Cancelar') {
  return new Promise(resolve => {
    const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
    fundo.innerHTML = `<div class="card modal" role="dialog" aria-modal="true"><h2>${h(titulo)}</h2><div style="font-size:14px;color:var(--ink2)">${h(texto)}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="mcanc">${h(voltar)}</button><button type="button" class="btn ${cor}" id="mok">${h(botao)}</button></div></div>`;
    document.body.appendChild(fundo);
    const fechar = ok => { fundo.remove(); resolve(ok); };
    fundo.querySelector('#mcanc').onclick = () => fechar(false);
    fundo.querySelector('#mok').onclick = () => fechar(true);
    fundo.onclick = e => { if (e.target === fundo) fechar(false); };
    fundo.querySelector('#mok').focus();
  });
}
async function excluirPc(pc) {
  if (!await confirmar(`Excluir ${pc.nome}?`, 'Ele sai da lista e do "Baixar em". Pedidos que estavam esperando por ele são cancelados.', 'Excluir computador')) return false;
  await q(sb.from('computadores').delete().eq('id', pc.id));
  toast(`${pc.nome} excluído.`); carregarMenu(true); return true;
}
const lerLocal = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const gravarLocal = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
// '' = este computador; senão, id do computador escolhido
function pcEscolhido(es, pcs) {
  const outros = pcs.filter(p => p.id !== meuPc());
  const salvo = lerLocal('automacao-pc:' + es.id) ?? es.pc_padrao ?? null;
  if (salvo === '' && temExtensaoAqui()) return '';
  if (salvo && outros.some(p => p.id === salvo)) return salvo;
  if (temExtensaoAqui() || !outros.length) return '';
  return (outros.find(pcOnline) || outros[0]).id;
}
function seletorPc(es, pcs) {
  const outros = pcs.filter(p => p.id !== meuPc());
  if (!pcs.length) return '';   // nenhum computador com a extensão cadastrado: tudo como antes
  const atual = pcEscolhido(es, pcs);
  const este = pcs.find(p => p.id === meuPc());
  return `<label class="f">Baixar em<select id="pc" style="min-width:230px">
    ${temExtensaoAqui() ? `<option value="" ${atual === '' ? 'selected' : ''}>● Este computador${este ? ` (${h(este.nome)})` : ''}</option>` : ''}
    ${outros.map(p => `<option value="${p.id}" ${p.id === atual ? 'selected' : ''}>${pcOnline(p) ? '●' : '○'} ${h(p.nome)} (${pcOnline(p) ? 'online' : 'offline'})</option>`).join('')}
  </select></label>`;
}
function ligarSeletorPc(escritorioId) {
  const sel = $('#pc'); if (!sel) return;
  sel.onchange = async () => {
    gravarLocal('automacao-pc:' + escritorioId, sel.value);
    const pid = sel.value || meuPc();
    if (pid && eAdmin()) await sb.from('escritorios').update({ pc_padrao: pid }).eq('id', escritorioId);
  };
}

// Já tem pedido aberto com as mesmas empresas (ou rodando neste computador, que só faz um por vez)? Avisa antes de criar outro.
async function liberarPedido(escritorioId, ie, alvo) {
  const abertos = await q(sb.from('execucoes').select('id,status,pc_id,ie,competencia').eq('escritorio_id', escritorioId)
    .in('status', ['pendente', 'rodando', 'aguardando_pc']).gte('solicitada_em', new Date(Date.now() - 12 * 3600e3).toISOString()));
  const novas = new Set(String(ie || '').split(',').filter(Boolean));
  const batem = abertos.filter(x => (!x.competencia || x.competencia === st.comp) &&
    (!ie || !x.ie || x.ie.split(',').some(i => novas.has(i)) || !alvo && x.status !== 'aguardando_pc' && (!x.pc_id || x.pc_id === meuPc())));
  if (!batem.length) return true;
  if (!await confirmar('Já tem um pedido em andamento', `${compNome(st.comp)}: se ele está baixando, deixe terminar. Se travou, comece outro: o atual é cancelado e o que já foi importado continua guardado.`, 'Cancelar o atual e começar outro', 'del', 'Deixar terminar')) return false;
  for (const x of batem) await cancelarExe(x.id);
  return true;
}

async function pedirExecucao(escritorioId, ie = null) {
  limparCache(); setTimeout(() => carregarMenu(true), 1500);
  const pcs = await carregarPcs();
  const { data: es } = await sb.from('escritorios').select('id,pc_padrao').eq('id', escritorioId).maybeSingle();
  const alvo = pcEscolhido(es || { id: escritorioId }, pcs);
  if (!await liberarPedido(escritorioId, ie, alvo)) return false;
  if (alvo) {
    // Outro computador: o pedido fica no banco e a extensão de lá pega sozinha.
    const pc = pcs.find(p => p.id === alvo);
    await q(sb.from('execucoes').insert({ escritorio_id: escritorioId, origem: 'manual', status: 'aguardando_pc', pc_id: alvo, competencia: st.comp, ie }));
    toast(pcOnline(pc)
      ? `Pedido enviado ao ${pc.nome} (extensão online). O download começa em até 1 minuto; acompanhe na Rotina.`
      : `${pc.nome} está offline (desligado ou com o Chrome fechado). O pedido fica guardado e roda quando ele ligar.`);
    return;
  }
  const temExtensao = temExtensaoAqui();
  const exe = await q(sb.from('execucoes').insert({ escritorio_id: escritorioId, origem: 'manual', status: 'pendente', competencia: st.comp, ie }).select('id').single());
  if (temExtensao) {
    // Extensão do Chrome instalada: ela faz o login na Sefaz e baixa as notas.
    const pedido = { escritorio_id: escritorioId, execucao_id: exe.id, ie, comp: st.comp };   // competência escolhida no painel
    window.postMessage({ tipo: 'automacao-notas:executar', ...pedido, abriu: false }, location.origin);
    toast('Pedido enviado à extensão deste computador. O andamento aparece na coluna Situação.');
  } else {
    toast('Pedido enviado. Instale a extensão "Automação de Notas" no Chrome (ou ligue o robô) para baixar.');
  }
}

// ---------- painel geral (admin) ----------
// Situação do download de cada empresa numa palavra só (usada nos filtros e nas barras coloridas)
const CHAVE_DL = { Erro: 'erro', 'Na fila': 'fila', 'Não baixado': 'nao', 'Atenção': 'atencao', OK: 'ok' };
const chaveDl = (b, e) => CHAVE_DL[statusDownload(b, e)[1]] || 'fora';   // fora = sem IE ou desligado
const emDiaEmp = (b, e) => OBRIG.every(([k]) => !['pendente', 'atrasado'].includes(statusEnt(b, e, k)));
// Card de número: ícone, valor (com contagem animada), linha de apoio e barrinha de progresso.
// cor: az (azul), vd (verde), am (amarelo), vm (vermelho), cz (cinza). Com href ou attrs vira clicável.
const KIC = { baixar: 'M12 3v12M7 10l5 5 5-5M4 21h16', notas: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6', ok: 'M5 12l4 4 10-10', erro: 'M12 3l9 16H3zM12 10v4M12 17h.01',
  emp: 'M4 21V5h10v16M14 9h6v12M8 9h2M8 13h2M8 17h2', entra: 'M12 4v14M6 12l6 6 6-6', sai: 'M12 20V6M6 12l6-6 6 6', sino: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4', troca: 'M4 8h14l-3-3M20 16H6l3 3', vazio: 'M5 12h14' };
const num = v => `<span class="num" data-n="${+v || 0}">${n(v)}</span>`;
function kpi({ ico, cor = 'az', l, v, de = '', sub = '', pct = null, href = '', attrs = '', on = false, d = '', extra = '', mini = false }) {
  const tag = href ? 'a' : attrs ? 'button' : 'div';
  return `<${tag} ${href ? `href="${href}"` : ''} ${tag === 'button' ? 'type="button"' : ''} ${attrs} class="card kpi k-${cor} ${mini ? 'mini' : 'pad'} ${tag !== 'div' ? 'clic' : ''} ${on ? 'on' : ''}">
    <i class="kic">${ic(KIC[ico])}</i><div class="l">${l}${d ? dica(d) : ''}</div><div class="v">${num(v)}${de !== '' ? `<small> ${de}</small>` : ''}</div>
    ${sub ? `<div class="tr">${sub}</div>` : ''}${extra}${pct != null ? `<div class="kbar"><span style="width:${Math.max(0, Math.min(100, pct))}%"></span></div>` : ''}${tag !== 'div' ? '<b class="kgo" aria-hidden="true">→</b>' : ''}</${tag}>`;
}
// Os números sobem do zero ao abrir a tela (não na atualização automática, para não distrair).
function animarNumeros() {
  if (st.quieto || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const els = $$('.num[data-n]').filter(e => +e.dataset.n > 0), t0 = performance.now(), dur = 450;
  const passo = t => { const k = Math.min(1, (t - t0) / dur), f = 1 - Math.pow(1 - k, 3);
    for (const e of els) e.textContent = n(Math.round(+e.dataset.n * f));
    if (k < 1) requestAnimationFrame(passo); };
  if (els.length) requestAnimationFrame(passo);
}
const dica = t => `<span class="q" tabindex="0" data-dica="${h(t)}">?</span>`;
async function telaPainel() {
  const vez = ++st.vez;
  if (!eAdmin()) return go('#/importacao');
  st.reexibir = telaPainel;
  const [b, alertas, creds] = await Promise.all([
    carregarBase(),
    guardado('alertas6', () => q(sb.from('alertas').select('*, escritorios(nome), empresas(razao_social)').is('resolvido_em', null).order('criado_em', { ascending: false }).limit(6))),
    guardado('creds', () => q(sb.from('credenciais_sefaz').select('escritorio_id,situacao'))),
  ]);
  const sit = Object.fromEntries(creds.map(c => [c.escritorio_id, c.situacao]));
  let totE = 0, totS = 0;
  const T = { ok: 0, fila: 0, erro: 0, nao: 0, base: 0, emDia: 0 };
  const porEsc = b.escritorios.map(es => {
    const emps = b.empresas.filter(e => e.escritorio_id === es.id);
    const r = { es, emps, ne: 0, ns: 0, ok: 0, fila: 0, erro: 0, nao: 0, base: 0, emDia: 0, iesErro: [] };
    for (const e of emps) {
      r.ne += qtd(b, e, 'entrada') || 0; r.ns += qtd(b, e, 'saida') || 0;
      const k = chaveDl(b, e);
      if (k !== 'fora') { r.base++; r[k === 'atencao' ? 'ok' : k]++; if (k === 'erro') r.iesErro.push(e.ie); }
      if (emDiaEmp(b, e)) r.emDia++;
    }
    totE += r.ne; totS += r.ns;
    for (const k of Object.keys(T)) T[k] += r[k];
    return r;
  });
  const pct = (a, t) => t ? Math.round(a / t * 100) : 0;
  const C = 2 * Math.PI * 22, arco = C * pct(T.ok, T.base) / 100;
  const TIPO = { erro: ['er', 'Erro'], mudanca: ['mu', 'Mudança'], aviso: ['pe', 'Aviso'] };
  await layout(vez, 'painel', `
    <div class="top">
      <div><div class="sub">Visão de todos os escritórios · competência ${compNome(st.comp)}</div><h1>Painel geral</h1></div>
      <div class="filters">
        <label class="f">Competência<select id="comp">${compOpcoes()}</select></label>
        <a class="btn p lk" href="#/escritorios">+ Novo escritório</a>
      </div>
    </div>
    <section class="kpis">
      ${kpi({ ico: 'baixar', cor: T.base && T.ok === T.base ? 'vd' : 'az', l: 'Downloads concluídos', v: T.ok, de: 'de ' + T.base, href: '#/entregas?mostrar=falta', d: 'Empresas com entrada e saída já baixadas nesta competência. "Sem movimento" conta como concluído. Só entram empresas com IE e download ligado.',
        sub: `${pct(T.ok, T.base)}% · ${T.base - T.ok ? `faltam ${T.base - T.ok}` : 'tudo baixado'}`,
        extra: `<svg class="ring" width="54" height="54" aria-hidden="true"><circle cx="27" cy="27" r="22" fill="none" stroke="var(--line)" stroke-width="7"/><circle class="arco" cx="27" cy="27" r="22" fill="none" stroke="var(--ok)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${arco.toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 27 27)"/></svg>` })}
      ${kpi({ ico: 'notas', cor: 'az', l: 'Notas baixadas', v: totE + totS, sub: `<span class="duo"><i class="le"></i>${n(totE)} entrada <i class="ls"></i>${n(totS)} saída</span>`,
        extra: `<div class="kbar duo"><span class="le" style="width:${pct(totE, totE + totS)}%"></span><span class="ls" style="width:${pct(totS, totE + totS)}%"></span></div>` })}
      ${kpi({ ico: 'ok', cor: b.empresas.length && T.emDia === b.empresas.length ? 'vd' : 'am', l: 'Atividades em dia', v: T.emDia, de: 'de ' + b.empresas.length, href: '#/entregas?mostrar=pendencia', d: 'Empresas sem nenhuma obrigação pendente ou atrasada nesta competência.',
        sub: b.empresas.length - T.emDia ? `${b.empresas.length - T.emDia} com pendência` : 'tudo em dia', pct: pct(T.emDia, b.empresas.length) })}
      ${kpi({ ico: 'erro', cor: T.erro ? 'vm' : 'vd', l: 'Empresas com erro', v: T.erro, href: '#/entregas?mostrar=erro', sub: T.erro ? 'precisam refazer' : 'nenhum erro', pct: T.erro ? pct(T.erro, T.base) : null })}
    </section>
    <section class="cols" style="grid-template-columns:2.9fr 1fr">
      <div class="card tbl-wrap">
        <div class="pad" style="padding-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><h2>Escritórios</h2><div class="leg"><i class="g"></i>ok <i class="y"></i>na fila <i class="r"></i>erro <i class="z"></i>não baixado</div></div>
        ${porEsc.length ? `<table class="tbl"><thead><tr><th>Escritório</th><th class="c">Empresas</th><th>Downloads</th><th>Atividades</th><th data-nosort></th></tr></thead><tbody>
        ${porEsc.map(r => `<tr class="click" data-href="#/importacao?esc=${r.es.id}"><td><a href="#/importacao?esc=${r.es.id}" style="font-weight:600">${h(r.es.nome)}</a><div class="sub">Sefaz: ${{ ok: 'funcionando', recusada: 'senha recusada', erro: 'erro', nao_testado: 'não testado' }[sit[r.es.id]] || 'não cadastrado'}</div></td>
          <td class="c" title="${n(r.ne)} notas de entrada · ${n(r.ns)} de saída">${r.emps.length}</td>
          <td data-ord="${r.erro * 1e6 + r.fila * 1e3 + r.nao}"><div class="seg3" style="width:120px" title="${r.ok} ok · ${r.fila} na fila · ${r.erro} com erro · ${r.nao} não baixado"><b class="g" style="width:${pct(r.ok, r.base)}%"></b><b class="y" style="width:${pct(r.fila, r.base)}%"></b><b class="r" style="width:${pct(r.erro, r.base)}%"></b></div><div class="leg">${[[r.ok, 'ok'], [r.fila, 'na fila'], [r.erro, 'erro'], [r.nao, 'não baixado']].filter(x => x[0]).map(x => x.join(' ')).join(' · ') || 'nenhuma empresa com IE'}</div></td>
          <td data-ord="${pct(r.emDia, r.emps.length)}"><span class="bar" style="width:56px"><span style="width:${pct(r.emDia, r.emps.length)}%"></span></span> ${r.emDia} de ${r.emps.length}</td>
          <td><div class="acts">${r.erro ? `<button type="button" class="btn s p" data-refazer="${r.es.id}" title="Pede de novo só as empresas com erro">Refazer ${r.erro}</button>` : ''}${r.base ? `<button type="button" class="btn s" data-baixar-esc="${r.es.id}" title="Baixar todas as empresas deste escritório">Baixar</button>` : ''}</div></td></tr>`).join('')}
        </tbody></table>` : `<div class="empty">Nenhum escritório ainda. <a href="#/escritorios">Cadastre o primeiro</a>.</div>`}
      </div>
      <div class="card pad" style="display:flex;flex-direction:column;gap:14px">
        <h2>O que precisa de você</h2>
        ${alertas.length ? alertas.map(a => `<div style="display:flex;gap:10px;align-items:flex-start"><span class="pill ${TIPO[a.tipo][0]}">${TIPO[a.tipo][1]}</span>
          <div style="font-size:14px;min-width:0"><b>${h(a.escritorios?.nome || '')}</b> · ${h(a.titulo)}<div class="d">${h([a.empresas?.razao_social, a.detalhe].filter(Boolean).join(' · '))}</div>
          <div class="acts" style="justify-content:flex-start;margin-top:6px">${a.acao && ACAO_ALERTA[a.acao] ? `<button type="button" class="btn s p" data-acao="${a.acao}" data-comp="${h(a.competencia || '')}" data-esc="${a.escritorio_id}" data-id="${a.id}">${ACAO_ALERTA[a.acao]}</button>` : ''}<button type="button" class="btn s" data-resolver="${a.id}">Resolvido</button></div></div></div>`).join('') : '<div class="sub">Nada pendente. Nenhum alerta aberto.</div>'}
        <a href="#/alertas" style="font-size:14px;font-weight:600">Ver todos os alertas</a>
      </div>
    </section>`);
  $('#comp').onchange = e => { st.comp = e.target.value; telaPainel(); };
  $$('tr.click').forEach(tr => tr.onclick = ev => { if (!ev.target.closest('a,button')) go(tr.dataset.href); });
  $$('[data-refazer]').forEach(bt => bt.onclick = async () => {
    const r = porEsc.find(x => x.es.id === bt.dataset.refazer);
    bt.disabled = true; await pedirExecucao(r.es.id, r.iesErro.join(',')); telaPainel();
  });
  $$('[data-baixar-esc]').forEach(bt => bt.onclick = async () => {
    const r = porEsc.find(x => x.es.id === bt.dataset.baixarEsc);
    if (!r.ok && !await confirmar(`Baixar ${r.es.nome}?`, `Pede as notas de ${compNome(st.comp)} de todas as ${r.base} empresas com IE deste escritório.`, 'Baixar agora', 'p')) return;
    if (await baixarTodas(r.es.id)) telaPainel();
  });
  ligarAlertas(telaPainel);
}

// ---------- visão de entregas ----------
const selAtiv = new Set();   // empresas marcadas nas Atividades mensais
async function telaEntregas(filtro = { esc: '', mostrar: 'todas', busca: '' }) {
  const vez = ++st.vez;
  st.reexibir = () => telaEntregas(filtro);
  const b = await carregarBase(eAdmin() ? null : st.perfil.escritorio_id);
  // Cards: contam as empresas do escritório filtrado; clicar num card mostra só as pendentes daquela obrigação.
  const doEsc = () => b.empresas.filter(e => !filtro.esc || e.escritorio_id === filtro.esc);
  const kpisHtml = () => {
    const base = doEsc();
    const cards = OBRIG.map(([k, l]) => {
      let ok = 0, tot = 0;
      for (const e of base) { const s = statusEnt(b, e, k); if (s !== 'na') { tot++; if (FEITO(s)) ok++; } }
      const pend = tot - ok;
      return kpi({ mini: true, ico: !tot ? 'vazio' : pend ? 'notas' : 'ok', cor: !tot ? 'cz' : pend ? 'am' : 'vd', l, v: ok, de: '/ ' + tot, on: filtro.mostrar === 'ob:' + k, attrs: `data-kpi="ob:${k}" title="Mostrar só as pendentes de ${l}"`,
        sub: !tot ? 'ninguém tem' : pend ? `${pend} pendente${pend > 1 ? 's' : ''}` : 'tudo entregue', pct: tot ? Math.round(ok / tot * 100) : null });
    }).join('');
    const sme = base.filter(e => e.baixar_entrada && semMov(b, e, 'entrada')).length, sms = base.filter(e => e.baixar_saida && semMov(b, e, 'saida')).length;
    return cards + `<div class="card kpi mini k-cz"><i class="kic">${ic(KIC.vazio)}</i><div class="l">Sem movimento</div>
      <button type="button" class="lnk ${filtro.mostrar === 'semmov_entrada' ? 'on' : ''}" data-kpi="semmov_entrada">Entrada: <b>${sme}</b></button>
      <button type="button" class="lnk ${filtro.mostrar === 'semmov_saida' ? 'on' : ''}" data-kpi="semmov_saida">Saída: <b>${sms}</b></button></div>`;
  };
  const busca = filtro.busca.toLowerCase();
  const visivel = e => {
    if (filtro.esc && e.escritorio_id !== filtro.esc) return false;
    if (busca && ![e.razao_social, e.cnpj, e.ie, e.codigo].some(x => String(x || '').toLowerCase().includes(busca))) return false;
    if (filtro.mostrar === 'pendencia' && !OBRIG.some(([k]) => ['pendente', 'atrasado'].includes(statusEnt(b, e, k)))) return false;
    if (filtro.mostrar === 'erro' && statusDownload(b, e)[0] !== 'er') return false;
    if (filtro.mostrar === 'falta' && !['erro', 'fila', 'nao'].includes(chaveDl(b, e))) return false;
    if (filtro.mostrar.startsWith('ob:') && !['pendente', 'atrasado'].includes(statusEnt(b, e, filtro.mostrar.slice(3)))) return false;
    if (filtro.mostrar === 'semmov_entrada' && !(e.baixar_entrada && semMov(b, e, 'entrada'))) return false;
    if (filtro.mostrar === 'semmov_saida' && !(e.baixar_saida && semMov(b, e, 'saida'))) return false;
    return true;
  };
  const linhas = b.escritorios.map(es => {
    const todas = b.empresas.filter(e => e.escritorio_id === es.id);
    const emps = todas.filter(visivel);
    if (!emps.length) return '';
    const emDia = todas.filter(e => OBRIG.every(([k]) => !['pendente', 'atrasado'].includes(statusEnt(b, e, k)))).length;
    return `<tr class="grp"><td colspan="3">${h(es.nome)} · ${todas.length} empresas</td><td colspan="${OBRIG.length}" style="text-align:right"><span class="bar"><span style="width:${todas.length ? Math.round(emDia / todas.length * 100) : 0}%"></span></span> ${emDia} de ${todas.length} em dia</td></tr>` +
      emps.map(e => {
        return `<tr><td class="chk-col"><input type="checkbox" data-atv="${e.id}" aria-label="Selecionar ${h(e.razao_social)}" ${selAtiv.has(e.id) ? 'checked' : ''}></td><td><a href="#/empresa/${e.id}">${h(e.razao_social)}</a></td><td>${REGIMES[e.regime] || '—'}</td>
          ${OBRIG.map(([k]) => { const s = statusEnt(b, e, k); return `<td class="c"><button type="button" class="s ${ST_ENT[s][0]}" data-emp="${e.id}" data-ob="${k}" data-st="${s}" title="Clique para mudar">${ST_ENT[s][1]}</button></td>`; }).join('')}</tr>`;
      }).join('');
  }).join('');
  await layout(vez, 'entregas', `
    <div class="top">
      <div><div class="sub">${eAdmin() ? 'Todas as empresas de todos os escritórios' : 'Empresas do seu escritório'}</div><h1>Atividades mensais</h1></div>
      <button type="button" class="btn" id="exportar">Exportar Excel</button>
    </div>
    <section class="kpis" id="kpis">${kpisHtml()}</section>
    <div class="filters">
      <label class="f">Competência<select id="comp">${compOpcoes()}</select></label>
      ${eAdmin() ? `<label class="f">Escritório<select id="fesc"><option value="">Todos</option>${b.escritorios.map(e => `<option value="${e.id}" ${e.id === filtro.esc ? 'selected' : ''}>${h(e.nome)}</option>`).join('')}</select></label>` : ''}
      <label class="f">Mostrar<select id="fmos"><option value="todas">Todas as empresas</option><option value="pendencia" ${filtro.mostrar === 'pendencia' ? 'selected' : ''}>Só com pendência</option><option value="erro" ${filtro.mostrar === 'erro' ? 'selected' : ''}>Só com erro na importação da Sefaz</option><option value="falta" ${filtro.mostrar === 'falta' ? 'selected' : ''}>Importação da Sefaz não concluída</option><option value="semmov_entrada" ${filtro.mostrar === 'semmov_entrada' ? 'selected' : ''}>Sem movimento na entrada</option><option value="semmov_saida" ${filtro.mostrar === 'semmov_saida' ? 'selected' : ''}>Sem movimento na saída</option>${OBRIG.map(([k, l]) => `<option value="ob:${k}" ${filtro.mostrar === 'ob:' + k ? 'selected' : ''}>Pendentes de ${l}</option>`).join('')}</select></label>
      <label class="f">Buscar<input id="fbus" type="text" placeholder="Empresa, CNPJ ou IE" value="${h(filtro.busca)}" style="width:240px"></label>
    </div>
    <div class="selbar card" id="atvBar" hidden><span id="atvQtd"></span><button type="button" class="btn s p" id="atvMarcar">Marcar atividade</button><button type="button" class="btn s" id="atvLimpar">Limpar</button></div>
    <div class="card tbl-wrap">${linhas ? `<table class="tbl" id="tab"><thead><tr><th class="chk-col" data-nosort><input type="checkbox" id="atvTodas" aria-label="Selecionar todas"></th><th>Escritório / Empresa</th><th>Regime</th>${OBRIG.map(([, l]) => `<th class="c">${l}</th>`).join('')}</tr></thead><tbody>${linhas}</tbody></table>` : '<div class="empty">Nenhuma empresa para mostrar.</div>'}</div>
    <div class="sub">Clique num status para trocar: Pendente → OK → N/A → Atraso. Impt. Sefaz e Impt. Portal se marcam sozinhas quando a importação termina: OK = notas importadas; "Sem mov." = sem notas no mês; Pend. = falta importar ou deu erro. A do Portal só fica pronta depois que o mês acaba; — = a empresa não usa. Clique num card para ver só as pendentes dele; clique de novo para ver todas.</div>`);
  // O filtro vai para o endereço: F5 e o botão Voltar do navegador mantêm o que estava escolhido.
  const recarregar = () => {
    const f = { esc: $('#fesc')?.value || '', mostrar: $('#fmos').value, busca: $('#fbus').value };
    const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && v !== 'todas')).toString();
    history.replaceState(null, '', '#/entregas' + (qs ? '?' + qs : ''));
    return telaEntregas(f);
  };
  $('#comp').onchange = e => { st.comp = e.target.value; recarregar(); };
  if ($('#fesc')) $('#fesc').onchange = recarregar;
  $('#fmos').onchange = recarregar;
  let espera; $('#fbus').oninput = () => { clearTimeout(espera); espera = setTimeout(async () => {   // filtra enquanto digita
    await recarregar(); const i = $('#fbus'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 350); };
  const ligarKpis = () => $$('[data-kpi]').forEach(c => c.onclick = () => {
    const v = c.dataset.kpi; $('#fmos').value = filtro.mostrar === v ? 'todas' : v; recarregar();
  });
  ligarKpis();
  ligarEntregas(b, () => { $('#kpis').innerHTML = kpisHtml(); ligarKpis(); });   // cards atualizam na hora
  // Marcar a mesma atividade em várias empresas de uma vez
  const caixas = $$('[data-atv]'), naTela = new Set(caixas.map(c => c.dataset.atv));
  for (const id of [...selAtiv]) if (!naTela.has(id)) selAtiv.delete(id);
  const pintar = () => { $('#atvBar').hidden = !selAtiv.size; $('#atvQtd').innerHTML = `<b>${selAtiv.size}</b> ${selAtiv.size === 1 ? 'empresa selecionada' : 'empresas selecionadas'}`; if ($('#atvTodas')) $('#atvTodas').checked = caixas.length > 0 && caixas.every(c => c.checked); };
  caixas.forEach(c => c.onchange = () => { c.checked ? selAtiv.add(c.dataset.atv) : selAtiv.delete(c.dataset.atv); pintar(); });
  if ($('#atvTodas')) $('#atvTodas').onchange = e => { caixas.forEach(c => { c.checked = e.target.checked; c.checked ? selAtiv.add(c.dataset.atv) : selAtiv.delete(c.dataset.atv); }); pintar(); };
  $('#atvLimpar').onclick = () => { selAtiv.clear(); caixas.forEach(c => { c.checked = false; }); pintar(); };
  $('#atvMarcar').onclick = async () => { if (await marcarAtividade(b, b.empresas.filter(e => selAtiv.has(e.id)))) { selAtiv.clear(); recarregar(); } };
  pintar();
  $('#exportar').onclick = async () => {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const copia = $('#tab').cloneNode(true);   // sem a coluna das caixinhas
    for (const tr of copia.rows) if (tr.classList.contains('grp')) tr.cells[0].colSpan = 2; else tr.deleteCell(0);
    const ws = XLSX.utils.table_to_sheet(copia);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Atividades');
    XLSX.writeFile(wb, `atividades-${st.comp.slice(0, 7)}.xlsx`);
  };
}

// ---------- escritórios (admin) ----------
async function telaEscritorios() {
  const vez = ++st.vez;
  if (!eAdmin()) return go('#/escritorio/' + st.perfil.escritorio_id);
  const [escs, emps, creds] = await Promise.all([
    q(sb.from('escritorios').select('*').order('nome')),
    todos(() => sb.from('empresas').select('escritorio_id').eq('ativa', true).order('id')),
    q(sb.from('credenciais_sefaz').select('escritorio_id,situacao')),
  ]);
  const sit = Object.fromEntries(creds.map(c => [c.escritorio_id, c.situacao]));
  await layout(vez, 'escritorios', `
    <div class="top"><div><div class="sub">Clientes contadores</div><h1>Escritórios</h1></div></div>
    <section class="cols">
      <div class="card tbl-wrap">${escs.length ? `<table class="tbl"><thead><tr><th>Escritório</th><th>CNPJ</th><th class="c">Empresas</th><th>Acesso Sefaz</th><th></th></tr></thead><tbody>
        ${escs.map(e => `<tr class="click" data-href="#/escritorio/${e.id}"><td><a href="#/escritorio/${e.id}" style="font-weight:600">${h(e.nome)}</a></td><td>${h(e.cnpj || '—')}</td>
          <td class="c">${emps.filter(x => x.escritorio_id === e.id).length}</td><td>${pillSefaz(sit[e.id])}</td><td style="text-align:right;white-space:nowrap"><button type="button" class="btn s" data-editar="${e.id}">Editar</button> <button type="button" class="btn s perigo" data-excluir="${e.id}">Excluir</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Nenhum escritório cadastrado ainda.</div>'}</div>
      <form class="card pad" id="novo" style="display:flex;flex-direction:column;gap:14px">
        <h2>Novo escritório</h2>
        <label class="f">Nome<input name="nome" required></label>
        <label class="f">CNPJ<input name="cnpj"></label>
        <label class="f">E-mail de contato<input name="email_contato" type="email"></label>
        <button class="btn p" type="submit">Cadastrar</button>
      </form>
    </section>`);
  $$('tr.click').forEach(tr => tr.onclick = ev => { if (!['A', 'BUTTON'].includes(ev.target.tagName)) go(tr.dataset.href); });
  $$('[data-editar]').forEach(bt => bt.onclick = async () => {
    if (await editarEscritorio(escs.find(e => e.id === bt.dataset.editar))) telaEscritorios();
  });
  $$('[data-excluir]').forEach(bt => bt.onclick = async () => {
    const es = escs.find(e => e.id === bt.dataset.excluir);
    const n = emps.filter(x => x.escritorio_id === es.id).length;
    const ok = await confirmarComSenha(`Excluir ${es.nome}?`, `Apaga o escritório, as ${n} empresas dele, o histórico de downloads, as entregas, os alertas e a senha da Sefaz. Não tem como desfazer. Os XMLs já salvos no computador continuam lá.`);
    if (!ok) return;
    await q(sb.from('escritorios').delete().eq('id', es.id));
    limparCache(); toast('Escritório excluído.'); telaEscritorios();
  });
  $('#novo').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    const [es] = await q(sb.from('escritorios').insert(fd).select());
    limparCache(); toast('Escritório cadastrado.'); go('#/escritorio/' + es.id);
  };
}
// Contadores do escritório (vários logins da Sefaz, um por empresa). null se o banco ainda não tem a tabela.
async function carregarContadores(escritorioId) {
  if (!escritorioId) return null;
  const { data, error } = await sb.from('contadores').select('*').eq('escritorio_id', escritorioId).order('nome');
  return error ? null : data;
}
const pillContador = c => !c.cpf || !c.senha_secret_id ? '<span class="pill pe">Falta CPF e senha</span>' : pillSefaz(c.situacao);
function pillSefaz(s) {
  return { ok: '<span class="pill ok">Funcionando</span>', recusada: '<span class="pill er">Senha recusada</span>', erro: '<span class="pill er">Erro</span>', nao_testado: '<span class="pill pe">Não testado</span>' }[s] || '<span class="pill na">Não cadastrado</span>';
}

// ---------- escritório ----------
// ---------- importação: Sefaz (NF-e e NFC-e) e Portal Nacional (NFS-e) ----------
function topoImportacao(escs, id, fonte, acoes) {
  return `<div class="top"><div><h1>Importação</h1><div class="sub" style="margin-top:6px">XMLs das notas por empresa e competência</div></div>
      <div class="filters">${eAdmin() ? `<label class="f">Escritório<select id="impEsc">${escs.map(e => `<option value="${e.id}" ${e.id === id ? 'selected' : ''}>${h(e.nome)}</option>`).join('')}</select></label>` : ''}
        <label class="f">Competência<select id="comp">${compOpcoes()}</select></label>${acoes}</div></div>
    <div class="seg fonte" role="group" aria-label="De onde importar">${[['sefaz', 'Sefaz (NF-e e NFC-e)'], ['portal', 'Portal Nacional (NFS-e)']].map(([k, l]) => `<button type="button" data-fonte="${k}" class="${k === fonte ? 'on' : ''}" aria-pressed="${k === fonte}">${l}</button>`).join('')}</div>`;
}
function ligarImportacao(id) {
  const fonte = () => $('[data-fonte].on').dataset.fonte;
  const ir = (f, esc) => go('#/importacao?' + new URLSearchParams({ ...(f === 'portal' && { fonte: f }), esc }));
  $$('[data-fonte]').forEach(x => x.onclick = () => { if (x.dataset.fonte !== fonte()) ir(x.dataset.fonte, id); });
  if ($('#impEsc')) $('#impEsc').onchange = e => ir(fonte(), e.target.value);
}
const abasSefaz = aba => `<div class="tabs">${[['empresas', 'Notas'], ['downloads', 'Histórico'], ['config', 'Acesso e rotina']].map(([k, l]) => `<button type="button" class="tab ${aba === k ? 'on' : ''}" data-aba="${k}">${l}</button>`).join('')}</div>`;
const eDF = e => String(e.uf || '').toUpperCase() === 'DF';
// Janela com formulário. "salvar" recebe o form; se der erro, a janela continua aberta.
function janelaForm(titulo, corpo, salvar) {
  const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
  fundo.innerHTML = `<form class="card modal" role="dialog" aria-modal="true" aria-label="${h(titulo)}"><h2>${h(titulo)}</h2>${corpo}
    <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" data-fechar>Cancelar</button><button class="btn p">Salvar</button></div></form>`;
  document.body.appendChild(fundo);
  const form = fundo.querySelector('form');
  fundo.querySelector('[data-fechar]').onclick = () => fundo.remove();
  fundo.onclick = e => { if (e.target === fundo) fundo.remove(); };
  fundo.onkeydown = e => { if (e.key === 'Escape') fundo.remove(); };
  form.onsubmit = async e => { e.preventDefault(); const bt = form.querySelector('.btn.p'); bt.disabled = true;
    try { await salvar(form); fundo.remove(); st.sefaz(); } catch (_) { bt.disabled = false; } };
  form.querySelector('input,select')?.focus();
}
// Login da Sefaz-GO: o padrão do escritório (c.padrao) ou um dos contadores.
function editarContador(esc, c) {
  janelaForm(c.padrao ? 'Login padrão do escritório' : c.id ? 'Editar contador' : 'Novo contador', `
    ${c.situacao === 'recusada' ? '<div class="msg err">A Sefaz recusou esta senha. Se ela mudou, atualize aqui.</div>' : ''}
    <label class="f">Nome do contador<input name="nome" ${c.padrao ? '' : 'required'} autocomplete="off" value="${h(c.nome || c.nome_contador)}"></label>
    <label class="f">CPF<input name="cpf" required inputmode="numeric" autocomplete="off" value="${h(c.cpf)}"></label>
    <label class="f">${c.senha_secret_id ? 'Nova senha da Sefaz' : 'Senha da Sefaz'}<input name="senha" type="password" autocomplete="new-password" ${c.senha_secret_id ? 'placeholder="Deixe em branco para manter a atual"' : 'required'}></label>
    <div class="sub">A senha fica criptografada. Depois de salva, ninguém consegue ver, só trocar.</div>
    ${c.id && !c.padrao ? '<div><button type="button" class="btn s del-o" id="excont">Excluir contador</button></div>' : ''}`, async f => {
    const cpf = f.cpf.value.replace(/\D/g, ''), senha = f.senha.value || null, nome = f.nome.value.trim();
    if (c.padrao) {
      await q(sb.rpc('salvar_credencial_sefaz', { p_escritorio: esc, p_cpf: cpf, p_senha: senha, p_nome_contador: nome || null }));
      await q(sb.from('alertas').update({ resolvido_em: new Date().toISOString(), resolvido_por: st.session.user.id }).eq('escritorio_id', esc).eq('acao', 'atualizar_senha').is('resolvido_em', null));
    } else await q(sb.rpc('salvar_contador', { p_escritorio: esc, p_id: c.id || null, p_nome: nome, p_cpf: cpf, p_senha: senha }));
    limparCache(); toast('Acesso salvo.');
  });
  const ex = document.querySelector('#excont');
  if (ex) ex.onclick = async ev => {
    const janela = ev.currentTarget.closest('.modal-fundo');
    if (!await confirmar(`Excluir o contador ${c.nome}?`, 'As empresas dele passam a usar o login padrão do escritório.', 'Excluir')) return;
    await q(sb.from('contadores').delete().eq('id', c.id));
    janela.remove(); limparCache(); toast('Contador excluído.'); st.sefaz();
  };
}
// Sefaz DF: certificado do escritório (procuração) ou da própria empresa.
function escolherAcessoDF(e, comecar = e.acesso_df) {
  const opcao = (v, t, d) => `<div class="opcao"><label class="chk" style="align-items:flex-start"><input type="radio" name="acesso" value="${v}" ${(comecar || 'escritorio') === v ? 'checked' : ''} style="margin-top:2px"><span><b>${t}</b><div class="sub">${d}</div></span></label></div>`;
  janelaForm('Acesso à Sefaz DF', `<div class="sub">${h(e.razao_social)} · ${h(e.cnpj)}</div>
    ${opcao('escritorio', 'Certificado do escritório', 'Para empresa que deu procuração ao escritório no Agênci@Net.')}
    ${opcao('proprio', 'Certificado da própria empresa', 'Para quem não deu procuração. O certificado precisa estar instalado no Windows do computador que baixa.<div id="certem"></div>')}`, async f => {
    await q(sb.from('empresas').update({ acesso_df: f.acesso.value }).eq('id', e.id));
    limparCache(); toast((e.acesso_df || 'escritorio') !== f.acesso.value ? 'Acesso salvo. Clique em Refazer para baixar com ele.' : 'Acesso salvo.');
  });
  certificadosAqui().then(x => {
    const el = document.querySelector('#certem'); if (!el || !x?.programa) return;
    const [t, ruim] = situacaoCert(certDaEmpresa(x, e.cnpj));
    el.innerHTML = `<b style="color:var(--${ruim ? 'err' : 'ok'})">${ruim ? h(t) + '.' : `Certificado encontrado neste computador. ${h(t)}.`}</b>`;
  });
}
// Conversa com a extensão deste computador sobre o DF (3.14.0+).
function extDf(acao, cert) {
  return new Promise((ok, erro) => {
    const id = Math.random().toString(36).slice(2);
    const fim = setTimeout(() => { window.removeEventListener('message', ouvir); erro(new Error('A extensão não respondeu. Aperte F5 e tente de novo.')); }, 8000);
    function ouvir(ev) {
      if (ev.source !== window || ev.data?.tipo !== 'automacao-notas:df-resposta' || ev.data.id !== id) return;
      clearTimeout(fim); window.removeEventListener('message', ouvir);
      if (ev.data.erro) erro(new Error(ev.data.erro)); else ok(ev.data.ok);
    }
    window.addEventListener('message', ouvir);
    window.postMessage({ tipo: 'automacao-notas:df', acao, cert, id }, location.origin);
  });
}
async function cancelarProprios(escritorioId) {
  if (cmpVer(document.documentElement.dataset.automacaoNotas, '3.17.2') < 0) return toast('Para cancelar, atualize antes a extensão deste computador, em Atualizações.');
  if (!await confirmar('Cancelar a fila do DF?', 'As empresas com certificado próprio que ainda não foram pedidas saem da fila. As que já foram pedidas ao DF continuam. Para começar de novo, clique em Refazer na empresa ou em Baixar todas.', 'Sim, cancelar', 'del', 'Voltar')) return;
  try {
    const ids = await extDf('dfCancelar', escritorioId);
    if (ids.length) await q(sb.from('downloads').update({ status: 'erro', mensagem: 'Parada pelo painel' }).in('id', ids).in('status', ['fila', 'processando']));
    toast('Fila cancelada.');
  } catch (e) { return toast(e.message); }
  limparCache(); atualizarSozinho(true);
}
// Quadro com as empresas do DF que esperam alguém entrar com o certificado delas neste computador.
async function quadroProprios(escritorioId) {
  if (!$('#dfprop') || !temExtensaoAqui()) return;
  const pintar = (titulo, corpo) => { const el = $('#dfprop'); if (el) el.innerHTML = `<section class="card pad" style="display:flex;flex-direction:column;gap:10px"><h2>${titulo}</h2>${corpo}</section>`; };
  if (cmpVer(document.documentElement.dataset.automacaoNotas, '3.14.0') < 0)
    return pintar('DF com certificado próprio', '<div class="sub">Para usar o certificado da empresa, atualize a extensão deste computador.</div><div><a class="btn s p lk" href="#/atualizacoes">Atualizar</a></div>');
  let r; try { r = await extDf('dfProprios'); } catch (e) { return console.warn(e.message); }
  const lista = r.empresas.filter(x => x.esc === escritorioId).sort((a, b) => b.pedir - a.pedir);
  if (!lista.length) { if ($('#dfprop')) $('#dfprop').innerHTML = ''; return; }
  if (!r.anonima) {
    pintar('DF com certificado próprio: falta um ajuste neste computador', `<div class="sub">Clique no botão, ligue <b>Permitir no modo anônimo</b> na página que abrir e volte aqui. É uma vez só por computador.</div><div style="display:flex;gap:10px"><button type="button" class="btn s p" id="dfconf">Abrir os detalhes da extensão</button><button type="button" class="btn s" id="dfok">Já liguei</button></div>`);
    if ($('#dfconf')) { $('#dfconf').onclick = () => extDf('dfConfig').catch(e => toast(e.message)); $('#dfok').onclick = () => quadroProprios(escritorioId); }
    return;
  }
  if (r.sozinho) {   // entra sozinha: só uma faixa com o que está rodando agora (a situação de cada uma está na tabela)
    const el = $('#dfprop'); if (!el) return;
    const agora = lista.find(x => x.aberta), fila = lista.filter(x => x.pedir && !x.aberta).length, mais = fila ? `${fila} ${fila === 1 ? 'empresa' : 'empresas'} na fila` : '';
    el.innerHTML = !agora && !fila ? '' : `<div class="card run"><div class="spin${agora ? '' : ' pausado'}" aria-hidden="true"></div><div style="min-width:0">
      <div class="t">${agora ? `DF em andamento · ${h(agora.nome)}` : 'DF: preparando a próxima empresa'}</div>
      <div class="d">${agora ? ['Com o certificado da empresa', mais].filter(Boolean).join(' · ') + '. Se aparecer "Confirme que é humano", clique na caixinha.' : `${mais}. ${(r.programa || 1) < VERSAO_PROGRAMA ? 'Falta <a href="#/certificados">atualizar o programa do certificado</a> neste computador.' : 'Trocando o certificado.'}`}</div></div><button type="button" class="btn s del-o" id="dfcancelar" style="white-space:nowrap">Cancelar</button></div>`;
    if ($('#dfcancelar')) $('#dfcancelar').onclick = () => cancelarProprios(escritorioId);
    clearTimeout(st.dfProp); st.dfProp = setTimeout(() => { if (el.isConnected) quadroProprios(escritorioId); }, 15000);
    return;
  }
  pintar('DF: entre com o certificado de cada empresa', `<div class="sub">Abre uma janela anônima do Chrome. Escolha o certificado da empresa e marque a verificação, se ela pedir. A extensão faz o resto, uma empresa por vez.</div>
    <div>${lista.map(x => `<div class="cont-lin"><div><b>${h((x.codigo ? x.codigo + ' - ' : '') + x.nome)}</b><div class="sub">${x.pedir ? 'Falta pedir as notas' : `Pedido feito ${haQuanto(x.desde)}. O DF pode levar até 2 dias para liberar; entre de novo para baixar.`}</div></div>
      ${x.aberta ? '<span class="pill mu">Janela aberta</span>' : ''}<button type="button" class="btn s ${x.pedir && !x.aberta ? 'p' : ''}" data-cert="${h(x.cert)}">${x.aberta ? 'Ir para a janela' : x.pedir ? 'Entrar com o certificado' : 'Ver se liberou'}</button></div>`).join('')}</div>`);
  $$('[data-cert]').forEach(b => b.onclick = async () => { b.disabled = true; try { await extDf('dfEntrar', b.dataset.cert); } catch (e) { toast(e.message); } b.disabled = false; quadroProprios(escritorioId); });
}
// Qual contador baixa as notas desta empresa.
function escolherContador(e, conts) {
  janelaForm('Acesso à Sefaz-GO', `<div class="sub">${h(e.razao_social)}</div>
    <label class="f">Entrar com o login de<select name="contador"><option value="">Login padrão do escritório</option>${conts.map(c => `<option value="${c.id}" ${c.id === e.contador_id ? 'selected' : ''}>${h(c.nome)}</option>`).join('')}</select></label>
    <div class="sub">CPF e senha de cada contador ficam na aba Acesso e rotina.</div>`, async f => {
    await q(sb.from('empresas').update({ contador_id: f.contador.value || null }).eq('id', e.id));
    limparCache(); toast('Acesso salvo.');
  });
}
// Escritório escolhido: o do endereço, o último usado ou o primeiro da lista.
async function escritorioAtual(params) {
  const vez = ++st.vez;
  let id = eAdmin() ? params.get('esc') || st.escImp || '' : st.perfil.escritorio_id;
  if (!id) { id = (await q(sb.from('escritorios').select('id').order('nome').limit(1)))[0]?.id || ''; if (vez !== st.vez) return null; }
  return st.escImp = id;
}
async function telaImportacao(params) {
  if (params.get('aba') === 'relatorio') { params.delete('aba'); params.delete('fonte'); return go('#/relatorios?' + params); }   // endereço antigo
  const id = await escritorioAtual(params);
  if (id == null) return;
  if (params.has('drive')) {   // voltou do Google
    const MSG = { ok: 'Google Drive conectado. Informe a pasta mãe e salve.', recusado: 'A conexão com o Google foi cancelada.', permissao: 'Faltou marcar a permissão do Google Drive. Conecte de novo e marque a caixinha.',
      expirou: 'O link do Google expirou. Clique em conectar de novo.', credencial: 'A credencial do Google está errada ou sem o endereço de retorno. Confira e tente de novo.' };
    toast(MSG[params.get('drive')] || 'Não foi possível conectar o Google Drive. Tente de novo.');
    params.delete('drive'); history.replaceState(null, '', '#/importacao?' + params);
  }
  if (params.get('fonte') === 'portal') return telaNacional(id, params.get('aba') === 'config' ? 'config' : 'notas');
  if (params.has('f')) (st.fEsc[id] = st.fEsc[id] || { q: '' }).chip = params.get('f');
  if (params.get('aba') === 'config') return telaRotina(id, null, true);
  return telaSefaz(id, params.get('aba') === 'downloads' ? 'downloads' : 'empresas');
}

async function telaSefaz(id, aba = 'empresas') {
  const vez = ++st.vez;
  st.reexibir = st.sefaz = () => telaSefaz(id, aba);
  const [b, cred, pcs, conts] = await Promise.all([carregarBase(id), guardado('cred|' + id, () => q(sb.from('credenciais_sefaz').select('*').eq('escritorio_id', id).maybeSingle())),
    guardado('pcs', carregarPcs, txtPcs), guardado('conts|' + id, () => carregarContadores(id))]);
  const nomeCont = Object.fromEntries((conts || []).map(c => [c.id, c.nome]));
  const temCont = !!conts?.length;
  const es = b.escritorios.find(e => e.id === id);
  if (!es) return layout(vez, 'importacao', '<div class="empty">Cadastre um escritório para começar a importar.</div>');
  let ne = 0, ns = 0;
  const D = { ok: 0, fila: 0, erro: 0, nao: 0, antigo: 0, base: 0 };
  const mesNoSite = Object.values(b.dlMap).some(d => d.guardado_em);   // mês todo no formato antigo: o card conta como antes
  for (const e of b.empresas) {
    ne += qtd(b, e, 'entrada') || 0; ns += qtd(b, e, 'saida') || 0;
    const k = chaveDl(b, e); if (k !== 'fora') { D.base++; D[!['ok', 'atencao'].includes(k) ? k : mesNoSite && faltaSefaz(b, e) ? 'antigo' : 'ok']++; }
  }
  let corpo = '';
  const sel = selecao[id] = selecao[id] || new Set();
  const ORD_DL = { Erro: 0, 'Atenção': 1, 'Na fila': 2, 'Não baixado': 3, OK: 4, Desligado: 5, 'Sem IE': 6 };
  const fe = st.fEsc[id] = st.fEsc[id] || { q: '' }; fe.chip = fe.chip || 'todas'; fe.cont = temCont ? fe.cont || '' : '';
  // DF sem procuração, ainda no certificado do escritório: oferece trocar.
  const semProc = e => eDF(e) && e.acesso_df !== 'proprio' && ['entrada', 'saida'].some(t => { const d = b.dlMap[e.id + t]; return d?.status === 'erro' && /não tem procuração/.test(d.mensagem || ''); });
  const goias = b.empresas.filter(e => e.ie && !eDF(e)), noDF = b.empresas.filter(eDF).length;
  // Goiás entra com CPF e senha do contador; o DF, com o certificado aberto no Chrome.
  const celAcesso = e => {
    if (eDF(e)) return `<button type="button" class="acesso" data-acesso-df="${e.id}" title="Clique para mudar o acesso">${e.acesso_df === 'proprio' ? `<span class="pill mu">Certificado próprio</span><div class="info sub" data-cert-de="${h(e.cnpj)}">DF · da empresa</div>` : '<span class="pill cont">Procuração</span><div class="info sub">DF · certificado do escritório</div>'}</button>`;
    if (!e.ie) return '—';
    const c = conts?.find(x => x.id === e.contador_id) || cred, falta = !c?.cpf || !c.senha_secret_id, ruim = c?.situacao === 'recusada';
    return `<button type="button" class="acesso" data-acesso="${e.id}" title="Clique para mudar o acesso"><span class="pill ${falta ? 'pe' : ruim ? 'er' : 'cont'}">Contador</span><div class="info ${falta || ruim ? 'er-t' : 'sub'}">${falta ? 'falta cadastrar' : ruim ? 'senha recusada' : h(c.nome || c.nome_contador || 'login do escritório')}</div></button>`;
  };
  // Linha de baixo do nome: o motivo do erro, a etapa do download ou quando terminou
  const infoDl = (e, c, l) => {
    const ds = ['entrada', 'saida'].filter(x => e['baixar_' + x]).map(x => b.dlMap[e.id + x]).filter(Boolean);
    if (!ds.length) return '';
    const ult = ds.reduce((x, d) => (x.atualizado_em > d.atualizado_em ? x : d));
    const linha = (t, cls = '') => `<div class="sub info ${cls}" title="${h(t)}">${h(t)}</div>`;
    if (c === 'er') { const d = ds.find(x => x.status === 'erro'); return linha(`${d.mensagem || 'Erro no download'} · ${haQuanto(d.atualizado_em)}`, 'er-t'); }
    if (l === 'Na fila') { const d = ds.find(x => ['fila', 'processando'].includes(x.status)); return linha(`${d.mensagem || (d.status === 'processando' ? 'Baixando…' : 'Na fila, esperando a vez')} · ${haQuanto(d.atualizado_em)}`); }
    if (semMovTudo(b, e)) return linha('Sem notas de entrada nem de saída no mês');
    if (l === 'Atenção') return linha('Um dos lados veio sem notas · ' + quando(ult.atualizado_em));
    if (c === 'ok' && ult.guardado_em) {
      const cz = ds.filter(x => x.status === 'concluido'), fim = new Date(new Date(ult.guardado_em).getTime() + 30 * 86400000), errD = cz.find(x => x.drive_erro && !x.drive_em);
      if (cz.every(x => x.drive_em)) return linha('Salvo no Google Drive · ' + quando(ult.drive_em || cz[0].drive_em));
      if (errD) return linha('No site, mas não foi para o Drive: ' + errD.drive_erro, 'er-t');
      return linha(fim > new Date() ? `Guardado no site até ${fim.toLocaleDateString('pt-BR')}` : `Importado ${quando(ult.guardado_em)} · o ZIP já saiu do site`);
    }
    if (c === 'ok') return linha('Baixado na pasta ' + quando(ult.atualizado_em));
    return '';
  };
  if (aba === 'empresas') {
    const cont = { erro: 0, fila: 0, nao: 0, atencao: 0, ok: 0, fora: 0, semmov: 0 };
    const linhas = b.empresas.map(e => {
      const [c, l] = statusDownload(b, e), k = chaveDl(b, e), sm = semMovTudo(b, e);
      cont[k]++; if (sm) cont.semmov++;
      const bx = e.ie || (String(e.uf || '').toUpperCase() === 'DF' ? String(e.cnpj || '').replace(/\D/g, '') : '');   // DF baixa pelo CNPJ
      return `<tr class="click ${c === 'er' ? 'lin-er' : ''}" title="Clique na linha para abrir e editar a empresa" data-href="#/empresa/${e.id}" data-k="${k}" data-sm="${sm ? 1 : 0}" data-c="${e.contador_id || '-'}" data-t="${h(semAcento([e.razao_social, e.codigo, e.ie, e.cnpj, REGIMES[e.regime], nomeCont[e.contador_id]].join(' ')))} ${String(e.cnpj || '').replace(/\D/g, '')} ${String(e.ie || '').replace(/\D/g, '')}">
        <td class="chk-col">${bx ? `<input type="checkbox" class="selEmp" data-ie="${h(bx)}" aria-label="Selecionar ${h(e.razao_social)}" ${sel.has(bx) ? 'checked' : ''}>` : ''}</td><td>${h(e.codigo || '')}</td>
        <td class="nome" data-ord="${h(e.razao_social)}"><b>${h(e.razao_social)}</b><div class="info sub" title="CNPJ ${h(e.cnpj || '—')}">${e.ie ? 'IE ' + h(e.ie) : 'CNPJ ' + h(e.cnpj || '—')} · ${h(REGIMES[e.regime] || '—')}</div></td>
        <td data-ord="${eDF(e) ? 'DF' : h(nomeCont[e.contador_id] || '')}">${celAcesso(e)}</td>
        <td data-ord="${ORD_DL[l] ?? 9}"><span class="pill ${sm ? 'sm' : c}">${sm ? 'Sem movimento' : l}</span>${infoDl(e, c, l)}</td>
        <td class="c">${qtd(b, e, 'entrada') ?? '—'}</td><td class="c">${qtd(b, e, 'saida') ?? '—'}</td>
        <td><div class="acts">${semProc(e) ? `<button type="button" class="btn s p" data-acesso-df="${e.id}" data-comecar="proprio">Usar certificado da empresa</button>` : ''}${bx ? `<button type="button" class="btn s ${c === 'er' && !semProc(e) ? 'p' : ''}" data-baixar-ie="${h(bx)}" title="Baixar só esta empresa">${c === 'er' ? 'Refazer' : 'Baixar'}</button>` : ''}</div></td></tr>`;
    }).join('');
    const chip = (k, nome, qt) => qt || k === 'todas' ? `<button type="button" class="chip ${fe.chip === k ? 'on' : ''}" data-chip="${k}">${nome} <em>${qt}</em></button>` : '';
    corpo = `<div id="dfprop"></div><div class="chips"><label class="busca" style="flex:0 1 300px;height:38px">${ic('M21 21l-4.3-4.3M11 18a7 7 0 100-14 7 7 0 000 14z')}<input id="fq" type="text" placeholder="Filtrar: nome, código, IE, CNPJ ou regime" value="${h(fe.q)}" autocomplete="off"></label>
      ${temCont ? `<label class="f cont-f">Contador<select id="fcontador"><option value="">Todos</option>${conts.map(c => `<option value="${c.id}" ${fe.cont === c.id ? 'selected' : ''}>${h(c.nome)}</option>`).join('')}${b.empresas.some(e => !e.contador_id) ? `<option value="-" ${fe.cont === '-' ? 'selected' : ''}>Login do escritório</option>` : ''}</select></label>` : ''}
      ${chip('todas', 'Todas', b.empresas.length)}${chip('erro', '<i class="r"></i>Erro', cont.erro)}${chip('fila', '<i class="y"></i>Na fila', cont.fila)}${chip('nao', '<i class="z"></i>Não baixado', cont.nao)}${chip('atencao', 'Atenção', cont.atencao)}${chip('ok', '<i class="g"></i>OK', cont.ok)}${chip('semmov', 'Sem movimento', cont.semmov)}${chip('fora', 'Sem IE ou desligada', cont.fora)}
      <span class="sub" id="fcont" style="margin-left:auto"></span></div>
    <div class="selbar card" id="selbar" hidden><span id="selqtd"></span><button type="button" class="btn s p" id="baixarSel">Baixar selecionadas</button><button type="button" class="btn s" id="exportarSel">Exportar</button><button type="button" class="btn s" id="limparSel">Limpar</button></div>
    <div class="card tbl-wrap">${b.empresas.length ? `<table class="tbl tnac" id="tabEmp"><thead><tr><th data-nosort class="chk-col"><input type="checkbox" id="selTodas" title="Selecionar todas as que estão aparecendo" aria-label="Selecionar todas"></th><th>Código</th><th>Empresa</th><th>Acesso</th><th>Situação</th><th class="c">Entrada</th><th class="c">Saída</th><th data-nosort></th></tr></thead><tbody>
      ${linhas}
      </tbody></table><div class="empty" id="fvazio" hidden>Nenhuma empresa com esse filtro. <a href="#" id="flimpar">Limpar filtro</a></div>` : `<div class="empty">Nenhuma empresa ainda. <a href="#/empresa/novo?esc=${id}">Cadastre</a> ou importe sua planilha.</div>`}</div>`;
  } else if (aba === 'downloads') {
    const dls = await guardado('hist|' + id, () => q(sb.from('downloads').select('*, empresas(razao_social)').eq('escritorio_id', id).order('atualizado_em', { ascending: false }).limit(100)));
    corpo = `<div class="card tbl-wrap">${dls.length ? `<table class="tbl" data-semlembrar><thead><tr><th>Quando</th><th>Empresa</th><th>Competência</th><th>Tipo</th><th class="c">Notas</th><th>Situação</th><th>Detalhe</th></tr></thead><tbody>
      ${dls.map(d => `<tr><td>${quando(d.atualizado_em)}</td><td>${h(d.empresas?.razao_social)}</td><td>${compNome(d.competencia)}</td><td>${d.tipo === 'entrada' ? 'Entrada' : 'Saída'}</td><td class="c">${d.qtd_notas ?? '—'}</td>
        <td><span class="pill ${ST_DL[d.status][0]}">${ST_DL[d.status][1]}</span></td><td class="sub">${h(d.mensagem || d.arquivo || '')}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Nenhum download ainda.</div>'}</div>`;
  }
  // Parou no meio? Mostra o motivo e continua da empresa que deu erro.
  const ultEx = (await q(sb.from('execucoes').select('status,mensagem,finalizada_em').eq('escritorio_id', id).eq('competencia', st.comp).order('solicitada_em', { ascending: false }).limit(1)).catch(() => []))[0];
  const nFalta = b.empresas.filter(e => faltaSefaz(b, e)).length;
  const parou = ultEx?.mensagem && ultEx.status === 'com_erros' && nFalta ? `<section class="card run" style="grid-template-columns:1fr auto;border-color:var(--er)"><div><div class="t">A importação parou</div><div class="d">${h(ultEx.mensagem)} ${ultEx.finalizada_em ? quando(ultEx.finalizada_em) + '.' : ''} O que já foi importado não será refeito.</div></div><button type="button" class="btn p" id="continuar" style="white-space:nowrap">Continuar de onde parou (${nFalta})</button></section>` : '';
  const chipErro = 'data-ir-chip="erro" title="Mostrar as empresas com erro"';
  await layout(vez, 'importacao', `${topoImportacao(b.escritorios, id, 'sefaz', `${seletorPc(es, pcs)}
        <button type="button" class="btn p" id="baixar" title="Baixar as notas de todas as empresas deste escritório">▶ Baixar todas</button>
        <button type="button" class="btn o" id="paraPc" title="Copia para a pasta deste computador as notas que já estão no site. Não abre a Sefaz.">Baixar neste computador</button>`)}
    ${abasSefaz(aba)}
    ${parou}
    ${goias.some(e => !e.contador_id) && (!cred || cred.situacao === 'recusada') ? `<section class="card run" style="grid-template-columns:1fr auto"><div><div class="t">${cred ? 'A Sefaz recusou a senha do contador' : 'Falta o login do contador'}</div><div class="d">${cred ? 'Atualize a senha para voltar a baixar.' : 'Sem ele, as notas de Goiás não são baixadas.'}</div></div><button type="button" class="btn s p" data-aba="config">Configurar</button></section>` : ''}
    <section class="kpis">
      ${kpi({ ico: 'baixar', cor: D.erro ? 'vm' : D.base && D.ok === D.base ? 'vd' : 'az', l: 'Downloads concluídos', v: D.ok, de: 'de ' + D.base, attrs: `data-ir-chip="${D.erro ? 'erro' : D.fila ? 'fila' : D.nao ? 'nao' : 'ok'}" title="Mostrar ${D.erro ? 'as empresas com erro' : D.fila ? 'as que estão na fila' : D.nao ? 'as que faltam baixar' : 'as concluídas'}"`,
        sub: [[D.erro, 'com erro'], [D.fila, 'na fila'], [D.nao, 'não baixado'], [D.antigo, 'só no formato antigo']].filter(x => x[0]).map(x => x.join(' ')).join(' · ') || 'tudo baixado', pct: D.base ? Math.round(D.ok / D.base * 100) : null })}
      ${kpi({ ico: 'entra', l: 'Notas de entrada', v: ne, sub: 'NF-e e NFC-e' })}
      ${kpi({ ico: 'sai', l: 'Notas de saída', v: ns, sub: 'NF-e e NFC-e' })}
      ${kpi({ ico: 'troca', cor: 'az', l: 'Login do contador', v: goias.length, sub: noDF ? `Goiás · ${noDF} no DF por certificado` : 'empresas de Goiás' })}
      ${kpi({ ico: 'erro', cor: D.erro ? 'vm' : 'vd', l: 'Empresas com erro', v: D.erro, sub: D.erro ? 'precisam refazer' : 'nenhum erro', attrs: D.erro ? chipErro : '' })}
    </section>
    ${corpo}`);
  // A aba e o filtro vão para o endereço: F5 e o botão Voltar do navegador mantêm onde a pessoa estava.
  const endereco = a => { const p = new URLSearchParams({ esc: id }); if (a !== 'empresas') p.set('aba', a); if (fe.chip !== 'todas') p.set('f', fe.chip);
    history.replaceState(null, '', '#/importacao?' + p); };
  ligarImportacao(id);
  $('#comp').onchange = e => { st.comp = e.target.value; telaSefaz(id, aba); };
  $$('[data-aba]').forEach(t => t.onclick = () => { if (t.dataset.aba === 'config') return go(`#/importacao?esc=${id}&aba=config`); endereco(t.dataset.aba); telaSefaz(id, t.dataset.aba); });
  if ($('[data-cert-de]')) certificadosAqui().then(x => { if (x?.programa) $$('[data-cert-de]').forEach(el => { const [t, ruim] = situacaoCert(certDaEmpresa(x, el.dataset.certDe)); el.textContent = 'DF · ' + t[0].toLowerCase() + t.slice(1); el.classList.toggle('er-t', ruim); el.classList.toggle('sub', !ruim); }); });
  $$('[data-acesso-df]').forEach(x => x.onclick = () => escolherAcessoDF(b.empresas.find(e => e.id === x.dataset.acessoDf), x.dataset.comecar));
  if (b.empresas.some(e => e.acesso_df === 'proprio')) quadroProprios(id);
  $$('[data-acesso]').forEach(x => x.onclick = () => conts?.length ? escolherContador(b.empresas.find(e => e.id === x.dataset.acesso), conts) : editarContador(id, { ...cred, padrao: true }));
  $$('tr.click').forEach(tr => tr.onclick = ev => { if (!ev.target.closest('a,button,input')) go(tr.dataset.href); });
  // Filtro na hora (sem buscar nada de novo): caixa de texto + botões com a contagem
  const filtrar = () => {
    const tab = $('#tabEmp'); if (!tab) return;
    const t = semAcento(fe.q.trim()); let vis = 0;
    for (const tr of tab.tBodies[0].rows) {
      const ok = (fe.chip === 'todas' || (fe.chip === 'semmov' ? tr.dataset.sm === '1' : tr.dataset.k === fe.chip)) && (!t || tr.dataset.t.includes(t)) && (!fe.cont || tr.dataset.c === fe.cont);
      tr.hidden = !ok; if (ok) vis++;
    }
    $$('[data-chip]').forEach(c => c.classList.toggle('on', c.dataset.chip === fe.chip));
    $('#fcont').textContent = vis === b.empresas.length ? '' : `mostrando ${vis} de ${b.empresas.length}`;
    $('#fvazio').hidden = vis > 0; tab.hidden = !vis;
  };
  if ($('#fq')) {
    $('#fq').oninput = e => { fe.q = e.target.value; filtrar(); atualizarSel(); };
    if ($('#fcontador')) $('#fcontador').onchange = e => { fe.cont = e.target.value; filtrar(); atualizarSel(); };
    $$('[data-chip]').forEach(c => c.onclick = () => { fe.chip = fe.chip === c.dataset.chip ? 'todas' : c.dataset.chip; endereco(aba); filtrar(); atualizarSel(); });
    if ($('#flimpar')) $('#flimpar').onclick = ev => { ev.preventDefault(); fe.q = ''; fe.chip = 'todas'; fe.cont = ''; if ($('#fcontador')) $('#fcontador').value = ''; $('#fq').value = ''; endereco(aba); filtrar(); atualizarSel(); };
  }
  $$('[data-ir-chip]').forEach(c => c.onclick = () => { fe.chip = c.dataset.irChip; fe.q = ''; endereco('empresas'); if (aba !== 'empresas') return telaSefaz(id, 'empresas'); $('#fq').value = ''; filtrar(); atualizarSel(); $('.chips')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
  ligarSeletorPc(id);
  $('#paraPc').onclick = () => {
    const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
    fundo.innerHTML = `<div class="card modal" role="dialog" aria-modal="true" aria-label="Baixar neste computador" style="max-width:620px;max-height:90vh;overflow:auto"><div id="cdest" style="display:flex;flex-direction:column;gap:10px"><div class="empty">Carregando…</div></div><div style="display:flex;justify-content:flex-end"><button type="button" class="btn" id="pcfechar">Fechar</button></div></div>`;
    document.body.appendChild(fundo);
    fundo.querySelector('#pcfechar').onclick = () => fundo.remove(); fundo.onkeydown = e => { if (e.key === 'Escape') fundo.remove(); }; fundo.querySelector('#pcfechar').focus();
    const ex = goias[0] || b.empresas.find(eDF); telaNacional.destinoSefaz(id, ex && { codigo: ex.codigo, nome: ex.razao_social, df: noDF > 0 });
  };
  $('#baixar').onclick = () => baixarTodas(id);
  if ($('#continuar')) $('#continuar').onclick = () => baixarTodas(id, true);
  $$('[data-baixar-ie]').forEach(bt => bt.onclick = ev => { ev.stopPropagation(); pedirExecucao(id, bt.dataset.baixarIe); });
  // Selecionar algumas empresas e baixar só elas
  const caixas = () => $$('.selEmp').filter(cx => !cx.closest('tr').hidden);   // só as que estão aparecendo
  const atualizarSel = () => {
    const bar = $('#selbar'); if (!bar) return;
    bar.hidden = !sel.size;
    $('#selqtd').innerHTML = `<b>${sel.size}</b> ${sel.size === 1 ? 'empresa selecionada' : 'empresas selecionadas'}`;
    const todas = $('#selTodas'), cx = caixas(), marc = cx.filter(x => x.checked).length;
    if (todas) { todas.checked = !!cx.length && marc === cx.length; todas.indeterminate = marc > 0 && marc < cx.length; }
  };
  $$('.selEmp').forEach(cx => {
    cx.onclick = ev => ev.stopPropagation();
    cx.onchange = () => { cx.checked ? sel.add(cx.dataset.ie) : sel.delete(cx.dataset.ie); atualizarSel(); };
    cx.parentElement.onclick = ev => { ev.stopPropagation(); if (ev.target !== cx) { cx.checked = !cx.checked; cx.onchange(); } };
  });
  if ($('#selTodas')) {
    $('#selTodas').parentElement.onclick = ev => ev.stopPropagation();
    $('#selTodas').onchange = e => { caixas().forEach(cx => { cx.checked = e.target.checked; cx.checked ? sel.add(cx.dataset.ie) : sel.delete(cx.dataset.ie); }); atualizarSel(); };
  }
  if ($('#limparSel')) $('#limparSel').onclick = () => { sel.clear(); $$('.selEmp').forEach(cx => cx.checked = false); atualizarSel(); };
  const escolhidas = () => b.empresas.filter(e => e.ie && sel.has(e.ie));
  if ($('#exportarSel')) $('#exportarSel').onclick = async () => {
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
    const dados = [['Código', 'Empresa', 'IE', 'CNPJ', 'Regime', 'Notas entrada', 'Notas saída', 'Download'],
      ...escolhidas().map(e => [e.codigo || '', e.razao_social, e.ie || '', e.cnpj || '', REGIMES[e.regime] || '', qtd(b, e, 'entrada') ?? '', qtd(b, e, 'saida') ?? '', statusDownload(b, e)[1]])];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dados), 'Empresas');
    XLSX.writeFile(wb, `empresas-${es.nome.replace(/[^\w]+/g, '-').toLowerCase()}-${st.comp.slice(0, 7)}.xlsx`);
  };
  if ($('#baixarSel')) $('#baixarSel').onclick = async () => {
    const ies = [...sel]; if (!ies.length) return;
    await pedirExecucao(id, ies.join(','));
    sel.clear(); $$('.selEmp').forEach(cx => cx.checked = false); atualizarSel();
  };
  filtrar(); atualizarSel();
}

// Janela para marcar a mesma obrigação em várias empresas. Devolve true se marcou.
async function marcarAtividade(b, emps) {
  const r = await new Promise(resolve => {
    const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
    fundo.innerHTML = `<form class="card modal" role="dialog" aria-modal="true"><h2 style="font-size:18px">Marcar atividade em ${emps.length} ${emps.length === 1 ? 'empresa' : 'empresas'}</h2>
      <div class="sub">Competência ${compNome(st.comp)}. Só muda nas empresas que têm essa obrigação.</div>
      <label class="f">Obrigação<select name="ob">${OBRIG.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label class="f">Marcar como<select name="st"><option value="ok">OK (entregue)</option><option value="pendente">Pendente</option><option value="atrasado">Atraso</option><option value="na">N/A</option></select></label>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="mcanc">Cancelar</button><button type="submit" class="btn p">Marcar</button></div></form>`;
    document.body.appendChild(fundo);
    const fechar = v => { fundo.remove(); resolve(v); };
    fundo.querySelector('#mcanc').onclick = () => fechar(null);
    fundo.onclick = e => { if (e.target === fundo) fechar(null); };
    fundo.querySelector('form').onsubmit = e => { e.preventDefault(); const fd = new FormData(e.target); fechar({ ob: fd.get('ob'), st: fd.get('st') }); };
  });
  if (!r) return false;
  const alvo = emps.filter(e => temOb(b, e, r.ob));
  if (!alvo.length) { toast('Nenhuma das empresas escolhidas tem essa obrigação.'); return false; }
  await q(sb.from('entregas').upsert(alvo.map(e => ({ empresa_id: e.id, competencia: st.comp, obrigacao: r.ob, status: r.st, atualizado_por: st.session.user.id, atualizado_em: new Date().toISOString() }))));
  limparCache(); toast(`Atividade marcada em ${alvo.length} ${alvo.length === 1 ? 'empresa' : 'empresas'}.`); return true;
}

// ---------- escritório: cadastro, empresas e usuários ----------
async function telaEscritorio(id, aba = 'empresas') {
  const vez = ++st.vez;
  if (!eAdmin() && id !== st.perfil.escritorio_id) return go('#/escritorio/' + st.perfil.escritorio_id);
  const [b, conts] = await Promise.all([carregarBase(id), carregarContadores(id)]);
  const es = b.escritorios.find(e => e.id === id);
  if (!es) return layout(vez, 'escritorios', '<div class="empty">Escritório não encontrado.</div>');
  const nomeCont = Object.fromEntries((conts || []).map(c => [c.id, c.nome])), temCont = !!conts?.length;
  const filtro = st.fCad = st.fCad?.id === id ? st.fCad : { id, q: '' };
  let corpo;
  if (aba === 'usuarios' && eAdmin()) {
    const perfis = eAdmin() ? await q(sb.from('perfis').select('*').order('email')) : [];
    const doEsc = perfis.filter(p => p.escritorio_id === id);
    const livres = perfis.filter(p => !p.escritorio_id && p.papel !== 'admin');
    corpo = `<div class="cols"><div class="card tbl-wrap">${doEsc.length ? `<table class="tbl"><thead><tr><th>Nome</th><th>E-mail</th><th></th></tr></thead><tbody>
      ${doEsc.map(p => `<tr><td>${h(p.nome)}</td><td>${h(p.email)}</td><td style="text-align:right"><button type="button" class="btn s" data-tirar="${p.user_id}">Remover acesso</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Ninguém deste escritório tem acesso ainda.</div>'}</div>
      <div class="card pad" style="display:flex;flex-direction:column;gap:12px"><h2>Dar acesso</h2>
        <div class="sub">1. No Supabase, em Authentication → Users, use "Invite user" com o e-mail da pessoa.<br>2. Depois que ela entrar, ela aparece aqui para você ligar a este escritório.</div>
        ${livres.length ? `<label class="f">Usuário<select id="livre">${livres.map(p => `<option value="${p.user_id}">${h(p.email)}</option>`).join('')}</select></label><button type="button" class="btn p" id="ligar">Ligar a ${h(es.nome)}</button>` : '<div class="sub">Nenhum usuário novo esperando.</div>'}
      </div></div>`;
  } else {
    corpo = `<div class="chips"><label class="busca" style="flex:0 1 320px;height:38px"><input id="cq" type="text" placeholder="Filtrar: nome, código, IE, CNPJ ou regime" value="${h(filtro.q)}" autocomplete="off"></label><span class="sub" id="ccont"></span></div>
    <div class="card tbl-wrap">${b.empresas.length ? `<table class="tbl" id="tabCad"><thead><tr><th>Cód.</th><th>Empresa</th><th>CNPJ</th><th>IE</th><th>UF</th><th>Regime</th>${temCont ? '<th>Contador</th>' : ''}<th>Atividade</th></tr></thead><tbody>
      ${b.empresas.map(e => `<tr class="click" data-href="#/empresa/${e.id}" title="Clique para abrir e editar" data-t="${h(semAcento([e.codigo, e.razao_social, e.cnpj, e.ie, REGIMES[e.regime], nomeCont[e.contador_id]].join(' ')))} ${String(e.cnpj || '').replace(/\D/g, '')}">
        <td>${h(e.codigo || '')}</td><td><a href="#/empresa/${e.id}" style="font-weight:600">${h(e.razao_social)}</a></td><td>${h(e.cnpj || '—')}</td><td>${h(e.ie || '—')}</td><td>${h(e.uf || '—')}</td><td>${REGIMES[e.regime] || '—'}</td>${temCont ? `<td>${e.contador_id ? `<span class="pill cont">${h(nomeCont[e.contador_id] || '?')}</span>` : '<span class="sub">Escritório</span>'}</td>` : ''}<td>${h(e.atividade || '—')}</td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">Nenhuma empresa ainda. <a href="#/empresa/novo?esc=${id}">Cadastre</a> ou importe sua planilha.</div>`}</div>`;
  }
  await layout(vez, 'escritorios', `
    <div class="top"><div>${eAdmin() ? `<div class="sub"><a href="#/escritorios">Escritórios</a> / ${h(es.nome)}</div>` : ''}<h1>${h(es.nome)}</h1><div class="sub" style="margin-top:6px">${b.empresas.length} ${b.empresas.length === 1 ? 'empresa' : 'empresas'}${es.cnpj ? ' · CNPJ ' + h(es.cnpj) : ''}</div></div>
      <div class="filters"><a class="btn p lk" href="#/importacao?esc=${id}">Importar notas</a><a class="btn lk" href="#/entregas?esc=${id}">Atividades mensais</a><a class="btn lk" href="#/empresa/novo?esc=${id}">+ Nova empresa</a>
        ${eAdmin() ? '<details class="mais"><summary class="btn">⋯ Mais</summary><div class="card mais-menu"><button type="button" id="editarEsc">Editar escritório</button><button type="button" id="excluirEsc" class="perigo">Excluir escritório</button></div></details>' : ''}</div></div>
    <div class="tabs"><button type="button" class="tab ${aba === 'usuarios' ? '' : 'on'}" data-aba="empresas">Empresas</button>${eAdmin() ? `<button type="button" class="tab ${aba === 'usuarios' ? 'on' : ''}" data-aba="usuarios">Usuários do escritório</button>` : ''}</div>
    ${corpo}`);
  $$('[data-aba]').forEach(t => t.onclick = () => { history.replaceState(null, '', '#/escritorio/' + id + (t.dataset.aba === 'usuarios' ? '?aba=usuarios' : '')); telaEscritorio(id, t.dataset.aba); });
  $$('tr.click').forEach(tr => tr.onclick = ev => { if (!ev.target.closest('a,button,input')) go(tr.dataset.href); });
  const mais = $('details.mais'); if (mais) mais.querySelectorAll('button').forEach(x => x.addEventListener('click', () => { mais.open = false; }));
  if ($('#cq') && $('#tabCad')) {
    const filtrar = () => { const t = semAcento(filtro.q.trim()); let vis = 0; for (const tr of $('#tabCad').tBodies[0].rows) { tr.hidden = !!t && !tr.dataset.t.includes(t); if (!tr.hidden) vis++; }
      $('#ccont').textContent = t ? `mostrando ${vis} de ${b.empresas.length}` : ''; };
    $('#cq').oninput = e => { filtro.q = e.target.value; filtrar(); }; filtrar();
  }
  if ($('#editarEsc')) $('#editarEsc').onclick = async () => {
    if (await editarEscritorio(es)) telaEscritorio(id, aba);
  };
  if ($('#excluirEsc')) $('#excluirEsc').onclick = async () => {
    const ok = await confirmarComSenha(`Excluir ${es.nome}?`, `Apaga o escritório, as ${b.empresas.length} empresas dele, o histórico de downloads, as entregas, os alertas e a senha da Sefaz. Não tem como desfazer. Os XMLs já salvos no computador continuam lá.`);
    if (!ok) return;
    await q(sb.from('escritorios').delete().eq('id', id));
    limparCache(); toast('Escritório excluído.'); go('#/escritorios');
  };
  if ($('#ligar')) $('#ligar').onclick = async () => {
    await q(sb.from('perfis').update({ escritorio_id: id }).eq('user_id', $('#livre').value));
    toast('Acesso liberado.'); telaEscritorio(id, 'usuarios');
  };
  $$('[data-tirar]').forEach(bt => bt.onclick = async () => {
    await q(sb.from('perfis').update({ escritorio_id: null }).eq('user_id', bt.dataset.tirar));
    telaEscritorio(id, 'usuarios');
  });
}

// ---------- empresa ----------
const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
// Planilha: se a coluna UF trouxer o nome da cidade, ele vai para Cidade e a UF fica GO.
function ufCidade(uf, cidade) {
  const u = String(uf ?? '').trim().toUpperCase(), c = String(cidade ?? '').trim();
  return UFS.includes(u) ? { uf: u, cidade: c || null } : { uf: 'GO', cidade: c || String(uf ?? '').trim() || null };
}
async function telaEmpresa(id, params) {
  const vez = ++st.vez;
  const nova = id === 'novo';
  const [empBanco, escs, rotinas] = await Promise.all([
    nova ? null : q(sb.from('empresas').select('*').eq('id', id).maybeSingle()),
    q(sb.from('escritorios').select('id,nome').order('nome')),
    q(sb.from('rotinas').select('escritorio_id,pasta_destino')),
  ]);
  if (!nova && !empBanco) return naoEncontrado('Empresa não encontrada', 'Ela pode ter sido excluída, ou o link está desatualizado.');
  const emp = empBanco || { escritorio_id: params.get('esc') || st.perfil.escritorio_id, uf: 'GO', cidade: '', baixar_entrada: true, baixar_saida: true, incluir_eventos: true, modelo: 'todos', exibir_canceladas: false, obrigacoes: ['impt_nfs', 'apuracao'] };
  const es = escs.find(e => e.id === emp.escritorio_id);
  const rot = rotinas.find(r => r.escritorio_id === emp.escritorio_id);
  const sel = (v, a) => v === a ? 'selected' : '';
  const conts = await carregarContadores(emp.escritorio_id);
  await layout(vez, 'escritorios', `
    <div class="top"><div><div class="sub"><a href="#/escritorio/${emp.escritorio_id}">${h(es?.nome || 'Escritório')}</a> / ${nova ? 'Nova empresa' : h(emp.razao_social)}</div><h1>${nova ? 'Cadastrar empresa' : 'Editar empresa'}</h1></div></div>
    <div class="cols form">
      <form id="f" style="display:flex;flex-direction:column;gap:20px">
        <section class="card pad" style="display:flex;flex-direction:column;gap:16px">
          <h2>Dados da empresa</h2>
          ${eAdmin() ? `<label class="f">Escritório<select name="escritorio_id">${escs.map(e => `<option value="${e.id}" ${sel(e.id, emp.escritorio_id)}>${h(e.nome)}</option>`).join('')}</select></label>` : ''}
          <div class="g3"><label class="f">Código<input name="codigo" value="${h(emp.codigo)}"></label>
            <label class="f" style="grid-column:span 2">Razão social<input name="razao_social" required value="${h(emp.razao_social)}"></label></div>
          <div class="g3"><label class="f">CNPJ<input name="cnpj" value="${h(emp.cnpj)}"></label>
            <label class="f">Inscrição estadual<input name="ie" value="${h(emp.ie)}" inputmode="numeric"></label>
            <label class="f">UF<select name="uf" id="ufEmp">${UFS.map(u => `<option value="${u}" ${sel(u, UFS.includes(emp.uf) ? emp.uf : 'GO')}>${u}${u === 'GO' ? ' — Sefaz Goiás (pela IE)' : u === 'DF' ? ' — Agênci@Net (pelo CNPJ)' : ''}</option>`).join('')}</select></label></div>
          <label class="f">Cidade<input name="cidade" value="${h(emp.cidade || (UFS.includes(emp.uf) ? '' : emp.uf || ''))}" placeholder="opcional"></label>
          <div class="g2"><label class="f">Regime<select name="regime"><option value="">—</option>${Object.entries(REGIMES).map(([k, l]) => `<option value="${k}" ${sel(k, emp.regime)}>${l}</option>`).join('')}</select></label>
            <label class="f">Atividade<input name="atividade" value="${h(emp.atividade)}" placeholder="comércio, serviço, indústria"></label></div>
        </section>
        <section class="card pad" style="display:flex;flex-direction:column;gap:12px">
          <h2 id="tDl">${emp.uf === 'DF' ? 'Download de notas no DF (Agênci@Net)' : 'Download de notas na Sefaz-GO'}</h2>
          <div class="sub" id="sGo" ${emp.uf === 'DF' ? 'hidden' : ''}>O robô usa o login do contador e a inscrição estadual acima. Sem IE, a empresa fica só no controle de entregas.</div>
          <div class="sub" id="sDf" ${emp.uf === 'DF' ? '' : 'hidden'}>No DF a extensão solicita os XMLs pelo <b>CNPJ</b> (a IE não é usada), com o certificado digital do escritório (procuração) aberto no Chrome. Entrada = Destinatário, Saída = Emitente; o modelo abaixo decide NF-e, NFC-e ou as duas. O DF pode levar até 2 dias para liberar: a extensão confere a cada 30 min e baixa sozinha. Salva na mesma pasta (EMPRESA &rsaquo; NOTAS &rsaquo; MMAAAA).</div>
          ${conts ? `<label class="f" id="contGo" ${emp.uf === 'DF' ? 'hidden' : ''}>Contador (login usado na Sefaz)<select name="contador_id"><option value="">Login do escritório (padrão)</option>${conts.map(c => `<option value="${c.id}" ${sel(c.id, emp.contador_id)}>${h(c.nome)}${!c.cpf || !c.senha_secret_id ? ' — falta CPF e senha' : ''}</option>`).join('')}</select>
            <span class="sub" style="font-weight:400">Em branco = usa o login do escritório. Os contadores ficam em <a href="#/importacao?esc=${emp.escritorio_id}&aba=config">Importação, Sefaz, Acesso e rotina</a>.</span></label>` : ''}
          <div class="g2"><div>
            <label class="chk"><input type="checkbox" name="baixar_entrada" ${emp.baixar_entrada ? 'checked' : ''}>Baixar notas de entrada</label>
            <label class="chk"><input type="checkbox" name="baixar_saida" ${emp.baixar_saida ? 'checked' : ''}>Baixar notas de saída</label>
            <label class="chk" id="evGo" ${emp.uf === 'DF' ? 'hidden' : ''}><input type="checkbox" name="incluir_eventos" ${emp.incluir_eventos ? 'checked' : ''}>Incluir eventos (cancelamento, CC-e)</label></div>
            <div style="display:flex;flex-direction:column;gap:12px">
            <label class="f">Modelo da NF-e<select name="modelo"><option value="todos" ${sel('todos', emp.modelo)}>Todos</option><option value="55" ${sel('55', emp.modelo)}>55 (NF-e)</option><option value="65" ${sel('65', emp.modelo)}>65 (NFC-e)</option></select></label>
            <label class="f" id="cancGo" ${emp.uf === 'DF' ? 'hidden' : ''}>Notas canceladas<select name="exibir_canceladas"><option value="false">Não exibir</option><option value="true" ${emp.exibir_canceladas ? 'selected' : ''}>Exibir</option></select></label></div></div>
          <label class="f">Pasta mãe desta empresa no computador
            <input name="pasta" value="${h(emp.pasta)}" placeholder="${h(rot?.pasta_destino || 'C:\\Notas')}">
            <span class="sub" style="font-weight:400">Ex.: C:\\Clientes. Dentro dela a automação procura a pasta da empresa (pelo código ou pelo nome) e, se não achar, cria "${h(emp.codigo ? emp.codigo + ' - ' : '')}${h(emp.razao_social || 'Empresa')}". Lá dentro cria a pasta do mês (ex.: 102026) com Entrada_102026.zip e Saida_102026.zip. Em branco, usa a pasta mãe da Rotina.</span>
          </label>
        </section>
        <section class="card pad" style="display:flex;flex-direction:column;gap:8px">
          <h2>Atividades mensais dessa empresa</h2>
          <div class="sub">A Impt. Portal aparece sozinha quando a empresa é habilitada em Importação, Portal Nacional.</div>
          <div class="g3">${OBRIG_CAD.map(([k, l]) => `<label class="chk"><input type="checkbox" name="ob_${k}" ${emp.obrigacoes.includes(k) ? 'checked' : ''}>${l}</label>`).join('')}</div>
        </section>
        <div style="display:flex;gap:10px;justify-content:space-between;flex-wrap:wrap">
          <div style="display:flex;gap:10px;flex-wrap:wrap">${nova ? '' : '<button type="button" class="btn" id="desativar">Desativar</button><button type="button" class="btn del-o" id="excluirEmp">Excluir empresa</button>'}</div>
          <div style="display:flex;gap:10px"><a class="btn lk" href="#/escritorio/${emp.escritorio_id}" >Cancelar</a><button class="btn p" type="submit">Salvar empresa</button></div>
        </div>
      </form>
      <aside class="card pad" style="display:flex;flex-direction:column;gap:14px">
        <h2>Importar várias de uma vez</h2>
        <div style="font-size:14px;color:var(--ink2)">Envie a planilha que você usa hoje. Colunas lidas: Código, IE, CNPJ, Clientes, Regime, Atividade, UF, Cidade.</div>
        <label class="btn o" style="display:inline-flex;align-items:center;justify-content:center">Importar planilha Excel<input type="file" id="arq" accept=".xlsx,.xls,.csv" hidden></label>
        <div id="imp" class="sub"></div>
      </aside>
    </div>`);
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (fd.get('uf') === 'DF' && String(fd.get('cnpj') || '').replace(/\D/g, '').length < 11) { toast('Empresa do DF: preencha o CNPJ (o download no DF é feito pelo CNPJ).'); return; }
    const doc = String(fd.get('cnpj') || '').replace(/[.\s/-]/g, '');   // 11 dígitos = CPF (produtor rural)
    if (doc && !/^\d{11}$/.test(doc) && !cnpjValido(doc)) { toast('CNPJ inválido: o dígito verificador não confere. Confira o número antes de salvar.'); e.target.cnpj.focus(); return; }
    const reg = {
      escritorio_id: fd.get('escritorio_id') || emp.escritorio_id,
      codigo: fd.get('codigo') || null, razao_social: fd.get('razao_social').trim(), cnpj: fd.get('cnpj') || null,
      ie: (fd.get('ie') || '').replace(/\D/g, '') || null, uf: fd.get('uf') || 'GO', cidade: (fd.get('cidade') || '').trim() || null, regime: fd.get('regime') || null,
      atividade: fd.get('atividade') || null, baixar_entrada: fd.has('baixar_entrada'), baixar_saida: fd.has('baixar_saida'),
      incluir_eventos: fd.has('incluir_eventos'), modelo: fd.get('modelo'), exibir_canceladas: fd.get('exibir_canceladas') === 'true',
      obrigacoes: OBRIG_CAD.map(([k]) => k).filter(k => fd.has('ob_' + k)),
      pasta: (fd.get('pasta') || '').trim().replace(/[\\/]+$/, '') || null,
    };
    // Contador: só os do escritório desta empresa (mudou de escritório = volta para o login do escritório).
    if (conts) reg.contador_id = reg.escritorio_id === emp.escritorio_id ? fd.get('contador_id') || null : null;
    if (nova) await q(sb.from('empresas').insert(reg)); else await q(sb.from('empresas').update(reg).eq('id', id));
    limparCache(); toast('Empresa salva.'); go('#/escritorio/' + reg.escritorio_id);
  };
  $('#ufEmp').onchange = () => {
    const df = $('#ufEmp').value === 'DF';
    $('#tDl').textContent = df ? 'Download de notas no DF (Agênci@Net)' : 'Download de notas na Sefaz-GO';
    ['#sGo', '#contGo', '#evGo', '#cancGo'].forEach(x => { if ($(x)) $(x).hidden = df; }); $('#sDf').hidden = !df;
  };
  if ($('#excluirEmp')) $('#excluirEmp').onclick = async () => {
    const ok = await confirmarComSenha(`Excluir ${emp.razao_social}?`, 'Apaga a empresa, o histórico de downloads e as entregas dela. Não tem como desfazer. Se for só parar de baixar, use Desativar.');
    if (!ok) return;
    await q(sb.from('empresas').delete().eq('id', id));
    limparCache(); toast('Empresa excluída.'); go('#/escritorio/' + emp.escritorio_id);
  };
  if ($('#desativar')) $('#desativar').onclick = async () => {
    if (!confirm('Desativar esta empresa? Ela some dos painéis e o robô para de baixar.')) return;
    await q(sb.from('empresas').update({ ativa: false }).eq('id', id)); limparCache(); go('#/escritorio/' + emp.escritorio_id);
  };
  $('#arq').onchange = e => importarPlanilha(e.target.files[0], emp.escritorio_id);
}

async function importarPlanilha(arq, escritorioId) {
  if (!arq) return;
  const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
  const wb = XLSX.read(await arq.arrayBuffer());
  const linhas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  const ih = linhas.findIndex(r => r.some(c => norm(c) === 'CNPJ'));
  if (ih < 0) return $('#imp').textContent = 'Não achei a coluna CNPJ na planilha.';
  const cab = linhas[ih].map(norm);
  const col = (...nomes) => cab.findIndex(c => nomes.includes(c));
  const c = { cod: col('CODIGO', 'COD'), ie: col('IE', 'INSCRICAO ESTADUAL'), cnpj: col('CNPJ'), nome: col('CLIENTES', 'CLIENTE', 'RAZAO SOCIAL', 'EMPRESA'), reg: col('REGIME'), atv: col('ATIVIDADE'), uf: col('UF'), cid: col('CIDADE', 'MUNICIPIO') };
  const regime = r => { const x = norm(r); return x.startsWith('SIMPLES') ? 'simples' : x.includes('PRESUMIDO') ? 'presumido' : x.includes('REAL') ? 'real' : x.includes('MEI') ? 'mei' : x ? 'outro' : null; };
  const regs = linhas.slice(ih + 1).filter(r => c.nome >= 0 && String(r[c.nome]).trim()).map(r => ({
    escritorio_id: escritorioId, codigo: c.cod >= 0 ? String(r[c.cod]).trim() || null : null,
    ie: c.ie >= 0 ? String(r[c.ie]).replace(/\D/g, '') || null : null, cnpj: c.cnpj >= 0 ? String(r[c.cnpj]).trim() || null : null,
    razao_social: String(r[c.nome]).trim(), regime: c.reg >= 0 ? regime(r[c.reg]) : null,
    atividade: c.atv >= 0 ? String(r[c.atv]).trim() || null : null, ...ufCidade(c.uf >= 0 ? r[c.uf] : '', c.cid >= 0 ? r[c.cid] : ''),
    obrigacoes: ['impt_nfs', 'apuracao'].concat(c.reg >= 0 && regime(r[c.reg]) === 'simples' ? ['pgdas'] : []),
  }));
  if (!regs.length) return $('#imp').textContent = 'Nenhuma empresa encontrada na planilha.';
  const ruins = regs.filter(r => r.cnpj && !/^\d{11}$/.test(r.cnpj.replace(/\D/g, '')) && !cnpjValido(r.cnpj));
  const aviso = ruins.length ? `\n\nAtenção: CNPJ inválido em ${ruins.length}:\n${ruins.slice(0, 10).map(r => `${r.razao_social} (${r.cnpj})`).join('\n')}${ruins.length > 10 ? '\n…' : ''}` : '';
  if (!confirm(`Importar ${regs.length} empresas para este escritório?${aviso}`)) return;
  await q(sb.from('empresas').insert(regs));
  limparCache(); st.indice = null; toast(`${regs.length} empresas importadas.`); go('#/escritorio/' + escritorioId);
}

// ---------- alertas ----------
async function telaAlertas(f = { aba: 'abertos', tipo: '', esc: '' }) {
  const vez = ++st.vez;
  let qr = sb.from('alertas').select('*, escritorios(nome), empresas(razao_social)').order('criado_em', { ascending: false }).limit(200);
  if (f.aba === 'abertos') qr = qr.is('resolvido_em', null);
  if (f.aba === 'resolvidos') qr = qr.not('resolvido_em', 'is', null);
  if (f.tipo) qr = qr.eq('tipo', f.tipo);
  if (f.esc) qr = qr.eq('escritorio_id', f.esc);
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const [lista, abertos, resolvHoje, escs] = await Promise.all([
    q(qr), todos(() => sb.from('alertas').select('tipo,escritorio_id').is('resolvido_em', null).order('id')),
    sb.from('alertas').select('id', { count: 'exact', head: true }).gte('resolvido_em', hoje.toISOString()),
    q(sb.from('escritorios').select('id,nome').order('nome')),
  ]);
  const cnt = t => abertos.filter(a => a.tipo === t).length;
  const TAG = { erro: ['er', 'ERRO'], mudanca: ['mu', 'MUDANÇA'], aviso: ['pe', 'AVISO'] };
  const ACAO = ACAO_ALERTA;
  // "Marcar todos": vale para todos os abertos do filtro, inclusive os que passam dos 200 mostrados na lista.
  const doFiltro = f.aba === 'abertos' && lista.length ? abertos.filter(a => (!f.tipo || a.tipo === f.tipo) && (!f.esc || a.escritorio_id === f.esc)) : [];
  st.reexibir = () => telaAlertas(f);
  await layout(vez, 'alertas', `
    <div class="top"><div><div class="sub">Erros e mudanças de qualquer empresa${eAdmin() ? ', de todos os escritórios' : ''}</div><h1>Alertas</h1></div></div>
    <section class="kpis">
      ${kpi({ ico: 'erro', cor: cnt('erro') ? 'vm' : 'cz', l: 'Erros', v: cnt('erro'), sub: 'precisam de ação', on: f.tipo === 'erro', attrs: 'data-tipo="erro" title="Mostrar só os erros"' })}
      ${kpi({ ico: 'troca', cor: cnt('mudanca') ? 'az' : 'cz', l: 'Mudanças', v: cnt('mudanca'), sub: 'notas ou cadastro alterados', on: f.tipo === 'mudanca', attrs: 'data-tipo="mudanca" title="Mostrar só as mudanças"' })}
      ${kpi({ ico: 'sino', cor: cnt('aviso') ? 'am' : 'cz', l: 'Avisos', v: cnt('aviso'), sub: 'vale conferir', on: f.tipo === 'aviso', attrs: 'data-tipo="aviso" title="Mostrar só os avisos"' })}
      ${kpi({ ico: 'ok', cor: 'vd', l: 'Resolvidos hoje', v: resolvHoje.count || 0, sub: 'ver os resolvidos', on: f.aba === 'resolvidos', attrs: 'data-ver-resolvidos title="Mostrar os resolvidos"' })}
    </section>
    <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;border-bottom:1px solid var(--line)">
      <div style="display:flex;gap:4px">${[['abertos', `Abertos (${abertos.length})`], ['resolvidos', 'Resolvidos'], ['todos', 'Todos']].map(([k, l]) => `<button type="button" class="tab ${f.aba === k ? 'on' : ''}" data-aba="${k}" style="border-bottom-width:2px">${l}</button>`).join('')}</div>
      <div class="filters" style="padding-bottom:8px">
        <label class="f">Tipo<select id="ftipo"><option value="">Todos</option><option value="erro" ${f.tipo === 'erro' ? 'selected' : ''}>Erro</option><option value="mudanca" ${f.tipo === 'mudanca' ? 'selected' : ''}>Mudança</option><option value="aviso" ${f.tipo === 'aviso' ? 'selected' : ''}>Aviso</option></select></label>
        ${eAdmin() ? `<label class="f">Escritório<select id="fesc"><option value="">Todos</option>${escs.map(e => `<option value="${e.id}" ${e.id === f.esc ? 'selected' : ''}>${h(e.nome)}</option>`).join('')}</select></label>` : ''}
        ${doFiltro.length ? '<button type="button" class="btn" id="resolver-todos">Marcar todos como resolvidos</button>' : ''}
      </div>
    </div>
    <section class="card">${lista.length ? lista.map(a => `
      <div class="alert-row"><span class="tag ${TAG[a.tipo][0]}">${TAG[a.tipo][1]}</span>
        <div><div class="t">${h(a.titulo)}</div><div class="d">${h([a.escritorios?.nome, a.empresas?.razao_social].filter(Boolean).join(' · '))}${a.detalhe ? ' · ' + h(a.detalhe) : ''}</div></div>
        <div class="d">${quando(a.criado_em)}${a.resolvido_em ? '<br>resolvido ' + quando(a.resolvido_em) : ''}</div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          ${!a.resolvido_em && a.acao && ACAO[a.acao] ? `<button type="button" class="btn s p" data-acao="${a.acao}" data-comp="${h(a.competencia || '')}" data-esc="${a.escritorio_id}" data-id="${a.id}">${ACAO[a.acao]}</button>` : ''}
          ${!a.resolvido_em ? `<button type="button" class="btn s" data-resolver="${a.id}">Resolvido</button>` : ''}
        </div></div>`).join('') : '<div class="empty">Nenhum alerta aqui.</div>'}</section>`);
  const rec = (mud = {}) => telaAlertas({ aba: f.aba, tipo: $('#ftipo').value, esc: $('#fesc')?.value || '', ...mud });
  $$('[data-aba]').forEach(t => t.onclick = () => rec({ aba: t.dataset.aba }));
  $$('[data-tipo]').forEach(c => c.onclick = () => rec({ aba: 'abertos', tipo: f.tipo === c.dataset.tipo && f.aba === 'abertos' ? '' : c.dataset.tipo }));
  $('[data-ver-resolvidos]').onclick = () => rec({ aba: f.aba === 'resolvidos' ? 'abertos' : 'resolvidos', tipo: '' });
  $('#ftipo').onchange = () => rec(); if ($('#fesc')) $('#fesc').onchange = () => rec();
  if ($('#resolver-todos')) $('#resolver-todos').onclick = async () => {
    const n = doFiltro.length, qtd = (t, um, varios) => { const x = doFiltro.filter(a => a.tipo === t).length; return x ? `${x} ${x === 1 ? um : varios}` : ''; };
    const partes = [qtd('erro', 'erro', 'erros'), qtd('mudanca', 'mudança', 'mudanças'), qtd('aviso', 'aviso', 'avisos')].filter(Boolean).join(', ');
    const onde = f.esc ? escs.find(e => e.id === f.esc)?.nome : eAdmin() ? 'todos os escritórios' : '';
    if (!await confirmar(`Marcar ${n} ${n === 1 ? 'alerta' : 'alertas'} como ${n === 1 ? 'resolvido' : 'resolvidos'}?`,
      `${partes}${onde ? ' · ' + onde : ''}. Eles saem dos abertos e continuam na aba Resolvidos.${doFiltro.some(a => a.tipo === 'erro') ? ' Os downloads com erro não são refeitos.' : ''}`, 'Marcar como resolvidos', 'p')) return;
    // Só até o alerta mais novo da tela: o que chegou depois continua aberto.
    let up = sb.from('alertas').update({ resolvido_em: new Date().toISOString(), resolvido_por: st.session.user.id }).is('resolvido_em', null).lte('criado_em', lista[0].criado_em);
    if (f.tipo) up = up.eq('tipo', f.tipo);
    if (f.esc) up = up.eq('escritorio_id', f.esc);
    await q(up);
    toast(`${n} ${n === 1 ? 'alerta resolvido' : 'alertas resolvidos'}.`); carregarMenu(true); rec();
  };
  ligarAlertas(() => rec());
}

// ---------- programa do certificado (Sefaz DF sem perguntar o certificado) ----------
const VERSAO_PROGRAMA = 3;
const ARQ_PROGRAMA = ['INSTALAR.bat', 'DESINSTALAR.bat', 'instalar.ps1', 'programa.ps1', 'programa.bat'];
async function baixarPrograma(idExtensao) {
  const { default: JSZip } = await import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');
  const zip = new JSZip(), pasta = 'programa-do-certificado/';
  await Promise.all(ARQ_PROGRAMA.map(async a => {
    const r = await fetch(`./data/certificado/${a}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('Não consegui baixar o programa. Tente de novo.');
    zip.file(pasta + a, await r.arrayBuffer());
  }));
  zip.file(pasta + 'extensao-id.txt', idExtensao);   // o programa só responde a esta extensão
  const link = document.createElement('a'); link.href = URL.createObjectURL(await zip.generateAsync({ type: 'blob' })); link.download = 'programa-do-certificado.zip';
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
const extComCertificado = () => temExtensaoAqui() && cmpVer(document.documentElement.dataset.automacaoNotas, '3.17.0') >= 0;
// Certificados do Windows deste computador, lidos pela extensão. null = sem extensão, versão antiga ou sem o programa.
function certificadosAqui() {
  if (!extComCertificado()) return Promise.resolve(null);
  if (!st.certsP || Date.now() - st.certsEm > 60000) { st.certsEm = Date.now(); st.certsP = extDf('dfCertificados').catch(() => null); }
  return st.certsP;
}
function certDaEmpresa(x, cnpj) {
  const d = String(cnpj || '').toUpperCase().replace(/[^0-9A-Z]/g, ''), da = (x?.certificados || []).filter(c => c.doc === d || d.length === 14 && c.doc.length === 14 && c.doc.slice(0, 8) === d.slice(0, 8));
  return da.sort((a, b) => b.validade.localeCompare(a.validade))[0] || null;
}
const dataCert = c => new Date(c.validade).toLocaleDateString('pt-BR');
const situacaoCert = c => !c ? ['Não instalado neste computador', true] : new Date(c.validade) < new Date() ? [`Venceu em ${dataCert(c)}`, true] : [`Vence em ${dataCert(c)}`, false];
async function telaCertificados() {
  const vez = ++st.vez; st.certsP = null;
  const pcs = await guardado('pcs', carregarPcs, txtPcs), nome = pcs.find(p => p.id === meuPc())?.nome;
  const x = await certificadosAqui();
  const validos = (x?.certificados || []).filter(c => new Date(c.validade) > new Date()).sort((a, b) => a.nome.localeCompare(b.nome));
  const falta = !temExtensaoAqui() ? 'Abra esta página no computador que roda a extensão, com a extensão instalada.' : !extComCertificado() ? 'Atualize antes a extensão deste computador (3.17.0 ou mais nova), em Atualizações.' : !x ? 'A extensão não respondeu. Aperte F5.' : '';
  const velho = !!x?.programa && (x.versao || 1) < VERSAO_PROGRAMA;
  await layout(vez, 'certificados', `
    <div class="top"><div><h1>Certificados</h1><div class="sub">Para o Chrome entrar na Sefaz DF sem perguntar o certificado</div></div></div>
    <section class="card pad" style="display:flex;align-items:center;gap:20px;flex-wrap:wrap"><div style="flex:1;min-width:260px"><h2>Este computador${nome ? ': ' + h(nome) : ''} ${x?.programa ? `<span class="pill ${velho ? 'pe' : 'ok'}" style="margin-left:6px">${velho ? 'Falta atualizar' : 'Instalado'}</span>` : ''}</h2>
      <div class="sub" style="margin-top:4px">${falta || (velho ? 'Há uma versão nova do programa, com correção na troca do certificado. Baixe e execute INSTALAR por cima.' : x.programa ? 'O programa já está instalado. Não precisa executar de novo.' : 'O programa ainda não foi instalado aqui.')}</div></div>
      <button type="button" class="btn ${x?.programa && !velho ? '' : 'p'}" style="padding:0 22px" id="baixarprog" ${falta ? 'disabled' : ''}>Baixar programa (.zip)</button></section>
    ${x?.programa ? `<section class="card pad" style="display:flex;flex-direction:column;gap:10px"><h2>Certificado do escritório no DF</h2><div class="sub">Usado nas empresas com procuração.</div>
      <label class="f" style="max-width:520px">Certificado<select id="certesc"><option value="">${x.escritorio ? '' : 'Escolha o certificado'}</option>${validos.map(c => `<option value="${h(c.doc)}" ${c.doc === x.escritorio ? 'selected' : ''}>${h(c.nome)} · vence em ${dataCert(c)}</option>`).join('')}</select></label></section>` : ''}
    ${x?.programa && !x.anonima ? `<section class="card pad" style="display:flex;flex-direction:column;gap:10px"><h2>Falta um ajuste para as empresas com certificado próprio</h2><div class="sub">Clique no botão e ligue <b>Permitir no modo anônimo</b> na página que abrir. É uma vez só.</div><div><button type="button" class="btn s p" id="certanon">Abrir os detalhes da extensão</button></div></section>` : ''}
    ${x?.programa && !velho ? '' : `<section class="card pad"><h2>Como instalar</h2><ol style="font-size:15px;line-height:2;padding-left:20px;margin:10px 0 0"><li>Clique em <b>Baixar programa</b>.</li><li>Extraia o arquivo e dê dois cliques em <b>INSTALAR</b>.</li><li>Confirme no Windows, feche todas as janelas do Chrome e abra de novo.</li></ol><div class="sub" style="margin-top:10px">É uma vez só por computador.</div></section>`}`);
  $('#baixarprog').onclick = async ev => { const bt = ev.currentTarget; bt.disabled = true; try { await baixarPrograma(x.id); toast('Programa baixado. Extraia e execute INSTALAR.'); } catch (e) { toast(e.message); } bt.disabled = false; };
  if ($('#certanon')) $('#certanon').onclick = () => extDf('dfConfig').catch(e => toast(e.message));
  if ($('#certesc')) $('#certesc').onchange = async ev => { if (!ev.target.value) return; try { await extDf('dfCertEscritorio', ev.target.value); toast('Certificado do escritório salvo.'); } catch (e) { toast(e.message); } telaCertificados(); };
}

// ---------- atualizações da extensão ----------
const REPO = 'kaiosoftnews-007/automacao-de-notas';
const JSZIP = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm';
// Os arquivos vêm primeiro do próprio site (web/data, gerado por scripts/gerar_zips_extensoes.mjs), que continua
// funcionando com o repositório privado. O GitHub fica só como reserva para versões publicadas antes disso.
async function copiarDoSite(JSZip, destino, url, prefixoOrigem, prefixoDestino) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) return false;
  const origem = await JSZip.loadAsync(await r.arrayBuffer());
  const itens = Object.values(origem.files).filter(f => !f.dir && f.name.startsWith(prefixoOrigem) && !/credenciais\.json$/.test(f.name));
  if (!itens.length) return false;
  await Promise.all(itens.map(async f => destino.file(prefixoDestino + f.name.slice(prefixoOrigem.length), await f.async('arraybuffer'))));
  return true;
}
async function copiarDoGitHub(destino, ref, filtro, renomear) {
  const arv = await fetch(`https://api.github.com/repos/${REPO}/git/trees/${encodeURIComponent(ref)}?recursive=1`)
    .then(r => r.ok ? r.json() : Promise.reject(new Error('arquivos não encontrados no site nem no GitHub (' + r.status + ')')));
  const arquivos = (arv.tree || []).filter(t => t.type === 'blob' && filtro(t.path));
  if (!arquivos.length) return false;
  await Promise.all(arquivos.map(async a => {
    const r = await fetch(`https://raw.githubusercontent.com/${REPO}/${encodeURIComponent(ref)}/${a.path}`);
    if (!r.ok) throw new Error('falhou ao baixar ' + a.path);
    destino.file(renomear(a.path), await r.arrayBuffer());
  }));
  return true;
}
async function montarZip(v) {
  const [login] = await q(sb.rpc('extensao_login_ler')) || [];
  if (!login?.senha) throw new Error('configure primeiro o login que vai dentro da extensão');
  const { default: JSZip } = await import(JSZIP);
  const zip = new JSZip(), pasta = `extensao-automacao-notas-v${v.versao}/`;
  let ok = await copiarDoSite(JSZip, zip, `/data/versoes/automacao-notas-${encodeURIComponent(v.versao)}.zip`, 'extensao/', pasta);
  if (!ok) {
    const pub = await fetch('/data/automacao-notas.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
    if (pub?.versao === v.versao) ok = await copiarDoSite(JSZip, zip, '/data/automacao-notas.zip', 'extensao/', pasta);
  }
  // Só a extensão do Chrome: o organizador (scripts do Windows) é baixado à parte, senão o Windows Defender estranha o zip.
  if (!ok && v.ref) ok = await copiarDoGitHub(zip, v.ref,
    p => p.startsWith('extensao/') && !p.startsWith('extensao/organizador/') && !/credenciais\.json$/.test(p),
    p => pasta + p.slice('extensao/'.length));
  if (!ok) throw new Error(`versão ${v.versao} não encontrada`);
  zip.file(pasta + 'credenciais.json', JSON.stringify({ email: login.email, senha: login.senha }, null, 2));
  const blob = await zip.generateAsync({ type: 'blob' });
  const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `extensao-automacao-notas-v${v.versao}.zip`;
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
// Organizador de pastas (Windows), na versão mais nova.
async function baixarOrganizador() {
  const { default: JSZip } = await import(JSZIP);
  const zip = new JSZip(), pasta = 'organizador-automacao-notas/';
  let ok = await copiarDoSite(JSZip, zip, '/data/organizador-automacao-notas.zip', pasta, pasta);
  if (!ok) ok = await copiarDoGitHub(zip, 'main', p => p.startsWith('organizador/'), p => pasta + p.slice('organizador/'.length));
  if (!ok) throw new Error('organizador não encontrado');
  const blob = await zip.generateAsync({ type: 'blob' });
  const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'organizador-automacao-notas.zip';
  document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
function pedirLoginExtensao(atual) {
  return new Promise(resolve => {
    const fundo = document.createElement('div'); fundo.className = 'modal-fundo';
    fundo.innerHTML = `<form class="card modal"><h2>Login que vai dentro da extensão</h2>
      <div class="sub">Login de administrador do painel. A extensão entra sozinha com ele. A senha fica guardada criptografada.</div>
      <label class="f">E-mail<input name="email" type="email" required value="${h(atual || st.session.user.email)}"></label>
      <label class="f">Senha<input name="senha" type="password" required autocomplete="current-password"></label>
      <div id="merr" style="color:var(--err);font-size:13px;min-height:16px"></div>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="mcanc">Cancelar</button><button class="btn p">Salvar</button></div></form>`;
    document.body.appendChild(fundo);
    const form = fundo.querySelector('form'); form.senha.focus();
    const fechar = ok => { fundo.remove(); resolve(ok); };
    fundo.querySelector('#mcanc').onclick = () => fechar(false);
    form.onsubmit = async e => {
      e.preventDefault();
      const bt = form.querySelector('.p'); bt.disabled = true; bt.textContent = 'Conferindo…';
      const email = form.email.value.trim(), senha = form.senha.value;
      // Confere o login sem mexer na sessão aberta do painel.
      const teste = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false, storageKey: 'teste-login-extensao' } });
      const { data, error } = await teste.auth.signInWithPassword({ email, password: senha });
      const papel = data?.user ? (await teste.from('perfis').select('papel').eq('user_id', data.user.id).maybeSingle()).data?.papel : null;
      const erro = error ? 'E-mail ou senha incorretos.' : papel !== 'admin' ? 'Esse login não é administrador do painel.' : '';
      if (erro) { bt.disabled = false; bt.textContent = 'Salvar'; fundo.querySelector('#merr').textContent = erro; return; }
      try { await q(sb.rpc('extensao_login_salvar', { p_email: email, p_senha: senha })); }
      catch (_) { bt.disabled = false; bt.textContent = 'Salvar'; return; }
      fechar(true);
    };
  });
}
const dataBr = d => new Date(d + 'T12:00').toLocaleDateString('pt-BR');
// A versão que os computadores recebem ao clicar em Atualizar é a de /data (gerada a cada push), não a da tabela.
// Se ela for mais nova que a "principal" do banco, é ela que vale como versão para instalar.
async function versaoPublicada() {
  try { const r = await fetch('data/automacao-notas.json?t=' + Date.now(), { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch (_) { return null; }
}
async function telaAtualizacoes() {
  const vez = ++st.vez;
  if (!eAdmin()) return go('#/');
  const [vers, pcs, logins] = await Promise.all([
    q(sb.from('extensao_versoes').select('*')),
    carregarPcs(),
    q(sb.from('extensao_login').select('email,alterado_em')),
  ]);
  vers.sort((a, b) => cmpVer(b.versao, a.versao));
  let princ = vers.find(v => v.principal) || vers[0]; const login = logins[0];
  const pub = await versaoPublicada();
  if (pub?.versao && (!princ || cmpVer(pub.versao, princ.versao) > 0))
    princ = { versao: pub.versao, descricao: (pub.mudancas || []).join(' '), publicada_em: null, ref: 'main', principal: true };
  const atras = pcs.filter(p => desatualizado(p, princ?.versao));
  const minhaExt = document.documentElement.dataset.automacaoNotas;   // versão da extensão neste Chrome (painel.js)
  const esteAtras = !!(princ && minhaExt && cmpVer(minhaExt, princ.versao) < 0);
  const outrosAtras = atras.filter(p => p.id !== meuPc());   // este computador já aparece na frase de cima
  await layout(vez, 'atualizacoes', `
    <div class="top"><div><div class="sub">Baixe a extensão do Chrome em qualquer computador</div><h1>Atualizações</h1></div></div>
    ${princ ? `<section class="card pad" style="display:flex;align-items:center;gap:20px;flex-wrap:wrap">
      <div style="width:52px;height:52px;border-radius:10px;background:var(--navy);display:flex;align-items:center;justify-content:center"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></svg></div>
      <div style="flex:1;min-width:260px"><div class="sub">Versão para instalar</div>
        <div style="font-size:28px;font-weight:700;margin-top:2px">${h(princ.versao)} <span class="pill ok" style="vertical-align:middle;margin-left:6px">Principal</span></div>
        <div class="sub" style="margin-top:4px">${princ.publicada_em ? `Publicada em ${dataBr(princ.publicada_em)}` : 'Última publicada'} · ${h(princ.descricao || '')} Só os arquivos da extensão do Chrome, já com o login do painel.</div></div>
      <button type="button" class="btn p" style="padding:0 22px" data-baixar="${h(princ.versao)}">Baixar extensão (.zip)</button>
    </section>` : '<div class="card empty">Nenhuma versão cadastrada.</div>'}
    <div class="sub" style="margin-top:-8px">Login dentro da extensão: ${login ? `<b>${h(login.email)}</b>` : '<b style="color:var(--err)">não configurado</b>'} · <a href="#" id="trocar-login">${login ? 'Alterar' : 'Configurar'}</a></div>
    ${(outrosAtras.length || esteAtras) ? `<div class="card" style="background:var(--warn-bg);border-color:#E9C46A;padding:14px 18px;color:var(--warn);font-size:14px;display:flex;gap:16px;align-items:center;flex-wrap:wrap">
      <div style="flex:1;min-width:260px">
        ${esteAtras ? (cmpVer(minhaExt, '3.11.3') >= 0
          ? `<b>Este computador está na ${h(minhaExt)}; há a ${h(princ.versao)}.</b> Clique em Atualizar: abre a página da extensão; na primeira vez escolha a pasta da extensão, nas próximas é só clicar em <b>Atualizar agora</b>.`
          : `<b>Este computador está na ${h(minhaExt)}, que não tem o botão de atualizar.</b> Baixe a ${h(princ.versao)} aqui e substitua os arquivos uma última vez.`) : ''}
        ${outrosAtras.length ? `${esteAtras ? '<br>' : ''}<b>${outrosAtras.map(p => `${h(p.nome)} (${h(p.versao || 'sem versão')})`).join(', ')} ${outrosAtras.length > 1 ? 'ainda não atualizaram' : 'ainda não atualizou'}.</b> Atualize por esta tela (ou pelo ícone da extensão) em cada um deles.` : ''}
      </div>
      ${esteAtras && cmpVer(minhaExt, '3.11.3') >= 0 ? '<button type="button" class="btn p" style="padding:0 18px" id="atualizar-este">Atualizar este computador</button>' : ''}
    </div>` : ''}
    <section class="card pad" style="display:flex;align-items:center;gap:20px;flex-wrap:wrap">
      <div style="width:52px;height:52px;border-radius:10px;background:#E8EDF4;display:flex;align-items:center;justify-content:center"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#1F3864" stroke-width="2" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></div>
      <div style="flex:1;min-width:260px"><h2>Organizador de pastas</h2><div class="sub" style="margin-top:4px">Desde a extensão 3.16.0 não é mais necessário: as notas vão direto para o site ou para o Google Drive. Só serve para terminar de mover ZIPs baixados antes disso.</div></div>
      <button type="button" class="btn o" style="padding:0 18px" id="baixar-org">Baixar organizador (.zip)</button>
    </section>
    <div class="cols">
      <section class="card tbl-wrap"><div class="pad" style="padding-bottom:8px"><h2>Computadores com a extensão</h2><div class="sub" style="margin-top:4px">Versão que cada computador informou no último sinal. Ao remover a extensão do Chrome (3.8.1 ou mais nova), ele sai daqui sozinho.</div></div>
        ${pcs.length ? `<table class="tbl"><thead><tr><th>Computador</th><th>Situação</th><th>Último sinal</th><th>Versão</th><th class="c">Atualizada?</th><th></th></tr></thead><tbody>
        ${pcs.map(p => `<tr><td style="font-weight:600">${h(p.nome)}${p.id === meuPc() ? ' <span class="sub">(este)</span>' : ''}</td>
          <td>${p.verificacao_desde && pcOnline(p) ? '<span class="pill er">Parado na verificação</span>' : pcOnline(p) ? '<span class="pill ok">Online</span>' : '<span class="pill na">Offline</span>'}</td>
          <td>${quando(p.ultimo_sinal)}</td><td>${h(p.versao || '—')}</td>
          <td class="c">${desatualizado(p, princ?.versao) ? '<span class="pill warn">Desatualizado</span>' : '<span class="pill ok">Em dia</span>'}${p.atualizacao ? `<div class="sub" style="margin-top:4px;max-width:260px;white-space:normal;${/^Erro/.test(p.atualizacao) ? 'color:var(--err)' : ''}">${h(p.atualizacao)}</div>` : ''}</td>
          <td style="text-align:right"><button type="button" class="btn s del-o" data-tirar-pc="${p.id}">Excluir</button></td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">Nenhum computador com nome ainda. Dê um nome no ícone da extensão.</div>'}</section>
      <section class="card pad"><h2>Como instalar ou atualizar</h2>
        <ol style="font-size:14px;color:var(--ink2);padding-left:20px;margin:12px 0 0;line-height:1.7">
          <li>Baixe o zip e extraia numa pasta fixa.<div class="mono" style="margin:6px 0">Documentos\\extensao-sefaz</div></li>
          <li>Abra <b>chrome://extensions</b> e ligue o <b>Modo do desenvolvedor</b>.</li>
          <li><b>Primeira vez:</b> Carregar sem compactação → escolha a pasta.</li>
          <li><b>Atualizar (3.11.3 ou mais nova):</b> botão <b>Atualizar este computador</b> nesta tela (ou <b>Atualizar a extensão</b> no ícone dela). Na primeira vez, escolha a pasta da extensão; nas próximas é só clicar em <b>Atualizar agora</b>. Versões antigas: substitua os arquivos da pasta e clique em <b>recarregar</b> (↻).</li>
          <li>No ícone da extensão, dê um nome ao computador (ex.: PC-CASA).</li></ol></section>
    </div>
    <section class="card tbl-wrap"><div class="pad" style="padding-bottom:8px"><h2>Histórico de versões</h2><div class="sub" style="margin-top:4px">A versão principal não pode ser excluída; torne outra principal antes.</div></div>
      <table class="tbl"><thead><tr><th>Versão</th><th>Data</th><th>O que mudou</th><th></th></tr></thead><tbody>
      ${vers.map(v => `<tr><td style="font-weight:600">${h(v.versao)}${v.principal ? ' <span class="pill ok">Principal</span>' : ''}</td><td>${dataBr(v.publicada_em)}</td><td>${h(v.descricao || '')}</td>
        <td style="text-align:right;white-space:nowrap"><button type="button" class="btn s o" data-baixar="${h(v.versao)}">Baixar</button>
        ${v.principal ? '' : ` <button type="button" class="btn s" data-principal="${h(v.versao)}">Tornar principal</button> <button type="button" class="btn s del-o" data-excluir-ver="${h(v.versao)}">Excluir</button>`}</td></tr>`).join('')}
      </tbody></table></section>`);
  $('#trocar-login').onclick = async e => { e.preventDefault(); if (await pedirLoginExtensao(login?.email)) { toast('Login da extensão salvo.'); telaAtualizacoes(); } };
  const btAtu = $('#atualizar-este');
  if (btAtu) btAtu.onclick = () => {
    btAtu.disabled = true; btAtu.textContent = 'Abrindo…';
    const ouvir = e => {
      if (e.source !== window || e.data?.tipo !== 'automacao-notas:atualizar-resposta') return;
      window.removeEventListener('message', ouvir);
      toast(e.data.erro ? 'Não foi possível atualizar: ' + e.data.erro : e.data.msg);
      if (e.data.erro) { btAtu.disabled = false; btAtu.textContent = 'Atualizar este computador'; }
      else { btAtu.disabled = false; btAtu.textContent = 'Atualizar este computador'; }
    };
    window.addEventListener('message', ouvir);
    window.postMessage({ tipo: 'automacao-notas:atualizar' }, location.origin);
  };
  $$('[data-baixar]').forEach(bt => bt.onclick = async () => {
    const v = vers.find(x => x.versao === bt.dataset.baixar) || (princ.versao === bt.dataset.baixar ? princ : null);
    if (!login && !await pedirLoginExtensao()) return;
    const txt = bt.textContent; bt.disabled = true; bt.textContent = 'Montando…';
    try { await montarZip(v); toast(`Extensão ${v.versao} baixada.`); if (!login) telaAtualizacoes(); }
    catch (er) { toast('Não foi possível baixar: ' + er.message); }
    finally { bt.disabled = false; bt.textContent = txt; }
  });
  $('#baixar-org').onclick = async e => {
    const bt = e.currentTarget, txt = bt.textContent; bt.disabled = true; bt.textContent = 'Montando…';
    try { await baixarOrganizador(); toast('Organizador baixado. Extraia e rode INSTALAR-ORGANIZADOR.bat.'); }
    catch (er) { toast('Não foi possível baixar: ' + er.message); }
    finally { bt.disabled = false; bt.textContent = txt; }
  };
  $$('[data-principal]').forEach(bt => bt.onclick = async () => {
    await q(sb.rpc('extensao_tornar_principal', { p_versao: bt.dataset.principal }));
    toast(`${bt.dataset.principal} agora é a versão principal.`); carregarMenu(true); telaAtualizacoes();
  });
  $$('[data-excluir-ver]').forEach(bt => bt.onclick = async () => {
    const ver = bt.dataset.excluirVer;
    if (!await confirmar(`Excluir a versão ${ver}?`, 'Ela sai do histórico e não aparece mais para baixar. Os computadores que já têm ela instalada continuam funcionando.', 'Excluir versão')) return;
    await q(sb.from('extensao_versoes').delete().eq('versao', ver));
    toast(`Versão ${ver} excluída.`); telaAtualizacoes();
  });
  $$('[data-tirar-pc]').forEach(bt => bt.onclick = async () => {
    if (await excluirPc(pcs.find(p => p.id === bt.dataset.tirarPc))) telaAtualizacoes();
  });
}

// Página que o Chrome abre quando a extensão é removida: tira o computador da lista (não precisa de login).
async function telaRemovida(params) {
  root.innerHTML = '<div class="login"><div class="card"><div class="sub">Tirando este computador da lista…</div></div></div>';
  const { data: nome, error } = await sb.rpc('extensao_removida', { p_pc: params.get('pc'), p_chave: params.get('k') });
  const card = root.querySelector('.login .card');
  card.innerHTML = error
    ? `<h1 style="font-size:20px">Não foi possível tirar este computador da lista</h1><p class="sub">Exclua pelo painel, em Atualizações.</p>`
    : `<h1 style="font-size:20px">Extensão removida</h1><p class="sub">${nome ? `<b>${h(nome)}</b> saiu da lista de computadores do painel.` : 'Este computador já não estava na lista do painel.'} Pode fechar esta aba.</p>`;
}

// ---------- rotina ----------
// naImportacao: a mesma tela como aba "Acesso e rotina" da Importação da Sefaz, com o login do contador junto.
async function telaRotina(id, execucaoId = null, naImportacao = false) {
  const vez = ++st.vez;
  const execucoes = sb.from('execucoes').select('*').eq('escritorio_id', id);
  const [es, rot, exes, pcs] = await Promise.all([
    q(sb.from('escritorios').select('id,nome,pc_padrao').eq('id', id).maybeSingle()),
    q(sb.from('rotinas').select('*').eq('escritorio_id', id).maybeSingle()),
    q(execucaoId ? execucoes.eq('id', execucaoId) : execucoes.order('solicitada_em', { ascending: false }).limit(1)),
    carregarPcs(),
  ]);
  if (!es) return naoEncontrado('Escritório não encontrado', 'Abra a rotina pela página do escritório.');
  const r = rot || { frequencia: 'semanal', dia_mes: 1, dias_semana: [1, 2, 3, 4, 5], horario: '06:00', periodo: 'mes_anterior', pasta_destino: 'C:\\Notas', tentativas: 3, avisar_email: true, resumo_diario: true, avisar_whatsapp: false, ativa: true };
  const [escs, cred, conts, emps] = naImportacao ? await Promise.all([q(sb.from('escritorios').select('id,nome').order('nome')), q(sb.from('credenciais_sefaz').select('*').eq('escritorio_id', id).maybeSingle()),
    carregarContadores(id), q(sb.from('empresas').select('codigo,razao_social,ie,uf,pasta,contador_id,acesso_df').eq('escritorio_id', id).eq('ativa', true).order('codigo'))]) : [];
  if (vez !== st.vez) return;
  if (naImportacao) { st.sefaz = () => telaRotina(id, execucaoId, true); st.reexibir = null; }   // formulário não se redesenha sozinho
  const nProp = emps?.filter(e => eDF(e) && e.acesso_df === 'proprio').length, nDF = emps?.filter(eDF).length, deGO = emps?.filter(e => e.ie && !eDF(e)) || [], contaCont = k => deGO.filter(e => (e.contador_id || null) === k).length;
  const linhaCont = (nome, c, k, qtde) => `<div class="cont-lin"><div><b>${h(nome)}</b><div class="sub">${c?.cpf ? 'CPF ' + mascCpf(c.cpf) + ' · ' : ''}${n(qtde)} ${qtde === 1 ? 'empresa' : 'empresas'}</div></div>${c ? pillContador(c) : '<span class="pill pe">Não cadastrado</span>'}<button type="button" class="btn s ${c ? '' : 'p'}" data-cont="${k}">${c ? 'Editar' : 'Cadastrar'}</button></div>`;
  const acesso = !naImportacao ? '' : `<section class="card pad" style="display:flex;flex-direction:column;gap:14px"><h2>Acesso à Sefaz</h2>
      <div class="sub">Goiás entra com o CPF e a senha do contador. Para mudar o contador de uma empresa, clique no acesso dela na aba Notas.</div>
      <div>${linhaCont(cred?.nome_contador || 'Login padrão do escritório', cred, 'padrao', contaCont(null))}${(conts || []).map(c => linhaCont(c.nome, c, c.id, contaCont(c.id))).join('')}</div>
      ${conts ? '<div><button type="button" class="btn s" data-cont="novo">+ Novo contador</button></div>' : ''}
      ${nDF ? `<div class="proxima"><b>Distrito Federal: ${nDF} ${nDF === 1 ? 'empresa' : 'empresas'}.</b> ${nProp ? `${nProp} com certificado próprio, escolhido na hora de baixar; as outras com` : 'Entram com'} o certificado do escritório, aberto no Chrome do computador que baixa.</div>` : ''}</section>`;
  const ult = exes[0];
  const dls = ult ? await todos(() => sb.from('downloads').select('*, empresas(razao_social,ie)').eq('execucao_id', ult.id).order('empresa_id').order('id')) : [];
  const pc = pcs.find(p => p.id === ult?.pc_id);
  const nomePc = pc?.nome;
  const offline = !!pc && !pcOnline(pc);
  const EXE = { pendente: ['pe', 'Aguardando início'], aguardando_pc: ['pe', 'Aguardando o ' + (nomePc || 'computador escolhido')], rodando: ['pe', offline ? nomePc + ' offline' : nomePc ? 'Em andamento no ' + nomePc : 'Em andamento'], concluida: ['ok', 'Concluída'], com_erros: ['pe', 'Concluída com erros'], falhou: ['er', 'Falhou'] };
  await layout(vez, naImportacao ? 'importacao' : 'rotina', `
    ${naImportacao ? topoImportacao(escs, id, 'sefaz', seletorPc(es, pcs)) + abasSefaz('config') : `<div class="top"><div><div class="sub"><a href="#/importacao?esc=${id}">Importação</a> / ${h(es.nome)}</div><h1>Rotina automática</h1></div><div class="filters">${seletorPc(es, pcs)}</div></div>`}
    <form id="f" class="cols" style="grid-template-columns:1fr 1fr">
      <div style="display:flex;flex-direction:column;gap:24px">${acesso}
      <section class="card pad" style="display:flex;flex-direction:column;gap:16px">
        <h2>Quando rodar</h2>
        <label class="chk"><input type="checkbox" name="ativa" ${r.ativa ? 'checked' : ''}>Rotina ligada</label>
        <div class="f">Frequência<div class="seg" role="group" aria-label="Frequência"><button type="button" data-freq="semanal" class="${(r.frequencia || 'semanal') === 'semanal' ? 'on' : ''}">Toda semana</button><button type="button" data-freq="mensal" class="${r.frequencia === 'mensal' ? 'on' : ''}">Uma vez por mês</button></div></div>
        <div class="f" id="blocoSemana">Dias da semana<div style="display:flex;gap:6px;flex-wrap:wrap">${DIAS.map((d, i) => `<button type="button" class="day ${r.dias_semana.includes(i) ? 'on' : ''}" data-dia="${i}" aria-pressed="${r.dias_semana.includes(i)}">${d}</button>`).join('')}</div></div>
        <div class="g2"><label class="f" id="blocoMes">Dia do mês<select name="dia_mes">${[...Array(28)].map((_, k) => `<option value="${k + 1}" ${r.dia_mes === k + 1 ? 'selected' : ''}>Dia ${k + 1}</option>`).join('')}<option value="31" ${r.dia_mes >= 29 ? 'selected' : ''}>Último dia do mês</option></select></label>
          <label class="f">Horário<input type="time" name="horario" value="${h(String(r.horario).slice(0, 5))}"></label></div>
        <label class="f">A partir de<input type="date" name="inicia_em" value="${h(r.inicia_em || '')}"><span class="sub">A rotina só começa a rodar nesta data. Em branco: começa já no próximo horário.</span></label>
        <div class="g2"><label class="f">Período das notas<select name="periodo"><option value="mes_anterior">Mês anterior</option><option value="mes_atual" ${r.periodo === 'mes_atual' ? 'selected' : ''}>Mês atual</option></select></label>
          <label class="f">Tentativas quando der erro<select name="tentativas">${[1, 2, 3, 5].map(x => `<option ${x === r.tentativas ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div>
        <div class="proxima" id="proxima"></div>
      </section></div>
      <div style="display:flex;flex-direction:column;gap:24px"><div id="cdest" style="display:flex;flex-direction:column;gap:10px"></div>
      <section class="card pad" style="display:flex;flex-direction:column;gap:14px">
        <div style="display:flex;align-items:center;gap:10px"><h2 style="margin-right:auto">Onde salvar e quem avisar</h2><span id="pdrive"></span></div>
        <label class="f">Pasta mãe (onde ficam as pastas das empresas)<input name="pasta_destino" value="${h(r.pasta_destino)}" placeholder="C:\\Clientes"></label>
        <div class="proxima" id="pex"></div>
        <div class="sub">Vale para o Google Drive. Sem Drive, as notas ficam no site por 30 dias e vão para a pasta escolhida em "Salvar neste computador". Empresa com pasta no cadastro usa a do cadastro. As pastas que já existem são usadas; só o que faltar é criado.</div>
        <label class="chk"><input type="checkbox" name="avisar_email" ${r.avisar_email ? 'checked' : ''}>Avisar por e-mail quando der erro</label>
        <label class="chk"><input type="checkbox" name="resumo_diario" ${r.resumo_diario ? 'checked' : ''}>Resumo diário: empresa, notas de entrada e de saída</label>
        <label class="chk"><input type="checkbox" name="avisar_whatsapp" ${r.avisar_whatsapp ? 'checked' : ''}>Avisar por WhatsApp</label>
        <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn" id="agora">Rodar agora</button><button class="btn p" type="submit">Salvar rotina</button></div>
      </section></div>
    </form>
    <section class="card tbl-wrap">
      <div class="pad" style="padding-bottom:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h2>${execucaoId ? 'Detalhes da execução' : 'Última execução'}</h2>${ult ? `<span class="pill ${EXE[ult.status][0]}">${h(EXE[ult.status][1])}</span><span class="sub">${ult.origem === 'manual' ? 'Pedida manualmente' : 'Agendada'} · ${quando(ult.solicitada_em)}${ult.competencia ? ' · ' + compNome(ult.competencia) : ''}</span>${['pendente', 'aguardando_pc', 'rodando'].includes(ult.status) ? '<button type="button" class="btn del" id="parar" style="margin-left:auto" title="Para a que está rodando e as que estão na fila deste escritório (Goiás e DF)">Parar tudo deste escritório</button>' : ''}` : ''}</div>
      ${dls.length ? `<table class="tbl"><thead><tr><th>Empresa</th><th>IE</th><th>Tipo</th><th class="c">Notas</th><th>Situação</th><th>Detalhe</th></tr></thead><tbody>
        ${dls.map(d => `<tr><td style="font-weight:600">${h(d.empresas?.razao_social)}</td><td>${h(d.empresas?.ie)}</td><td>${d.tipo === 'entrada' ? 'Entrada' : 'Saída'}</td><td class="c">${d.qtd_notas ?? '—'}</td><td><span class="pill ${ST_DL[d.status][0]}">${ST_DL[d.status][1]}</span></td><td class="sub">${h(d.mensagem || d.arquivo || '')}</td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">${!ult ? (execucaoId ? 'Execução não encontrada neste escritório.' : 'Nenhuma execução ainda.') : offline && ['aguardando_pc', 'rodando'].includes(ult.status) ? `Abra o Chrome em ${h(nomePc)} e confirme que a extensão está ativa.` : ult.status === 'aguardando_pc' ? `O ${h(nomePc || 'computador escolhido')} pega o pedido em até 1 minuto e baixa em segundo plano. As notas ficam salvas nele.` : 'Aguardando o robô começar.'}</div>`}
    </section>`);
  // Frequência (toda semana / uma vez por mês) e o quadro "Próxima execução"
  let freq = r.frequencia || 'semanal';
  const pcRotina = () => { const v = $('#pc')?.value; return v || meuPc() || es.pc_padrao || null; };
  const nomeDoPc = pid => pcs.find(p => p.id === pid)?.nome;
  const proxima = () => {
    const f = $('#f'); const [hh, mm] = (f.horario.value || '06:00').split(':').map(Number);
    const dias = $$('[data-dia].on').map(b => +b.dataset.dia), dm = +f.dia_mes.value;
    // "A partir de": conta a partir dessa data (meia-noite), ou de agora se for antes/vazio.
    const ini = f.inicia_em.value ? new Date(f.inicia_em.value + 'T00:00') : null;
    const agora = ini && ini > new Date() ? new Date(ini.getTime() - 1) : new Date();
    let d = null;
    if (freq === 'mensal') {
      for (let k = 0; k < 24 && !d; k++) {
        const base = new Date(agora.getFullYear(), agora.getMonth() + k, 1);
        const ult = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
        const c = new Date(base.getFullYear(), base.getMonth(), Math.min(dm, ult), hh, mm);
        if (c > agora) d = c;
      }
    } else if (dias.length) {
      for (let k = 0; k < 8 && !d; k++) { const c = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + k, hh, mm); if (dias.includes(c.getDay()) && c > agora) d = c; }
    }
    const box = $('#proxima');
    if (!f.ativa.checked) { box.innerHTML = 'Rotina desligada: não roda sozinha.'; return; }
    if (!d) { box.innerHTML = 'Escolha pelo menos um dia da semana.'; return; }
    const comp = new Date(d.getFullYear(), d.getMonth() - (f.periodo.value === 'mes_atual' ? 0 : 1), 1);
    const pid = pcRotina(), nome = nomeDoPc(pid);
    box.innerHTML = `Próxima execução: <b>${DIAS[d.getDay()].toLowerCase()}, ${d.toLocaleDateString('pt-BR')} às ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}</b>${nome ? ` no computador <b>${h(nome)}</b>` : ''} — baixa as notas de <b>${compNome(iso(comp))}</b> de todas as empresas.<br>`
      + (nome ? 'O computador precisa estar ligado e com o Chrome aberto nesse horário; se estiver desligado, roda assim que ligar.'
              : '<b>Nenhum computador com nome:</b> dê um nome no ícone da extensão do computador que vai baixar e escolha ele em "Baixar em".');
  };
  if (naImportacao) { const ex = emps?.find(e => e.ie && !eDF(e)) || emps?.find(eDF); telaNacional.destinoSefaz(id, ex && { codigo: ex.codigo, nome: ex.razao_social, df: emps.some(eDF) }); }
  const mostrarFreq = () => {
    $$('[data-freq]').forEach(b => { b.classList.toggle('on', b.dataset.freq === freq); b.setAttribute('aria-pressed', b.dataset.freq === freq); });
    $('#blocoSemana').hidden = freq !== 'semanal'; $('#blocoMes').hidden = freq !== 'mensal'; proxima();
  };
  $$('[data-freq]').forEach(b => b.onclick = () => { freq = b.dataset.freq; mostrarFreq(); });
  $$('[data-dia]').forEach(bt => bt.onclick = () => { bt.classList.toggle('on'); bt.setAttribute('aria-pressed', bt.classList.contains('on')); proxima(); });
  $('#f').addEventListener('change', proxima);
  // Mostra o caminho final e se ele cai no Google Drive (a pasta do Drive no computador, ex.: G:\\Meu Drive).
  const limpa = t => String(t || '').trim().replace(/[\\/]+$/, '');
  const pintarPasta = () => {
    const ex = emps?.[0], mae = limpa(ex?.pasta) || limpa($('#f').pasta_destino.value) || '(pasta mãe)', c = compPadrao(), m = c.slice(5, 7) + c.slice(0, 4);
    const drive = /^[A-Za-z]:[\\/]+(Meu Drive|My Drive)([\\/]|$)/i.test(mae);
    $('#pex').innerHTML = `<b>Vai ficar assim:</b><br>${h([mae, ex ? `${ex.codigo ? ex.codigo + ' - ' : ''}${ex.razao_social}` : '(empresa)', 'NOTAS', m].join('\\'))}<br><b>Entrada_${m}.zip · Saida_${m}.zip</b>${drive ? '' : '<br>Para ir para o Google Drive, use a pasta dele neste computador, por exemplo G:\\Meu Drive\\CLIENTES.'}`;
    $('#pdrive').innerHTML = drive ? '<span class="pill ok">Google Drive</span>' : '<span class="pill na">Só no computador</span>';
  };
  $('#f').pasta_destino.oninput = pintarPasta; pintarPasta();
  if (naImportacao) {
    ligarImportacao(id);
    $('#comp').onchange = e => { st.comp = e.target.value; };
    $$('[data-aba]').forEach(x => x.onclick = () => { if (x.dataset.aba !== 'config') go(`#/importacao?esc=${id}${x.dataset.aba === 'downloads' ? '&aba=downloads' : ''}`); });
    $$('[data-cont]').forEach(x => x.onclick = () => { const k = x.dataset.cont; editarContador(id, k === 'padrao' ? { ...cred, padrao: true } : conts.find(c => c.id === k) || {}); });
  }
  ligarSeletorPc(id);
  if ($('#pc')) $('#pc').addEventListener('change', proxima);
  mostrarFreq();
  $('#agora').onclick = async () => { if (await baixarTodas(id)) telaRotina(id, null, naImportacao); };
  // 3.13.16: parar a execução. A extensão confere a cada 20 s e para sozinha; o que já baixou fica.
  if ($('#parar')) $('#parar').onclick = async () => {
    if (!(await confirmar('Parar tudo deste escritório?', 'Para a execução que está rodando e as que estão na fila (Goiás e DF). O computador para em até 1 minuto. O que já foi baixado continua na pasta.', 'Parar tudo'))) return;
    try {
      // 1/12/2026: para todas as execuções ativas do escritório, não só a última (a última podia ser um pedido novo na fila).
      const ativas = await q(sb.from('execucoes').update({ status: 'falhou', finalizada_em: new Date().toISOString() }).eq('escritorio_id', id).in('status', ['pendente', 'aguardando_pc', 'rodando']).select('id'));
      const ids = (ativas || []).map(x => x.id);
      if (ids.length) await sb.from('downloads').update({ status: 'erro', mensagem: 'Parada pelo painel' }).in('execucao_id', ids).in('status', ['fila', 'processando']);
    } catch (e) { alert('Não consegui parar: ' + (e.message || e)); return; }
    limparCache(); telaRotina(id, execucaoId, naImportacao);
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await q(sb.from('rotinas').upsert({
      escritorio_id: id, ativa: fd.has('ativa'), frequencia: freq, dia_mes: +fd.get('dia_mes'), dias_semana: $$('[data-dia].on').map(b => +b.dataset.dia),
      horario: fd.get('horario'), periodo: fd.get('periodo'), tentativas: +fd.get('tentativas'), pasta_destino: fd.get('pasta_destino'),
      avisar_email: fd.has('avisar_email'), resumo_diario: fd.has('resumo_diario'), avisar_whatsapp: fd.has('avisar_whatsapp'),
      inicia_em: fd.get('inicia_em') || null,
      atualizada_em: new Date().toISOString(),
    }));
    // A rotina roda no computador escolhido em "Baixar em" (também quando é "Este computador").
    const pid = pcRotina();
    if (pid && eAdmin() && pid !== es.pc_padrao) { await q(sb.from('escritorios').update({ pc_padrao: pid }).eq('id', id)); es.pc_padrao = pid; }
    toast(pid ? `Rotina salva. Vai rodar no ${nomeDoPc(pid) || 'computador escolhido'}.` : 'Rotina salva. Falta um computador com nome para ela rodar sozinha.');
  };
}

function naoEncontrado(titulo, texto) {
  const vez = ++st.vez;
  return layout(vez, '', `<div class="card pad" style="max-width:520px;display:flex;flex-direction:column;gap:12px"><h2>${h(titulo)}</h2><div class="sub">${h(texto)}</div>
    <a class="btn p lk" href="${eAdmin() ? '#/escritorios' : '#/'}" style="display:inline-flex;align-items:center;justify-content:center;text-decoration:none">Voltar</a></div>`);
}

// ---------- Portal Nacional (NFS-e) ----------
const telaNacional = criarTelaNacional({ sb, st, h, $, $$, q, n, quando, toast, layout, kpi, confirmar, compOpcoes, compNome, go, semAcento, topoImportacao, ligarImportacao, limparCache, eAdmin, guardado, ehDF, faltaSefaz, carregarBase: (esc, comp) => { limparCache(); return buscarBase(esc, comp); } });

// ---------- roteador ----------
async function rota() {
  const [rp, rq] = (location.hash.slice(1) || '/').split('?');
  if (rp === '/removida') { if (!st.removidaFeita) { st.removidaFeita = true; await telaRemovida(new URLSearchParams(rq || '')); } return; }
  if (!st.session) return telaLogin();
  if (!st.perfil) {
    st.perfil = await q(sb.from('perfis').select('*').eq('user_id', st.session.user.id).maybeSingle());
    if (!st.perfil) { root.innerHTML = '<div class="login"><div class="card"><h1 style="font-size:20px">Perfil não encontrado</h1><p class="sub">Peça ao administrador para liberar seu acesso.</p></div></div>'; return; }
  }
  if (!eAdmin() && !st.perfil.escritorio_id) {
    root.innerHTML = `<div class="login"><div class="card"><h1 style="font-size:20px">Aguardando liberação</h1><p class="sub">Seu login foi criado. O administrador precisa ligar você ao seu escritório.</p><button class="btn" id="sair">Sair</button></div></div>`;
    $('#sair').onclick = () => sb.auth.signOut(); return;
  }
  carregarMenu();
  st.reexibir = null; st.nacAndando = false;
  mostrarCarregando();
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const params = new URLSearchParams(qs || '');
  const p = path.split('/').filter(Boolean);
  try {
    if (!p.length) return await telaPainel();
    if (p[0] === 'entregas') return await telaEntregas({ esc: params.get('esc') || '', mostrar: params.get('mostrar') || 'todas', busca: params.get('busca') || '' });
    if (p[0] === 'escritorios') return await telaEscritorios();
    if (p[0] === 'importacao') return await telaImportacao(params);
    if (p[0] === 'relatorios') { const esc = await escritorioAtual(params); return esc == null ? undefined : await telaNacional(esc, 'relatorio'); }
    if (p[0] === 'escritorio' && p[1]) return await telaEscritorio(p[1], params.get('aba') || 'empresas');
    if (p[0] === 'empresa' && p[1]) return await telaEmpresa(p[1], params);
    if (p[0] === 'nacional') { params.set('fonte', 'portal'); return go('#/importacao?' + params); }   // endereço antigo
    if (p[0] === 'alertas') return await telaAlertas();
    if (p[0] === 'acesso') return go('#/importacao?' + new URLSearchParams({ ...(params.get('esc') && { esc: params.get('esc') }), aba: 'config' }));   // endereço antigo
    if (p[0] === 'atualizacoes') return await telaAtualizacoes();
    if (p[0] === 'certificados') return await telaCertificados();
    if (p[0] === 'rotina' && p[1]) return await telaRotina(p[1], params.get('execucao'));
    go('#/');
  } catch (e) {
    if (e === CANCELADA) return;
    console.error(e);
    try { await naoEncontrado('Não foi possível abrir esta tela', 'Erro: ' + (e?.message || e) + ' · tela: ' + location.hash); } catch (_) {}
  }
}

window.addEventListener('hashchange', rota);
sb.auth.onAuthStateChange((evento, session) => {
  st.session = session;
  if (!session) { st.perfil = null; st.menuP = null; limparCache(); clearTimeout(st.espera); }   // outro login não vê dados do anterior
  if (evento === 'PASSWORD_RECOVERY') return setTimeout(telaNovaSenha, 0);
  // setTimeout: não chamar o Supabase de dentro do próprio callback (evita travar)
  if (evento === 'SIGNED_IN' && st.perfil && st.perfil.user_id === session?.user?.id && root.querySelector('.app')) return;   // voltar para a aba não recarrega a tela
  if (st.reautenticando && evento === 'SIGNED_IN') return; // conferência de senha na exclusão: não recarrega a tela
  if (['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT'].includes(evento)) setTimeout(rota, 0);
});
