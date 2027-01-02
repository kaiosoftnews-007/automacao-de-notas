// Automação de Notas — roda dentro da tela "Baixar XML NFE" (nfeweb.sefaz.go.gov.br).
// Para cada empresa do painel: preenche, espera a verificação da Sefaz concluir, pesquisa,
// pede o download e depois busca os ZIPs no Histórico. Registra tudo no painel.
// A verificação "Confirme que é humano" NUNCA é clicada nem contornada: se ela pedir um
// clique, a extensão avisa e espera a pessoa.
(() => {
  if (window.__automacaoNotas) return;
  window.__automacaoNotas = true;

  const CONSULTA = 'https://nfeweb.sefaz.go.gov.br/nfeweb/sites/nfe/consulta-notas-recebidas';
  const ESPERA_VERIFICACAO = 10 * 60e3, ESPERA_RESULTADO = 3 * 60e3, ESPERA_LIMPA = 30e3, PAUSA = 1500, MAX_HIST = 30;   // 30 x 20 s = 10 min esperando a Sefaz gerar o arquivo
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const dorme = ms => new Promise(r => setTimeout(r, ms));
  const visivel = e => !!(e && (e.offsetParent || e.getClientRects().length));
  // Texto da tela da Sefaz, sem a caixa da extensão (ela repete as mensagens de erro e confundiria a leitura).
  const texto = () => {
    const c = document.getElementById('an-caixa'); if (c) c.style.visibility = 'hidden';
    const t = document.body?.innerText || ''; if (c) c.style.visibility = '';
    return t;
  };
  const SEM_PERMISSAO = /n[ãa]o (tem|possui) permiss[ãa]o/i;
  const bg = m => new Promise((ok, err) => chrome.runtime.sendMessage(m, r => r?.erro ? err(new Error(r.erro)) : ok(r?.ok)));
  const ler = async () => (await chrome.storage.local.get('exec')).exec || null;
  const gravar = exec => chrome.storage.local.set({ exec: exec && { ...exec, atualizado: Date.now() } });
  const so = t => String(t || '').replace(/\D/g, '');
  let st = null, ocupado = false;

  // ---------------------------------------------------------------- painel do site (best-effort)
  async function banco(item, dados) {
    try {
      if (!item.dl) {
        const r = await bg({ tipo: 'api', metodo: 'POST', caminho: 'downloads', prefer: 'return=representation',
          corpo: { empresa_id: item.empresa_id, escritorio_id: st.escritorio.id, execucao_id: st.execucao_id || null, competencia: st.comp, tipo: item.tipo, status: 'processando', ...dados } });
        item.dl = r[0].id;
      } else {
        await bg({ tipo: 'api', metodo: 'PATCH', caminho: `downloads?id=eq.${item.dl}`, corpo: { ...dados, atualizado_em: new Date().toISOString() } });
      }
      st.avisoBanco = null;
    } catch (e) {
      st.avisoBanco = /42501|row-level|permission/i.test(e.message)
        ? 'O painel recusou o registro: falta rodar o SQL 0003 no Supabase.' : 'Painel não atualizado: ' + e.message;
    }
  }

  // ---------------------------------------------------------------- interface
  const CORES = { pendente: '#5A6678', consultando: '#B8901F', pedindo: '#B8901F', pedido: '#1F3864', baixado: '#17804A', sem_notas: '#17804A', erro: '#B3261E' };
  const NOMES = { pendente: 'aguardando', consultando: 'consultando', pedindo: 'pedindo', pedido: 'na fila da Sefaz', baixado: 'baixado', sem_notas: 'sem notas', erro: 'erro' };
  let caixa;

  function montar() {
    if (caixa) return;
    caixa = document.createElement('div'); caixa.id = 'an-caixa';
    caixa.style.cssText = 'position:fixed;top:8px;right:8px;width:340px;max-height:92vh;overflow:auto;z-index:2147483647;background:#fff;border:2px solid #1F3864;border-radius:8px;font:13px Arial;color:#172033;box-shadow:0 4px 16px #0004;padding:10px';
    caixa.innerHTML = `
      <div style="font-weight:bold;color:#1F3864">Automação de Notas</div>
      <div id="an-topo" style="margin:4px 0"></div>
      <div id="an-msg" style="margin:6px 0;padding:6px;background:#F3F5F8;border-radius:4px"></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button id="an-iniciar" style="flex:1;padding:7px;background:#1F3864;color:#fff;border:0;border-radius:4px;cursor:pointer">Iniciar</button>
        <button id="an-pausar" style="padding:7px">Pausar</button>
        <button id="an-erros" style="padding:7px">Refazer erros</button>
      </div>
      <div style="margin-top:6px"><input id="an-ie" placeholder="Só estas IEs (opcional, separe por vírgula)" style="width:100%;box-sizing:border-box;padding:5px"></div>
      <div id="an-lista" style="margin-top:8px;font-size:12px"></div>
      <button id="an-diag" style="margin-top:6px;font-size:11px">Copiar diagnóstico</button>`;
    document.body.appendChild(caixa);
    $('#an-iniciar', caixa).onclick = iniciar;
    $('#an-pausar', caixa).onclick = async () => { if (!st) return; if (!st.rodando) return retomar(); st.rodando = false; await gravar(st); dizer('Pausado.'); };
    $('#an-erros', caixa).onclick = async () => {
      if (!st) return;
      st.fila.forEach(i => { if (i.etapa === 'erro') { i.etapa = 'pendente'; i.msg = ''; i.clicou = false; i.tent = 0; } });
      retomar();
    };
    $('#an-diag', caixa).onclick = async () => {
      const d = [`URL: ${location.href}`, `Estado: ${JSON.stringify({ ...st, fila: st?.fila?.map(i => `${i.ie}/${i.tipo}/${i.etapa}/${i.msg || ''}`) })}`,
        'Campos: ' + $$('input,select,button,a[href],form').filter(e => e.id || e.name).map(e => `${e.tagName}#${e.id}[${e.name || ''}]`).join(' '),
        'Botões: ' + $$('button,a,input[type=button],input[type=submit]').map(e => (e.innerText || e.value || '').trim()).filter(Boolean).slice(0, 60).join(' | '),
        'Tabela: ' + $$('table tr').slice(0, 8).map(t => t.innerText.replace(/\s+/g, ' ')).join(' || '),
        'Texto: ' + texto().replace(/\s+/g, ' ').slice(0, 1500)].join('\n');
      await navigator.clipboard.writeText(d); dizer('Diagnóstico copiado. Cole na conversa com o Claude.');
    };
  }

  function dizer(msg) { if (st) st.msg = msg; desenhar(msg); }

  function desenhar(msg) {
    if (!caixa) return;
    const f = st?.fila || [], c = e => f.filter(i => i.etapa === e).length;
    $('#an-topo', caixa).innerHTML = st
      ? `${st.escritorio.nome} · competência <b>${st.comp.slice(5, 7)}/${st.comp.slice(0, 4)}</b><br>${c('baixado')} baixados · ${c('sem_notas')} sem notas · ${c('pedido')} na fila · ${c('erro')} erros · ${c('pendente')} a fazer`
      : 'Clique em Iniciar para buscar as empresas do painel.';
    $('#an-msg', caixa).textContent = (msg ?? st?.msg ?? '') + (st?.avisoBanco ? ' ⚠ ' + st.avisoBanco : '');
    $('#an-pausar', caixa).textContent = st?.rodando ? 'Pausar' : 'Continuar';
    $('#an-lista', caixa).innerHTML = f.map(i => `<div style="border-top:1px solid #DDE3EA;padding:2px 0"><span style="color:${CORES[i.etapa]}">●</span> ${i.nome} · ${i.tipo}${i.n != null ? ` · ${i.n}` : ''} — <span style="color:${CORES[i.etapa]}">${NOMES[i.etapa]}</span>${i.msg ? `<br><small>${i.msg}</small>` : ''}</div>`).join('');
  }

  // ---------------------------------------------------------------- início
  async function execucao(dados) {
    if (!st?.execucao_id) return;
    try { await bg({ tipo: 'api', metodo: 'PATCH', caminho: `execucoes?id=eq.${st.execucao_id}`, corpo: dados }); } catch (_) {}
  }

  async function iniciar(execucao_id = null, compPedida = null) {
    if (typeof execucao_id !== 'string') execucao_id = null;
    // 3.15.0: o botão Iniciar desta caixa continua a importação que parou pela metade, em vez de recomeçar do zero.
    if (!execucao_id && st && !st.rodando && !so($('#an-ie', caixa).value) && st.fila.some(i => ['pendente', 'consultando', 'pedindo', 'pedido'].includes(i.etapa))) return retomar();
    try {
      const { sessao, escritorio } = await chrome.storage.local.get(['sessao', 'escritorio']);
      if (!sessao || !escritorio) return dizer('A extensão ainda não tem o login do painel: abra o painel (automacao-de-notas) neste Chrome, aperte F5 lá e depois clique em Iniciar aqui.');
      if (!$('#cmpNumIeDest')) return dizer('Abra a tela "Baixar XML NFE" (com os campos de período e inscrição) e clique em Iniciar de novo.');
      dizer('Buscando as empresas no painel...');
      // Uma IE ou várias separadas por vírgula (empresas selecionadas no painel).
      const ies = String($('#an-ie', caixa).value || '').split(/[,;\s]+/).map(so).filter(Boolean);
      const ie = ies.join(', ');
      const filtroIe = ies.length > 1 ? `&ie=in.(${ies.join(',')})` : ies.length ? `&ie=eq.${ies[0]}` : '';
      // 3.12.0: na ordem do contador (um login na Sefaz por contador); sem a coluna contador_id (banco antigo), como antes.
      const base = `escritorio_id=eq.${escritorio.id}&ativa=eq.true&uf=neq.DF&ie=not.is.null${filtroIe}`;   // 3.13.0: DF vai pelo Agênci@Net
      const emps = await bg({ tipo: 'api', caminho: `empresas?select=*,contadores(nome)&${base}&order=contador_id.asc.nullsfirst,razao_social.asc` })
        .catch(() => bg({ tipo: 'api', caminho: `empresas?select=*&${base}&order=razao_social` }));
      const rot = (await bg({ tipo: 'api', caminho: `rotinas?select=periodo,pasta_destino&escritorio_id=eq.${escritorio.id}` }))[0];
      const h = new Date(), atual = rot?.periodo === 'mes_atual';
      let ini = new Date(h.getFullYear(), h.getMonth() - (atual ? 0 : 1), 1);
      let fim = atual ? h : new Date(h.getFullYear(), h.getMonth(), 0);
      const mc = String(compPedida || '').match(/^(\d{4})-(\d{2})/);   // competência escolhida no painel
      if (mc) {
        ini = new Date(+mc[1], +mc[2] - 1, 1);
        const ultimo = new Date(+mc[1], +mc[2], 0);
        fim = ultimo > h ? h : ultimo;
      }
      const br = d => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      const fila = [];
      for (const e of emps) for (const tipo of ['entrada', 'saida']) {
        if (!e[`baixar_${tipo}`] || !so(e.ie)) continue;
        fila.push({ empresa_id: e.id, ie: so(e.ie), nome: e.razao_social,
          codigo: e.codigo || '', contador_id: e.contador_id || null, contador: e.contadores?.nome || '',
          mae: (e.pasta || rot?.pasta_destino || 'C:\\Notas').replace(/[\\/]+$/, ''),   // pasta mãe: do cadastro da empresa ou da Rotina
          tipo, modelo: e.modelo, canceladas: e.exibir_canceladas, eventos: e.incluir_eventos, etapa: 'pendente' });
      }
      if (!fila.length) return dizer(ie ? `Não achei empresa ativa com a IE ${ie} nesse escritório.` : 'Nenhuma empresa ativa com inscrição estadual nesse escritório.');
      st = { rodando: true, fase: 'consultas', escritorio, ini: br(ini), fim: br(fim),
        comp: `${ini.getFullYear()}-${String(ini.getMonth() + 1).padStart(2, '0')}-01`, urlForm: location.href, fila, tentHist: 0, voltas: 0, execucao_id };
      await gravar(st);
      await execucao({ status: 'rodando', iniciada_em: new Date().toISOString(), competencia: st.comp, mensagem: null });
      await chrome.storage.local.set({ parada: null });
      passo();
    } catch (e) { dizer('Não consegui começar: ' + e.message); }
  }

  // ---------------------------------------------------------------- navegação
  async function irForm(espera = PAUSA) { await gravar(st); desenhar(); await dorme(espera); location.href = st.urlForm; }

  async function esperarVerificacao(seletorForm) {
    // A caixinha pode estar fora do formulário do botão: vale o token de qualquer caixinha já resolvida na tela.
    const campo = () => { const no = $(`${seletorForm} [name="cf-turnstile-response"]`);
      return no?.value ? no : ($$('[name="cf-turnstile-response"]').find(e => e.value) || no); };
    const t0 = Date.now(); let avisou = false;
    while (Date.now() - t0 < ESPERA_VERIFICACAO) {
      if (!(await ler())?.rodando) return false;
      if (campo()?.value) { if (st.verif) { st.verif = false; await gravar(st); } if (avisou) bg({ tipo: 'verificacaoOk' }).catch(() => {}); return true; }
      if (!avisou && Date.now() - t0 > 10e3) {
        avisou = true; st.verif = true; await gravar(st); dizer('A Sefaz pediu a verificação. Clique na caixinha "Confirme que é humano" que eu continuo.');
        bg({ tipo: 'verificacao' }).catch(() => {});   // aviso fixo no canto da tela + "!" no ícone da extensão
      }
      await dorme(1000);
    }
    return false;
  }

  // Tela do Histórico de Downloads (a tela de consulta também cita "Histórico" no texto, por isso olha a tabela).
  const naTelaHistorico = () => !$('#cmpNumIeDest') && /Data de Solicita/i.test(texto());

  function setar(sel, valor) {
    const e = $(sel); if (!e) throw new Error(`campo ${sel} não encontrado na tela`);
    e.value = valor; ['input', 'change', 'blur'].forEach(t => e.dispatchEvent(new Event(t, { bubbles: true })));
  }

  const porTexto = (re, sel = 'button,a,input[type=button],input[type=submit],label,span,li,div') =>
    $$(sel).filter(e => visivel(e) && !caixa.contains(e) && re.test((e.innerText || e.value || '').trim()))
      .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);

  const clicar = async el => { $$('[data-an-clicar]').forEach(x => x.removeAttribute('data-an-clicar'));
    el.setAttribute('data-an-clicar', '1'); await bg({ tipo: 'clicar' }).catch(() => el.click()); };

  // ---------------------------------------------------------------- consultas
  async function falhar(item, msg) { item.etapa = 'erro'; item.msg = msg; await banco(item, { status: 'erro', mensagem: msg.slice(0, 400) }); return irForm(); }

  const radioTipo = item => $(`input[name=cmpTipoNota][value="${item.tipo === 'entrada' ? 0 : 1}"]`);
  function preencher(item) {
    setar('#cmpDataInicial', st.ini); setar('#cmpDataFinal', st.fim); setar('#cmpNumIeDest', item.ie);
    const radio = radioTipo(item);
    if (!radio) throw new Error('opção Entrada/Saída não encontrada na tela');
    radio.click();
    if ($('#cmpModelo')) setar('#cmpModelo', { todos: '-', 55: '55', 65: '65' }[item.modelo] || '-');
    if ($('#cmpExbNotasCanceladas')) setar('#cmpExbNotasCanceladas', item.canceladas ? '2' : '1');
  }
  const preenchido = item => so($('#cmpNumIeDest')?.value) === item.ie && !!radioTipo(item)?.checked
    && $('#cmpDataInicial')?.value === st.ini && $('#cmpDataFinal')?.value === st.fim;

  // 3.15.1 (regra do Kaio): só para tudo se for internet. Qualquer outro problema marca o erro, pula e segue.
  async function semInternet() {
    if (navigator.onLine === false) return true;
    try { await bg({ tipo: 'api', caminho: 'escritorios?select=id&limit=1' }); return false; }
    catch (e) { return /fetch|network|internet|timeout|timed out/i.test(e.message) && !/^\d{3}:/.test(e.message); }
  }
  const pular = async (item, motivo) => await semInternet() ? parar(item, 'Este computador ficou sem internet.') : falhar(item, motivo);

  async function preencherEPesquisar(item) {
    if (!/^\d{9}$/.test(item.ie)) return falhar(item, `Inscrição estadual ${item.ie} inválida: em Goiás ela tem 9 números. Corrija no cadastro da empresa.`);
    preencher(item);
    item.etapa = 'consultando'; item.clicou = false; item.t0 = Date.now();
    await banco(item, { status: 'processando' }); await gravar(st);
    dizer(`${item.nome} · ${item.tipo}: aguardando a verificação da Sefaz...`);
    if (!(await esperarVerificacao('#filtro'))) return dizer((await ler())?.rodando ? 'Ninguém clicou na verificação em 10 min. Clique em Continuar quando puder.' : 'Pausado.');
    const b = $('#btnPesquisar'); if (!b) throw new Error('botão Pesquisar não encontrado');
    // 3.15.1: a tela pode limpar os campos enquanto a verificação roda; confere logo antes de pesquisar.
    for (let i = 0; i < 3 && !preenchido(item); i++) { preencher(item); await dorme(500); }
    if (so($('#cmpNumIeDest').value) !== item.ie) throw new Error('a inscrição estadual não ficou preenchida');
    item.recusaAntes = SEM_PERMISSAO.test(texto());
    item.clicou = true; item.clicouEm = Date.now(); dizer(`${item.nome} · ${item.tipo}: consultando...`); await gravar(st);
    await clicar(b);
    await dorme(4000); lerResultado(item);     // se a tela não recarregar, lê daqui mesmo
  }

  async function lerResultado(item) {
    const t0 = Date.now(); let limpaEm = 0;
    while (Date.now() - t0 < ESPERA_RESULTADO) {
      const t = texto(), m = t.match(/Total de notas:\s*(\d+)/i);
      if (m && +m[1] > 0) { item.n = +m[1]; return pedirDownload(item); }
      // 3.15.2 (como no Orbi): o contador não tem acesso a esta empresa. Marca o erro na hora e segue.
      if ($('#cmpNumIeDest') && !item.recusaAntes && SEM_PERMISSAO.test(t)) return recusada(item, t.split(/\n/).find(l => SEM_PERMISSAO.test(l)));
      // 3.15.1: a Sefaz recebeu a consulta em branco e devolveu a tela vazia. Não é erro da empresa: preenche e pesquisa de novo.
      const limpa = $('#cmpNumIeDest') && so($('#cmpNumIeDest').value) !== item.ie;
      if (!limpa) limpaEm = 0; else limpaEm = limpaEm || Date.now();
      if (limpa && !m && (/inscri[çc][ãa]o estadual [ée] obrigat/i.test(t) || Date.now() - limpaEm > ESPERA_LIMPA)) {
        item.vazio = (item.vazio || 0) + 1; item.etapa = 'pendente'; item.clicou = false;
        if (item.vazio > 2) { item.vazio = 0; return pular(item, 'A tela da Sefaz apagou a inscrição antes de pesquisar (tentei 3 vezes). O cadastro da empresa está certo.'); }
        dizer(`${item.nome} · ${item.tipo}: a Sefaz limpou a tela; preenchendo de novo (${item.vazio}/2)...`);
        return irForm();
      }
      // "Sem notas" por texto só vale com a inscrição pesquisada ainda na tela (tela limpa = a Sefaz não pesquisou).
      if (m || so($('#cmpNumIeDest')?.value) === item.ie && /sem resultado|nenhum[a]? (nota|registro|resultado)|n[ãa]o (foram )?encontrad/i.test(t)) {
        item.etapa = 'sem_notas'; item.n = 0; await banco(item, { status: 'sem_notas', qtd_notas: 0, mensagem: null }); return irForm();
      }
      await dorme(1500);
    }
    const aviso = $$('.alert,.erro,.error,.msg,.mensagem,.text-danger,.invalid-feedback,[role=alert]')
      .filter(e => visivel(e) && !caixa.contains(e)).map(e => e.innerText.trim()).filter(Boolean).join(' | ');
    if (aviso) return falhar(item, 'A Sefaz respondeu: ' + aviso.slice(0, 200));
    return pular(item, 'A Sefaz demorou mais de 3 minutos para responder.');
  }

  async function recusada(item, aviso) {
    const motivo = `A Sefaz recusou a consulta: "${String(aviso || '').trim().replace(/\s+/g, ' ').slice(0, 160)}". Confira se o contador tem acesso a esta empresa na Sefaz.`;
    if (/inscri/i.test(aviso || ''))   // a recusa é da inscrição: o outro lado (entrada ou saída) daria o mesmo erro
      for (const i of st.fila.filter(i => i !== item && i.ie === item.ie && i.etapa === 'pendente')) { i.etapa = 'erro'; i.msg = motivo; await banco(i, { status: 'erro', mensagem: motivo }); }
    return falhar(item, motivo);
  }

  async function pedirDownload(item) {
    const todos = porTexto(/Baixar todos os arquivos/i, 'button,a,input[type=button],input[type=submit]')[0];
    if (!todos) return pular(item, `Achei ${item.n} nota(s), mas não o botão "Baixar todos os arquivos".`);
    await clicar(todos); await dorme(1200);
    const opcao = porTexto(item.eventos ? /Baixar documentos e eventos/i : /Baixar somente documentos/i)[0];
    if (opcao) { (opcao.htmlFor ? document.getElementById(opcao.htmlFor) : $('input', opcao) || opcao).click(); await dorme(600); }
    const baixar = porTexto(/^Baixar$/i, 'button,a,input[type=button],input[type=submit]').pop();
    if (!baixar) return pular(item, 'Não achei o botão "Baixar" para confirmar o pedido.');
    item.etapa = 'pedindo'; item.pedidoEm = Date.now(); await gravar(st);
    await clicar(baixar); await dorme(3000);
    for (let i = 0; i < 15 && !naTelaHistorico(); i++) await dorme(1000);   // o Baixar leva para o Histórico
    return pedido(item);                         // se a tela recarregar antes, o passo() faz isto
  }

  async function pedido(item) {
    item.etapa = 'pedido'; item.pedidoEm = item.pedidoEm || Date.now(); await banco(item, { status: 'fila', qtd_notas: item.n, mensagem: 'Na fila da Sefaz' });
    // Último pedido da empresa: a Sefaz já abriu o Histórico, então espera aqui mesmo (sem voltar à consulta
    // e sem passar de novo pela verificação "Confirme que é humano").
    const resta = st.fila.some(i => i.empresa_id === item.empresa_id && ['pendente', 'consultando'].includes(i.etapa));
    if (!resta) {
      Object.assign(st, { fase: 'historico', histAberto: false, tentHist: 0 }); await gravar(st);
      if (naTelaHistorico()) return historico();
    }
    return irForm();
  }

  // ---------------------------------------------------------------- envio para o site
  async function lerZip(link) {
    const url = link.href && URL.canParse(link.href) ? new URL(link.href) : null;
    if (!url || url.protocol !== 'https:' || !/(^|\.)sefaz\.go\.gov\.br$/i.test(url.hostname)) throw new Error('não achei o endereço do ZIP no Histórico da Sefaz');
    const r = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(120_000) }).catch(() => { throw new Error('a internet ou a Sefaz caiu na hora de baixar o ZIP'); });
    if (!r.ok) throw new Error(`a Sefaz respondeu ${r.status} na hora de baixar o ZIP`);
    const b = new Uint8Array(await r.arrayBuffer());
    if (b[0] !== 0x50 || b[1] !== 0x4b) throw new Error('a Sefaz não devolveu o ZIP');
    return b;
  }
  /** Devolve {} se guardou; { erro } para parar; { erro, pular } quando o problema é só deste arquivo. */
  async function mandarParaSite(item, link) {
    let erro = '';
    for (let t = 0; t < 3; t++) {
      if (t) { dizer(`${item.nome} · ${item.tipo}: ${erro}. Tentando de novo (${t + 1}/3)...`); await dorme(10e3 * t); }
      try {
        const zip = await lerZip(link);
        if (zip.length > 45e6) return { erro: 'O ZIP desta empresa passa de 45 MB. Baixe este direto no site da Sefaz.', pular: true };
        let bin = ''; for (let k = 0; k < zip.length; k += 0x8000) bin += String.fromCharCode.apply(null, zip.subarray(k, k + 0x8000));
        await bg({ tipo: 'guardarZip', caminho: `${st.escritorio.id}/${st.comp.slice(0, 7)}/${item.empresa_id}/${item.tipo}.zip`, b64: btoa(bin) });
        await banco(item, { status: 'concluido', qtd_notas: item.n, arquivo: null, mensagem: null, guardado_em: new Date().toISOString() });
        if (st.avisoBanco) throw new Error('o painel não registrou o arquivo');
        return {};
      } catch (e) { erro = e.message; }
    }
    return { erro: `O ZIP não chegou no site: ${erro}.` };
  }

  // ---------------------------------------------------------------- parar e continuar
  // 3.15.0: sem internet, para tudo (3.15.1: os outros problemas só pulam a empresa). Quem continuar segue desta empresa; o que já foi não é refeito.
  async function parar(item, motivo) {
    if (['consultando', 'pedindo'].includes(item.etapa) && !item.pedidoEm) { item.etapa = 'pendente'; item.clicou = false; }
    item.msg = motivo; item.tent = 0;
    Object.assign(st, { rodando: false, tentHist: 0, voltas: 0, histAberto: false });
    await gravar(st);
    const presos = st.fila.filter(i => i.dl && (i === item || i.etapa === 'pedido')).map(i => i.dl);
    await bg({ tipo: 'parou', execucao_id: st.execucao_id || null, empresa: item.nome, lado: item.tipo, motivo, dls: presos }).catch(() => {});
    dizer(`Parou em ${item.nome} · ${item.tipo}. ${motivo} Clique em Continuar para seguir desta empresa.`);
  }
  async function retomar() {
    Object.assign(st, { rodando: true, tentHist: 0, voltas: 0, histAberto: false, verif: false, confParada: Date.now() });
    if (st.fila.some(i => i.etapa === 'pedido')) st.fase = 'historico'; else st.fase = 'consultas';
    await chrome.storage.local.set({ parada: null }); await gravar(st);
    await execucao({ status: 'rodando', finalizada_em: null, mensagem: null });
    location.href = st.urlForm;
  }

  // ---------------------------------------------------------------- histórico
  async function historico() {
    const linhas = $$('table tbody tr').filter(tr => !caixa.contains(tr));
    const naHist = naTelaHistorico();
    if (naHist && location.href !== st.urlForm) st.urlHist = location.href;
    if (!naHist && !$('#btnHistoricoDownload') && st.urlHist && !st.histUrlRuim) {
      st.histUrlRuim = true; return irForm();      // o endereço do Histórico não abriu direto: volta ao jeito antigo
    }
    if (!naHist && !st.histAberto && $('#btnHistoricoDownload')) {
      dizer('Abrindo o Histórico de Downloads (aguardando a verificação)...');
      if (!(await esperarVerificacao('#historicoDownload'))) return dizer('Aguardando alguém clicar na verificação. Depois clique em Continuar.');
      st.histAberto = true; await gravar(st); await clicar($('#btnHistoricoDownload'));
      await dorme(6000); return historico();
    }
    st.histAberto = false;
    const pend = () => st.fila.filter(i => i.etapa === 'pedido');
    const quando = tr => { const m = tr.innerText.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
      return m ? new Date(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +m[6]).getTime() : null; };
    const chave = tr => tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 140);
    st.histUsadas = st.histUsadas || [];
    // Cada pedido gera uma linha no histórico, na ordem em que foi feito. O nome do ZIP não diz se é
    // entrada ou saída, então casa os pedidos de cada IE com as linhas novas, em ordem de horário.
    // Não depende do relógio do computador: para cada IE, as N linhas mais recentes do histórico são os
    // N pedidos desta rodada (entrada e saída), na mesma ordem em que foram feitos.
    const pares = [], porIe = {};
    for (const item of st.fila.filter(i => i.pedidoEm && (['pedido', 'baixado'].includes(i.etapa) || i.linha) || i.etapa === 'pedido'))
      (porIe[item.ie] = porIe[item.ie] || []).push(item);
    for (const [ie, itens] of Object.entries(porIe)) {
      itens.sort((a, b) => (a.pedidoEm || 0) - (b.pedidoEm || 0));
      const desde = Math.min(...itens.map(i => i.pedidoEm || Date.now())) - 6 * 3600e3;   // folga p/ relógio do PC
      const recentes = linhas.filter(tr => so(tr.innerText).includes(ie) && (quando(tr) ?? Infinity) >= desde)
        .sort((a, b) => (quando(b) ?? 0) - (quando(a) ?? 0)).slice(0, itens.length).reverse();
      if (recentes.length < itens.length) continue;            // algum pedido ainda não apareceu no histórico
      itens.forEach((item, k) => { if (item.etapa === 'pedido' && !st.histUsadas.includes(chave(recentes[k]))) pares.push([item, recentes[k]]); });
    }
    for (const [item, tr] of pares) {
      const link = $('a[href*="download" i],a[href],button:not([disabled])', tr);
      if (/processando|em process|aguard|fila|pendente/i.test(tr.innerText) || !link) continue;
      if (/erro|falh|expirad/i.test(tr.innerText)) { st.histUsadas.push(chave(tr)); item.linha = true; item.etapa = 'erro'; item.msg = 'A Sefaz não gerou o arquivo: ' + tr.innerText.replace(/\s+/g, ' ').slice(0, 100); await banco(item, { status: 'erro', mensagem: item.msg }); continue; }
      // 3.15.0: lê o ZIP aqui mesmo e manda para o site (Google Drive ou "Salvar neste computador"). Não passa mais por Downloads.
      dizer(`Enviando para o site: ${item.nome} · ${item.tipo}...`);
      await banco(item, { status: 'processando', qtd_notas: item.n, mensagem: 'Enviando o ZIP para o site...' });
      const r = await mandarParaSite(item, link);
      if (r.erro && (r.pular || !await semInternet())) { st.histUsadas.push(chave(tr)); item.linha = true; item.etapa = 'erro'; item.msg = r.erro; await banco(item, { status: 'erro', mensagem: r.erro }); await gravar(st); continue; }
      if (r.erro) return parar(item, 'Este computador ficou sem internet.');
      st.histUsadas.push(chave(tr)); item.etapa = 'baixado'; item.msg = ''; await gravar(st);
    }
    const proxima = async () => {                     // empresa terminada: segue para a próxima ou encerra
      st.tentHist = 0;
      if (!st.fila.some(i => i.etapa === 'pendente')) return concluir();
      st.fase = 'consultas'; return irForm();
    };
    if (!pend().length) return proxima();
    if (++st.tentHist > MAX_HIST) {
      if (await semInternet()) return parar(pend()[0], 'Este computador ficou sem internet.');
      const motivo = linhas.length ? 'A Sefaz não gerou o arquivo em 10 minutos.' : 'Não consegui ler o Histórico de Downloads.';
      for (const i of pend()) { i.etapa = 'erro'; i.msg = motivo; await banco(i, { status: 'erro', mensagem: motivo }); }
      return proxima();
    }
    dizer(`${pend().map(i => `${i.nome} · ${i.tipo}`).join(', ')}: aguardando a Sefaz gerar o arquivo. Olho de novo em 20 s (${st.tentHist}/${MAX_HIST}).`);
    if (naHist) return recarregarHistorico();
    return irForm(20e3);
  }

  // Atualiza o Histórico sem sair dele: botão de atualizar da própria tela, se houver; senão reabre o
  // endereço do Histórico. Só se nada disso funcionar volta para a consulta (jeito antigo).
  async function recarregarHistorico() {
    await gravar(st); await dorme(20e3);
    if (!(await ler())?.rodando) return dizer('Pausado.');
    const botao = porTexto(/^(Atualizar|Recarregar|Pesquisar|Consultar)$/i, 'button,a,input[type=button],input[type=submit]')[0];
    if (botao) { await clicar(botao); await dorme(4000); return historico(); }
    if (st.urlHist && !st.histUrlRuim) { await gravar(st); location.href = st.urlHist; return; }
    return irForm();
  }

  async function concluir() {
    st.rodando = false; const c = e => st.fila.filter(i => i.etapa === e).length;
    await execucao({ status: !c('erro') ? 'concluida' : (c('erro') < st.fila.length ? 'com_erros' : 'falhou'), finalizada_em: new Date().toISOString() });
    dizer(`Terminou: ${c('baixado')} baixados, ${c('sem_notas')} sem notas, ${c('erro')} com erro. As notas estão no site.`);
    await gravar(st); bg({ tipo: 'avisar', texto: st.msg }).catch(() => {});
  }

  // Nunca consulta com o login de outro contador (o login.js anota qual CPF está logado na Sefaz).
  // 3.12.0: o contador certo é o da empresa da vez (contador_id); sem contador, o do escritório.
  async function contadorCerto(item) {
    const cont = item.contador_id || null;
    await chrome.storage.local.set({ contadorAtual: { escritorio_id: st.escritorio.id, id: cont } });
    let certo = null, falhou = false;
    try { certo = (await bg({ tipo: 'credSefaz', escritorio_id: st.escritorio.id, contador_id: cont }))?.cpf; } catch (_) { falhou = true; }
    if (cont && !certo && !falhou) {             // contador sem CPF/senha no painel: pula as empresas dele
      const msg = `Falta cadastrar o CPF e a senha da Sefaz do contador ${item.contador || ''} (Acesso à Sefaz no painel).`;
      for (const i of st.fila.filter(i => (i.contador_id || null) === cont && ['pendente', 'consultando'].includes(i.etapa))) {
        i.etapa = 'erro'; i.msg = msg; await banco(i, { status: 'erro', mensagem: msg });
      }
      await irForm(); return false;
    }
    const { sessaoSefaz } = await chrome.storage.local.get('sessaoSefaz');
    if (!sessaoSefaz?.cpf || !certo || sessaoSefaz.cpf === certo) return true;
    dizer(item.contador ? `Trocando o login da Sefaz para o contador ${item.contador}...` : 'A Sefaz está com o login de outro contador. Saindo para entrar com o contador deste escritório...');
    await gravar(st); bg({ tipo: 'trocarContador' }).catch(() => {});
    return false;
  }

  // ---------------------------------------------------------------- motor
  async function passo() {
    // Página inteira de recusa: o login.js marca o erro da empresa e volta pelo portal.
    if (!$('#cmpNumIeDest') && SEM_PERMISSAO.test(texto())) {
      const e = await ler();
      if (e?.rodando && e.fase === 'historico' && !e.histUrlRuim) await gravar({ ...e, histUrlRuim: true });   // o Histórico não abre direto pelo endereço
      return;
    }
    if (ocupado) return; ocupado = true;
    try {
      st = await ler(); montar(); desenhar();
      if (!st?.rodando) return;
      // 3.13.16: parada pelo painel (botão "Parar"): confere a cada 20 s.
      if (st.execucao_id && Date.now() - (st.confParada || 0) > 20e3) {
        st.confParada = Date.now();
        const ex = await bg({ tipo: 'api', caminho: `execucoes?select=status&id=eq.${st.execucao_id}` }).catch(() => null);
        if (ex?.[0] && ['falhou', 'concluida', 'com_erros'].includes(ex[0].status)) {
          st.rodando = false; await gravar(st); desenhar();
          return dizer('Parado pelo painel. O que já foi baixado continua guardado.');
        }
      }
      if (/requer nova autentica/i.test(texto())) return dizer('A Sefaz pediu a senha de novo. Digite, autentique e abra "Baixar XML NFE" — eu continuo de onde parei.');
      if (st.fase === 'historico') return await historico();

      const f = st.fila;
      let item = f.find(i => i.etapa === 'pedindo'); if (item) return await pedido(item);
      item = f.find(i => i.etapa === 'consultando');
      if (item && item.clicou) return await lerResultado(item);
      if (item) item.etapa = 'pendente';
      item = f.find(i => i.etapa === 'pendente');
      // Terminou as consultas de uma empresa (entrada e saída)? Antes de passar para a próxima,
      // espera no Histórico, baixa e organiza os arquivos dela.
      const aguardando = f.find(i => i.etapa === 'pedido');
      if (aguardando && (!item || item.empresa_id !== aguardando.empresa_id)) {
        st.fase = 'historico'; st.histAberto = false; st.tentHist = 0; return await irForm();
      }
      if (!item) return await concluir();
      if (!$('#cmpNumIeDest')) {
        if (++st.voltas > 3) {   // sem a tela nenhuma empresa baixa: na 3ª empresa seguida, para em vez de marcar erro em todas
          st.voltas = 0; st.semTela = (st.semTela || 0) + 1;
          const motivo = 'Não encontrei a tela "Baixar XML NFE" da Sefaz.';
          return await (st.semTela < 3 ? pular(item, motivo) : parar(item, motivo + ' Aconteceu em 3 consultas seguidas.'));
        }
        if (st.voltas === 2) st.urlForm = CONSULTA;
        return await irForm();
      }
      st.voltas = 0; st.semTela = 0;
      if (!(await contadorCerto(item))) return;
      try { await preencherEPesquisar(item); } catch (e) { await pular(item, `A tela da Sefaz não respondeu como esperado: ${e.message}.`); }
    } catch (e) { dizer('Erro: ' + e.message); }
    finally { ocupado = false; if (st) gravar(st); }
  }

  // Só age na tela da consulta (ou no meio de uma execução).
  setTimeout(async () => {
  // Pedido do painel que veio no endereço da aba (#automacao=...)
    try {
      const mh = location.hash.match(/automacao=([^&]+)/);
      if (mh) {
        const p = JSON.parse(decodeURIComponent(mh[1]));
        await chrome.storage.local.set({ pedido: { ...p, em: Date.now() }, login: {}, idas: {} });
        history.replaceState(null, '', location.pathname + location.search);
      }
    } catch (_) {}
    const { pedido } = await chrome.storage.local.get('pedido');
    for (let i = 0; i < 20 && pedido && !$('#cmpNumIeDest'); i++) await dorme(1000);
    // 3.13.20: pedido novo do painel vale mais que uma execução antiga que ficou pela metade
    // (ex.: a de 30/11, competência 10, retomava sozinha e o pedido de hoje era ignorado).
    const velho = await ler();
    if (pedido && Date.now() - pedido.em < 60 * 60e3 && $('#cmpNumIeDest') && velho?.rodando && (velho.execucao_id || null) !== (pedido.execucao_id || null))
      await gravar({ ...velho, rodando: false });
    if (pedido && Date.now() - pedido.em < 60 * 60e3 && $('#cmpNumIeDest') && !(await ler())?.rodando) {
      await chrome.storage.local.set({ login: {}, idas: {} });
      await chrome.storage.local.set({ pedido: null });   // pedido do botão "Baixar" do painel
      const { escritorio } = await chrome.storage.local.get('escritorio');
      if (escritorio?.id !== pedido.escritorio_id) {
        let esc = { id: pedido.escritorio_id, nome: 'Escritório' };
        try { esc = (await bg({ tipo: 'api', caminho: `escritorios?select=id,nome&id=eq.${pedido.escritorio_id}` }))[0] || esc; } catch (_) {}
        await chrome.storage.local.set({ escritorio: esc });
      }
      montar(); $('#an-ie', caixa).value = pedido.ie || ''; return iniciar(pedido.execucao_id, pedido.comp);
    }
    if ($('#cmpNumIeDest') || $('#btnHistoricoDownload') || naTelaHistorico() || (await ler())?.rodando) passo();
  }, 600);
})();
