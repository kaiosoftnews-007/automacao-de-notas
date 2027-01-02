// Leva a aba até a tela "Baixar XML NFE" sozinha quando há um download pedido pelo painel:
// login no portal → Acesso Restrito → menu "Baixar XML NFE" → senha de novo, se pedir.
// A tela de consulta não abre por link direto (a Sefaz responde "sem permissão").
// Usa o CPF e a senha da Sefaz guardados só neste Chrome. Nunca mexe na verificação "Confirme que é humano".
(async () => {
  const PORTAL = 'https://portal.sefaz.go.gov.br/portalsefaz-apps/';
  const dorme = ms => new Promise(r => setTimeout(r, ms));
  const get = k => chrome.storage.local.get(k);
  const set = o => chrome.storage.local.set(o);
  const visivel = e => !!(e && (e.offsetParent || e.getClientRects().length));
  const msg = m => new Promise(r => chrome.runtime.sendMessage(m, x => { chrome.runtime.lastError; r(x); }));
  const avisar = texto => msg({ tipo: 'avisar', texto });
  const texto = () => document.body?.innerText || '';
  const topo = window.top === window;

  function faixa(m) {
    if (!topo) return;
    let f = document.getElementById('an-faixa');
    if (!f) { f = document.createElement('div'); f.id = 'an-faixa'; document.body.appendChild(f); }
    f.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#1F3864;color:#fff;font:14px Arial;padding:10px 14px;text-align:center';
    f.textContent = 'Automação de Notas: ' + m;
  }

  // Pedido do painel que veio no endereço da aba (#automacao=...)
  try {
    const mh = location.hash.match(/automacao=([^&]+)/);
    if (mh) {
      const p = JSON.parse(decodeURIComponent(mh[1]));
      await set({ pedido: { ...p, em: Date.now() }, login: {}, idas: {}, cliques: {}, cliquesCard: {} });
      history.replaceState(null, '', location.pathname + location.search);
    }
  } catch (_) {}

  async function ativo() {
    const { pedido, exec } = await get(['pedido', 'exec']);
    if (pedido && Date.now() - pedido.em < 60 * 60e3) return pedido.escritorio_id;
    if (exec?.rodando) return exec.escritorio.id;
    return null;
  }

  // Limite para não ficar andando em círculo.
  async function conta(chave, max) {
    const o = (await get(chave))[chave] || {};
    const n = Date.now() - (o.em || 0) < 3 * 60e3 ? (o.n || 0) + 1 : 1;
    await set({ [chave]: { em: Date.now(), n } });
    return n <= max;
  }

  // Clica pelo próprio site: os menus da Sefaz usam links "javascript:", que o Chrome bloqueia se o clique vier da extensão.
  const clicar = async (el, modo = '1') => { document.querySelectorAll('[data-an-clicar]').forEach(x => x.removeAttribute('data-an-clicar'));
    el.setAttribute('data-an-clicar', modo); await msg({ tipo: 'clicar' }); };

  const setar = (e, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v);
    ['input', 'change', 'blur'].forEach(t => e.dispatchEvent(new Event(t, { bubbles: true })));
  };

  async function irPara(url, aviso) {
    if (!(await conta('idas', 5))) {
      faixa('não consegui chegar na tela "Baixar XML NFE". Abra ela pelo menu que eu continuo.');
      return avisar('Não consegui abrir a tela Baixar XML NFE sozinho. Abra pelo menu que eu continuo.');
    }
    faixa(aviso);
    await msg({ tipo: 'irPara', url });       // o background troca o endereço da aba (funciona até de dentro de quadros)
  }

  // 3.12.0: a Sefaz recusou o CPF/senha do contador da vez. Não insiste (para não bloquear a credencial):
  // marca as empresas desse contador com erro e segue com o próximo contador da fila.
  async function pularContador(escId) {
    const { exec, contadorAtual: ca } = await get(['exec', 'contadorAtual']);
    if (!exec?.rodando || exec.escritorio?.id !== escId || !ca?.id || ca.escritorio_id !== escId) return false;
    const motivo = 'A Sefaz recusou o CPF e a senha do contador desta empresa. Confira em Acesso à Sefaz no painel.';
    for (const i of exec.fila.filter(i => (i.contador_id || null) === ca.id && ['pendente', 'consultando'].includes(i.etapa))) {
      i.etapa = 'erro'; i.msg = motivo;
      const corpo = { status: 'erro', mensagem: motivo };
      if (i.dl) await msg({ tipo: 'api', metodo: 'PATCH', caminho: `downloads?id=eq.${i.dl}`, corpo: { ...corpo, atualizado_em: new Date().toISOString() } });
      else await msg({ tipo: 'api', metodo: 'POST', caminho: 'downloads', corpo: { empresa_id: i.empresa_id, escritorio_id: escId, execucao_id: exec.execucao_id || null, competencia: exec.comp, tipo: i.tipo, ...corpo } });
    }
    msg({ tipo: 'api', metodo: 'POST', caminho: 'rpc/extensao_contador_recusado', corpo: { p_contador: ca.id } });
    const prox = exec.fila.find(i => i.etapa === 'pendente');
    if (!prox) {
      const n = e => exec.fila.filter(i => i.etapa === e).length;
      exec.rodando = false;
      exec.msg = `Terminou: ${n('baixado')} baixados, ${n('sem_notas')} sem notas, ${n('erro')} com erro.`;
      if (exec.execucao_id) await msg({ tipo: 'api', metodo: 'PATCH', caminho: `execucoes?id=eq.${exec.execucao_id}`,
        corpo: { status: n('erro') < exec.fila.length ? 'com_erros' : 'falhou', finalizada_em: new Date().toISOString() } });
      await set({ exec: { ...exec, atualizado: Date.now() }, pedido: null });
      faixa('a Sefaz recusou o CPF e a senha de um contador. ' + exec.msg);
      avisar('A Sefaz recusou o CPF e a senha de um contador (as empresas dele ficaram com erro). ' + exec.msg);
      return true;
    }
    await set({ exec: { ...exec, atualizado: Date.now() }, contadorAtual: { escritorio_id: escId, id: prox.contador_id || null },
      sessaoSefaz: null, login: {}, captcha: {} });
    avisar('A Sefaz recusou o CPF e a senha de um contador: as empresas dele ficaram com erro. Seguindo com o próximo contador.');
    faixa('a Sefaz recusou este contador; entrando com o próximo...');
    await dorme(1500); location.reload();
    return true;
  }

  // 3.15.2 (como no Orbi): a recusa veio logo depois de pesquisar uma empresa → o erro é dela. Marca no painel e segue para a próxima.
  async function registrarRecusa(aviso) {
    const { exec } = await get('exec');
    const item = exec?.rodando && exec.fila.find(i => i.etapa === 'consultando' && i.clicou && Date.now() - (i.clicouEm || 0) < 4 * 60e3);
    if (!item) return;
    const motivo = `A Sefaz recusou a consulta: "${aviso.trim().replace(/\s+/g, ' ').slice(0, 160)}". Confira se o contador tem acesso a esta empresa na Sefaz.`;
    const mesmaIe = /inscri/i.test(aviso);   // a recusa é da inscrição: o outro lado (entrada ou saída) daria o mesmo erro
    for (const i of exec.fila.filter(i => i === item || mesmaIe && i.ie === item.ie && i.etapa === 'pendente')) {
      i.etapa = 'erro'; i.msg = motivo; i.clicou = false;
      const corpo = { status: 'erro', mensagem: motivo.slice(0, 400) };
      if (i.dl) await msg({ tipo: 'api', metodo: 'PATCH', caminho: `downloads?id=eq.${i.dl}`, corpo: { ...corpo, atualizado_em: new Date().toISOString() } });
      else await msg({ tipo: 'api', metodo: 'POST', caminho: 'downloads', corpo: { empresa_id: i.empresa_id, escritorio_id: exec.escritorio.id, execucao_id: exec.execucao_id || null, competencia: exec.comp, tipo: i.tipo, ...corpo } });
    }
    // Zera os limites de tentativa: a volta pelo portal é por causa desta empresa, não é a extensão andando em círculo.
    await set({ exec: { ...exec, voltas: 0, atualizado: Date.now() }, idas: {}, cliques: {}, cliquesCard: {} });
  }

  await dorme(800);
  const esc = await ativo();
  if (!esc) return;

  // 0) Confere se a Sefaz está aberta com o contador DESTE escritório. O Chrome guarda o último login da Sefaz,
  //    e sem esta conferência a extensão baixava as notas de um escritório com o acesso do contador de outro.
  if (topo && !document.querySelector('input[type=password]')) {
    const cpfTela = (texto().match(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/) || [])[0]?.replace(/\D/g, '');
    if (cpfTela) {
      const certo = (await msg({ tipo: 'credSefaz', escritorio_id: esc }))?.ok?.cpf;
      if (certo) {
        await set({ sessaoSefaz: { cpf: cpfTela, escritorio_id: esc, em: Date.now() } });
        if (cpfTela !== certo) {
          if (!(await conta('trocas', 3))) {
            faixa('a Sefaz continua aberta com o login de outro contador. Clique em Sair na Sefaz que eu entro com o contador certo.');
            return avisar('A Sefaz está com o login de outro contador. Clique em Sair na aba da Sefaz que eu entro com o contador certo.');
          }
          faixa('a Sefaz está aberta com o login de outro contador; saindo para entrar com o contador deste escritório...');
          return msg({ tipo: 'trocarContador' });
        }
      }
    }
  }
  if (document.querySelector('#cmpNumIeDest') || document.querySelector('#btnHistoricoDownload')) return; // tela certa: o content.js cuida

  // 1) Tela pedindo senha (login do portal ou "requer nova autenticação")
  const senha = [...document.querySelectorAll('input[type=password]')].find(visivel);
  if (!senha && topo) msg({ tipo: 'verificacaoOk' });           // passou do login: tira o aviso vermelho
  if (senha) {
    const r = await msg({ tipo: 'credSefaz', escritorio_id: esc });
    let c = r?.ok;
    if (!c?.senha) c = ((await get('credSefaz')).credSefaz || {})[esc];   // reserva: senha salva no ícone da extensão
    if (!c?.senha) {
      faixa('não achei o login da Sefaz deste escritório (ou do contador da empresa). Cadastre em "Acesso à Sefaz" no painel.');
      return avisar('Login da Sefaz não encontrado: cadastre em Acesso à Sefaz no painel.' + (r?.erro ? ' (' + r.erro + ')' : ''));
    }
    if (!(await conta('login', 6))) {
      faixa('a Sefaz não aceitou o CPF e a senha. Confira em "Acesso à Sefaz" no painel.');
      await set({ pedido: null });
      return avisar('A Sefaz recusou o login cadastrado no painel (Acesso à Sefaz).');
    }
    // Digita como uma pessoa: o campo de CPF tem máscara e o preenchimento automático do Chrome
    // não conta para o site (dá "informe um CPF válido"). Por isso sempre apaga e digita de novo.
    const digitar = async (el, txt) => {
      const setV = v => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.focus(); el.click?.();
      setV(''); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      for (const ch of txt) {
        const k = { key: ch, bubbles: true };
        el.dispatchEvent(new KeyboardEvent('keydown', k)); el.dispatchEvent(new KeyboardEvent('keypress', k));
        setV(el.value + ch);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
        el.dispatchEvent(new KeyboardEvent('keyup', k));
        await dorme(35);
      }
      el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    // Os campos são procurados de novo a cada vez: a tela da Sefaz às vezes recria o campo de CPF (e ele "some").
    const campoCpf = () => { const cs = [...document.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio])')].filter(visivel);
      return cs.find(e => /cpf|user/i.test(e.placeholder + e.name + e.id)) || cs[0]; };
    const campoSenha = () => [...document.querySelectorAll('input[type=password]')].find(visivel);
    const cpfLido = () => { const e = campoCpf(); return e ? String(e.inputmask?.unmaskedvalue?.() ?? e.value).replace(/\D/g, '') : ''; };
    const camposOk = () => cpfLido() === c.cpf && campoSenha()?.value === c.senha;
    // Preenche CPF e senha e confere os dois antes de seguir (até 4 vezes).
    const preencher = async () => {
      for (let k = 0; k < 4; k++) {
        if (k === 0) {
          await msg({ tipo: 'preencherLogin', cpf: c.cpf, senha: c.senha });
          const s0 = campoSenha(); if (s0) await digitar(s0, c.senha);   // senha sempre digitada tecla a tecla
        }
        else {
          const e = campoCpf(); if (e && !e.readOnly && !e.disabled && cpfLido() !== c.cpf) await digitar(e, c.cpf);
          const s = campoSenha(); if (s && s.value !== c.senha) await digitar(s, c.senha);
        }
        await dorme(800);                                         // espera a tela "assentar": é aí que o CPF costuma sumir
        if (camposOk()) return true;
      }
      return camposOk();
    };
    const captcha = () => /captcha|confirme que (é|e) humano/i.test(texto());
    const chamarVoce = async () => {
      await preencher();
      faixa('a Sefaz pediu a verificação. CPF e senha já estão preenchidos: faça a verificação e clique em Autenticar — eu continuo depois.');
      await msg({ tipo: 'focar' });
      return avisar('A Sefaz pediu a verificação humana. Abri a aba: faça a verificação e clique em Autenticar.');
    };
    // 3.12.0: anota com qual CPF a Sefaz ficou logada (o content.js troca de contador entre as empresas).
    const entrou = () => set({ sessaoSefaz: { cpf: c.cpf, escritorio_id: esc, em: Date.now() } });
    const recusou = () => /(senha|credenciais?)[^.\n]{0,40}(inv[aá]lid|incorret|n[aã]o confere)|bloquead/i.test(texto());

    // Voltou da tentativa anterior com "erro na validação do Captcha" (quase sempre porque o CPF tinha sumido):
    // espera o bloqueio de alguns segundos e tenta de novo; na 3ª vez, chama você.
    if (captcha()) {
      if (!(await conta('captcha', 2))) return chamarVoce();
      const seg = +(texto().match(/aguarde\s+(\d+)\s+segundo/i)?.[1] || 6);
      for (let s = seg + 1; s > 0; s--) { faixa(`a Sefaz pediu para esperar ${s} s; já tento de novo...`); await dorme(1000); }
    }
    await dorme(1200);                                            // primeiro acesso: a tela ainda está montando os campos
    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      faixa(tentativa === 1 ? 'entrando na Sefaz...' : `entrando na Sefaz (tentativa ${tentativa})...`);
      if (!campoSenha()) return entrou();                         // saiu da tela de login: deu certo
      if (!(await preencher())) { faixa('o CPF não fica no campo; tentando de novo...'); continue; }
      const botao = [...document.querySelectorAll('button,input[type=submit],input[type=button],a')]
        .find(b => visivel(b) && /autenticar|entrar/i.test(b.innerText || b.value || ''));
      if (!camposOk()) continue;                                  // conferência final, logo antes do clique
      if (botao) await clicar(botao); else campoSenha()?.form?.requestSubmit?.();
      await dorme(5000);
      if (!campoSenha()) return entrou();                         // entrou
      if (captcha()) return;                                      // a página recarrega e esta rotina recomeça lá em cima
      if (recusou()) break;                                       // senha errada de verdade: não insiste
    }
    if (recusou()) {
      if (await pularContador(esc)) return;                       // 3.12.0: segue com o próximo contador
      faixa('a Sefaz não aceitou o CPF e a senha. Confira em "Acesso à Sefaz" no painel.');
      await set({ pedido: null });
      return avisar('A Sefaz recusou o login cadastrado no painel (Acesso à Sefaz).');
    }
    return chamarVoce();
  }

  // 2) "Você não tem permissão" (link direto da consulta) → recomeça pelo Acesso Restrito
  const caixaAn = document.getElementById('an-caixa'); if (caixaAn) caixaAn.style.visibility = 'hidden';
  const recusa = texto().split(/\r?\n/).find(l => /n[ãa]o (tem|possui) permiss[ãa]o/i.test(l));
  if (caixaAn) caixaAn.style.visibility = '';
  if (recusa) {
    await registrarRecusa(recusa);
    return irPara(PORTAL, 'voltando ao portal da Sefaz...');
  }

  // 3) Acesso Restrito (menu ou quadro interno): clica em "Baixar XML NFE"
  if (location.host === 'www.sefaz.go.gov.br' && /netaccess/i.test(location.pathname)) {
    await dorme(1200);
    // Tela em branco do Acesso Restrito (aberto sem passar pelo portal): volta ao portal e entra pelo card.
    if (topo && /loginPortal/i.test(location.pathname)) {
      await dorme(4000);
      if (/loginPortal/i.test(location.pathname) && !texto().trim()) {
        // O Acesso Restrito abriu em branco: a sessão do portal ficou ruim. Sai pelo Logout do próprio portal
        // e entra de novo sozinha (até 2 vezes em 3 min) antes de pedir ajuda.
        if (await conta('relogin', 2)) {
          faixa('o Acesso Restrito abriu em branco; saindo e entrando de novo na Sefaz...');
          await set({ login: {}, idas: {}, cliques: {}, cliquesCard: {}, captcha: {} });
          return msg({ tipo: 'irPara', url: PORTAL + 'logout' });
        }
        faixa('o Acesso Restrito da Sefaz continua abrindo em branco, mesmo entrando de novo. Pode ser instabilidade da Sefaz: tente mais tarde.');
        return avisar('O Acesso Restrito da Sefaz está abrindo em branco mesmo depois de entrar de novo. Tente mais tarde.');
      }
      return;
    }
    const alvo = [...document.querySelectorAll('a,li,span,div,td')]
      .filter(e => visivel(e) && /^[:\s]*Baixar XML NFE\s*$/i.test(e.innerText || ''))
      .sort((a, b) => (a.tagName === 'A' ? -1 : 0) - (b.tagName === 'A' ? -1 : 0) || a.innerText.length - b.innerText.length)[0];
    if (!alvo) return;                                   // outro quadro deste site cuida
    if (topo) {                                          // prefere o link do quadro interno; o menu é o reserva
      await dorme(2500);
      const { cliques } = await get('cliques');
      if (cliques && Date.now() - cliques.em < 6000) return;
    }
    if (!(await conta('cliques', 4))) return faixa('não consegui abrir "Baixar XML NFE". Clique no menu que eu continuo.');
    faixa('abrindo Baixar XML NFE...');
    await clicar(alvo.querySelector('a') || alvo);
    return;
  }

  // 4) Portal (logado, sem senha na tela) → clica no card "Acesso Restrito" (abre a tela com o login já passado)
  if (location.host === 'portal.sefaz.go.gov.br' && topo) {
    let card = null;
    for (let i = 0; i < 10 && !card; i++) {
      card = [...document.querySelectorAll('a,div,span,h1,h2,h3,h4,h5,p')]
        .filter(e => visivel(e) && /^\s*Acesso Restrito\s*$/i.test(e.innerText || ''))
        .sort((a, b) => a.innerText.length - b.innerText.length)[0];
      if (!card) await dorme(800);
    }
    if (!card) return irPara(PORTAL, 'abrindo o portal da Sefaz...');
    // Contador só do card: se você clicar nele na mão, a etapa seguinte (Baixar XML NFE) ainda tem os cliques dela.
    if (!(await conta('cliquesCard', 4))) return faixa('não consegui abrir o Acesso Restrito. Clique no card que eu continuo.');
    faixa('abrindo o Acesso Restrito...');
    await clicar(card.closest('a') || card, 'card');
  }
})();
