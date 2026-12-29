// Relatório de NFS-e: contas, versão na tela e PDF. Valores em centavos.
const NAVY = [31, 56, 100], GOLD = [184, 144, 31], INK = [23, 32, 51], MUTED = [90, 102, 120], LINE = [221, 227, 234], SOFT = [243, 245, 248];
const AZUL = [47, 111, 208], VERDE = [23, 128, 74], VERM = [179, 38, 30], AMAR_BG = [251, 241, 211], VERDE_BG = [230, 242, 235], VERM_BG = [250, 219, 216];
const M = 14, L = 210, U = L - 2 * M;
const real = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');
const n = v => v.toLocaleString('pt-BR');
const data = d => d ? d.slice(0, 10).split('-').reverse().join('/') : '—';
const TRIB = [['iss', 'ISS'], ['inss', 'INSS'], ['irrf', 'IRRF'], ['csll', 'PIS/COFINS/CSLL']];
const soma = (l, f) => l.reduce((s, x) => s + f(x), 0);
const ret = x => x.retencoes?.total || 0;

const liq = x => x.liquido ?? x.valor - ret(x);

/** Contas de uma empresa. Nota cancelada aparece na lista, mas não entra nos valores. */
export function resumir(e, { soRetencao = false, tipo = '' } = {}) {
  const lista = e.notas.filter(x => (!soRetencao || ret(x) > 0) && (!tipo || x.tipo === tipo));
  const lado = t => { const todas = lista.filter(x => x.tipo === t).sort((a, b) => String(a.emissao || '').localeCompare(String(b.emissao || '')) || Number(a.numero) - Number(b.numero)), validas = todas.filter(x => !x.cancelada);
    return { todas, qtd: validas.length, canceladas: todas.length - validas.length, valor: soma(validas, x => x.valor), retido: soma(validas, ret), liquido: soma(validas, liq), comRet: validas.filter(x => ret(x) > 0).length,
      trib: Object.fromEntries(TRIB.map(([k]) => [k, soma(validas, x => x.retencoes?.[k] || 0)])) }; };
  // Notas prestadas seguem numeração: número pulado merece conferência. A conta usa todas as notas, não só as do filtro.
  const nums = [...new Set(e.notas.filter(x => x.tipo === 'prestadas' && x.numero).map(x => Number(x.numero)).filter(Number.isSafeInteger))].sort((a, b) => a - b), faltam = [];
  for (let i = 1; i < nums.length; i++) if (nums[i] - nums[i - 1] > 1) faltam.push([nums[i - 1] + 1, nums[i] - 1]);
  const recebidas = e.recebidas + e.ilegiveis;
  const situacao = !e.concluida_em ? 'pendente' : recebidas !== e.baixadas ? 'erro' : faltam.length ? 'conferir' : 'ok';
  const lacunas = faltam.slice(0, 4).map(([x, y]) => x === y ? x : `${x} a ${y}`).join(', ') + (faltam.length > 4 ? '...' : '');
  const motivo = situacao === 'pendente' ? 'Falta uma busca terminada nesta competência.'
    : e.ilegiveis ? `${plural(e.ilegiveis, 'nota não pôde ser lida', 'notas não puderam ser lidas')} (mês não identificado).`
    : situacao === 'erro' ? `${plural(recebidas - e.baixadas, 'nota', 'notas')} em que a empresa não é tomadora nem prestadora.`
    : faltam.length ? `Números pulados nas prestadas: ${lacunas}` : 'Numeração das prestadas sem falhas.';
  return { t: lado('tomadas'), p: lado('prestadas'), recebidas, situacao, motivo };
}
export const totais = l => ({ tq: soma(l, e => e.r.t.qtd), tv: soma(l, e => e.r.t.valor), pq: soma(l, e => e.r.p.qtd), pv: soma(l, e => e.r.p.valor), tr: soma(l, e => e.r.t.retido), pr: soma(l, e => e.r.p.retido) });
const SIT = { ok: ['Bateu', VERDE, VERDE_BG, 'ok'], conferir: ['Conferir', [107, 74, 0], AMAR_BG, 'pe'], erro: ['Não bateu', VERM, VERM_BG, 'er'], pendente: ['Sem busca', MUTED, SOFT, 'na'] };
const LADOS = [['t', 'tomadas', 'Notas tomadas (entrada)', 'Prestador'], ['p', 'prestadas', 'Notas prestadas (saída)', 'Tomador']];
const quando = d => d ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).replace(',', '') : 'ainda não feita';
const tribs = x => TRIB.filter(([k]) => x.retencoes?.[k]).map(([k, l]) => `${l} ${real(x.retencoes[k])}`).join('  ·  ');

// Quadro de retenções de um lado (tomados ou prestados): sempre com os quatro impostos, zerados quando não houver.
const RET = [['t', 'tomadas', 'Retenções dos serviços tomados', 'Descontado pela empresa ao pagar o fornecedor.'], ['p', 'prestadas', 'Retenções dos serviços prestados', 'Descontado pelo cliente ao pagar a empresa.']];
const linhasRet = x => { const outros = x.retido - soma(TRIB, ([k]) => x.trib[k]); return [...TRIB.map(([k, l]) => [l, x.trib[k]]), ...(outros > 0 ? [['Outros', outros]] : [])]; };

/** O relatório na tela. h = escapar HTML, kpi = cartão do painel. */
export function relatorioHtml(emps, { h, op, abertas }) {
  const T = totais(emps), card = (cor, l, v, s) => `<div class="card pad kpi rk k-${cor}"><div class="l">${l}</div><div class="v">${v}</div><div class="tr">${s}</div></div>`;
  const pill = s => `<span class="pill ${SIT[s][3]}">${SIT[s][0]}</span>`;
  const tabela = (e, [k, tipo, nome, outro]) => { if (op.tipo && op.tipo !== tipo) return ''; const x = e.r[k];
    return `<div><h3 class="rh">${nome} <span class="sub">${plural(x.qtd, 'nota', 'notas')}${x.canceladas ? ' · ' + plural(x.canceladas, 'cancelada', 'canceladas') : ''}</span></h3>${!x.todas.length ? `<div class="sub">${op.soRetencao ? 'Nenhuma nota com retenção.' : 'Nenhuma nota nesta competência.'}</div>`
      : `<div class="tbl-wrap"><table class="tbl"><thead><tr><th data-nosort>Número</th><th data-nosort>Emissão</th><th data-nosort>${outro}</th><th data-nosort class="dir">Valor</th><th data-nosort class="dir">Retido</th><th data-nosort class="dir">Líquido</th></tr></thead><tbody>
        ${x.todas.map(y => `<tr class="${y.cancelada ? 'canc' : ret(y) ? 'reti' : ''}"><td>${h(y.numero || '—')}</td><td>${data(y.emissao)}</td><td style="white-space:normal;min-width:180px">${h(y.parte || 'Não identificado')}${y.cancelada ? '<div class="info">CANCELADA</div>' : (y.em_analise ? '<div class="info">Cancelamento em análise</div>' : '') + (ret(y) ? `<div class="info sub" style="white-space:normal;max-width:none">${tribs(y)}</div>` : '')}</td><td class="dir">${real(y.valor)}</td><td class="dir">${y.cancelada || !ret(y) ? '—' : `<b>${real(ret(y))}</b>`}</td><td class="dir">${y.cancelada ? '—' : real(liq(y))}</td></tr>`).join('')}
        </tbody><tfoot><tr><td colspan="3">Total${x.canceladas ? ' sem as canceladas' : ''}</td><td class="dir">${real(x.valor)}</td><td class="dir">${real(x.retido)}</td><td class="dir">${real(x.liquido)}</td></tr></tfoot></table></div>`}</div>`; };
  const divide = (t, p) => `Tomados ${real(t)}<br>Prestados ${real(p)}`;
  const quadro = (e, [k, tipo, nome, nota]) => { if (op.tipo && op.tipo !== tipo) return ''; const x = e.r[k], ls = linhasRet(x), max = Math.max(1, ...ls.map(l => l[1]));
    return `<div class="opcao"><h3 class="rh">${nome}</h3><div class="imp">${ls.map(([l, v]) => `<span class="sub">${l}</span><span class="bar" style="width:100%"><span style="width:${Math.round(100 * v / max)}%;background:var(--gold)"></span></span><b>${real(v)}</b>`).join('')}</div>
      <div class="imp-t"><span>Total retido</span><b>${real(x.retido)}</b></div><div class="sub">${plural(x.comRet, 'nota com retenção', 'notas com retenção')}. ${nota}</div></div>`; };
  const detalhe = e => { const { t, p } = e.r;
    return `<div class="rel-det"><section class="kpis">${card('az', 'Tomadas (entrada)', real(t.valor), plural(t.qtd, 'nota', 'notas'))}${card('vd', 'Prestadas (saída)', real(p.valor), plural(p.qtd, 'nota', 'notas'))}${card('am', 'Imposto retido', real(t.retido + p.retido), divide(t.retido, p.retido))}${card(t.canceladas + p.canceladas ? 'vm' : 'cz', 'Canceladas', n(t.canceladas + p.canceladas), 'fora dos valores')}</section>
      <div class="opcao conf"><h3 class="rh">Conferência ${pill(e.r.situacao)}</h3><dl><div><dt>Notas enviadas pelo Portal</dt><dd>${n(e.r.recebidas)}</dd></div><div><dt>XMLs baixados</dt><dd>${n(e.baixadas)}</dd></div><div><dt>Diferença</dt><dd>${n(e.r.recebidas - e.baixadas)}</dd></div><div><dt>Última busca no Portal</dt><dd>${quando(e.concluida_em)}</dd></div></dl><div class="sub">${h(e.r.motivo)}</div></div>
      <div class="rel-2">${RET.map(l => quadro(e, l)).join('')}</div>
      ${LADOS.map(l => tabela(e, l)).join('')}</div>`; };
  return `<section class="kpis">${card('az', 'Empresas', n(emps.length), `${emps.filter(e => e.r.situacao === 'ok').length} com tudo certo`)}${card('az', 'Tomadas (entrada)', real(T.tv), plural(T.tq, 'nota', 'notas'))}${card('vd', 'Prestadas (saída)', real(T.pv), plural(T.pq, 'nota', 'notas'))}${card('am', 'Imposto retido', real(T.tr + T.pr), divide(T.tr, T.pr))}</section>
    <div class="proxima"><b>Como ler.</b> <b>Tomada:</b> serviço que a empresa contratou. <b>Prestada:</b> serviço que ela vendeu. <b>Retido:</b> imposto que quem contratou desconta da nota e paga no lugar de quem prestou o serviço. <b>Conferência:</b> compara o que o Portal enviou com o que foi baixado. Canceladas não entram nos valores.</div>
    ${emps.map(e => `<details class="card rel-emp" data-rel="${e.id}" ${abertas.has(e.id) || emps.length === 1 ? 'open' : ''}><summary><span class="rn"><b>${h((e.codigo ? e.codigo + ' - ' : '') + e.nome)}</b><span class="sub">${h(e.cnpj)} · ${h(e.uf || '—')}</span></span>
      <span class="rv"><span class="sub">Tomadas</span>${real(e.r.t.valor)}<small>${plural(e.r.t.qtd, 'nota', 'notas')}</small></span><span class="rv"><span class="sub">Prestadas</span>${real(e.r.p.valor)}<small>${plural(e.r.p.qtd, 'nota', 'notas')}</small></span>${RET.filter(l => !op.tipo || op.tipo === l[1]).map(([k]) => `<span class="rv"><span class="sub">Retido ${k === 't' ? 'tomados' : 'prestados'}</span>${real(e.r[k].retido)}<small>${plural(e.r[k].comRet, 'nota', 'notas')}</small></span>`).join('')}${pill(e.r.situacao)}</summary>${op.modelo === 'resumo' ? `<div class="rel-det"><div class="sub">${h(e.r.motivo)}</div></div>` : detalhe(e)}</details>`).join('')}`;
}

/** ZIP sem compressão: [{ nome, dados: Uint8Array }] -> Blob */
export function zipar(arqs) {
  const tab = Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = tab[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const partes = [], central = []; let pos = 0, tam = 0;
  for (const { nome, dados } of arqs) {
    const nm = new TextEncoder().encode(nome), c = crc(dados), l = new DataView(new ArrayBuffer(30)), d = new DataView(new ArrayBuffer(46));
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true); l.setUint16(12, 33, true); l.setUint32(14, c, true); l.setUint32(18, dados.length, true); l.setUint32(22, dados.length, true); l.setUint16(26, nm.length, true);
    d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x800, true); d.setUint16(14, 33, true); d.setUint32(16, c, true); d.setUint32(20, dados.length, true); d.setUint32(24, dados.length, true); d.setUint16(28, nm.length, true); d.setUint32(42, pos, true);
    partes.push(l, nm, dados); central.push(d, nm); pos += 30 + nm.length + dados.length; tam += 46 + nm.length;
  }
  const f = new DataView(new ArrayBuffer(22)); f.setUint32(0, 0x06054b50, true); f.setUint16(8, arqs.length, true); f.setUint16(10, arqs.length, true); f.setUint32(12, tam, true); f.setUint32(16, pos, true);
  return new Blob([...partes, ...central, f], { type: 'application/zip' });
}

// A fonte do PDF só tem letras latinas: outros símbolos viram "?".
const latino = t => String(t).replace(/[^\u0000-\u00ff–—‘’“”•…€™]/g, '?');

export function gerarPdf(jsPDF, autoTable, dados, op = {}) {
  const { modelo = 'completo', soRetencao = false, tipo = '' } = op;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const emps = dados.empresas;
  const cor = c => doc.setTextColor(...c), fundo = c => doc.setFillColor(...c);
  const txt = (t, x, y, { s = 9, b = false, c = INK, a = 'left', w } = {}) => { doc.setFont('helvetica', b ? 'bold' : 'normal').setFontSize(s); cor(c); t = latino(t); if (w) { const l = doc.splitTextToSize(String(t), w)[0]; t = l.length < String(t).length ? l.replace(/.{1,2}$/, '...') : l; } doc.text(String(t), x, y, { align: a }); };
  const caixa = (x, y, w, h, c = [255, 255, 255], borda = LINE) => { fundo(c); doc.setDrawColor(...borda).setLineWidth(0.25).roundedRect(x, y, w, h, 2, 2, 'FD'); };
  const selo = (t, x, y, c, bg) => { doc.setFont('helvetica', 'bold').setFontSize(7.5); const w = doc.getTextWidth(t) + 5; fundo(bg); doc.roundedRect(x - w, y - 3.6, w, 5.2, 2.4, 2.4, 'F'); cor(c); doc.text(t, x - w / 2, y, { align: 'center' }); };
  const faixa = (titulo, sub, dir) => { fundo(NAVY); doc.rect(0, 0, L, 30, 'F'); fundo(GOLD); doc.rect(0, 30, L, 1.1, 'F');
    txt(titulo, M, 14, { s: 16, b: true, c: [255, 255, 255], w: U - 45 }); txt(sub, M, 21.5, { s: 9.5, c: [197, 208, 224], w: U - 45 });
    txt(dir, L - M, 14, { s: 13, b: true, c: [255, 255, 255], a: 'right' }); txt('competência', L - M, 20, { s: 8, c: [197, 208, 224], a: 'right' }); };
  const cartoes = (y, itens) => { const g = 4, w = (U - g * (itens.length - 1)) / itens.length; itens.forEach(([l, v, s, c], i) => { const x = M + i * (w + g); caixa(x, y, w, 21); fundo(c); doc.rect(x, y + 2, 1.1, 17, 'F');
    txt(l, x + 4, y + 5.8, { s: 7.5, c: MUTED, w: w - 6 }); txt(v, x + 4, y + 12.4, { s: w < 34 ? 10 : 12, b: true }); txt(s, x + 4, y + 17.4, { s: 7, c: MUTED, w: w - 6 }); }); return y + 21; };
  const titulo = (t, y, dir) => { txt(t, M, y, { s: 11, b: true, c: NAVY }); if (dir) txt(dir, L - M, y, { s: 8.5, c: MUTED, a: 'right' }); return y + 3; };
  const base = { theme: 'plain', margin: { left: M, right: M, top: 18, bottom: 16 }, rowPageBreak: 'avoid', styles: { font: 'helvetica', fontSize: 8, cellPadding: { top: 1.7, bottom: 1.7, left: 2, right: 2 }, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.15 } },
    headStyles: { fillColor: NAVY, textColor: 255, fontStyle: 'bold', fontSize: 7.5 }, footStyles: { fillColor: SOFT, textColor: INK, fontStyle: 'bold', lineWidth: { top: 0.4 }, lineColor: NAVY }, showFoot: 'lastPage' };
  const filtro = [soRetencao && 'só notas com retenção', tipo && 'só notas ' + tipo, dados.uf && 'estado ' + dados.uf].filter(Boolean).join(' · ');

  const T = totais(emps);
  let primeira = true;
  if (modelo !== 'individual') {
    primeira = false;
    faixa('Relatório de notas de serviço (NFS-e)', dados.escritorio, dados.competencia);
    txt(`Emitido em ${dados.emitido}${filtro ? ' · Filtro: ' + filtro : ''}`, M, 38, { s: 8, c: MUTED, w: U });
    let y = cartoes(42, [['Empresas', n(emps.length), `${emps.filter(e => e.r.situacao === 'ok').length} com tudo certo`, NAVY], ['Tomadas (entrada)', real(T.tv), plural(T.tq, 'nota', 'notas'), AZUL], ['Prestadas (saída)', real(T.pv), plural(T.pq, 'nota', 'notas'), VERDE], ['Imposto retido', real(T.tr + T.pr), 'tomados + prestados', GOLD]]);
    y += 6; caixa(M, y, U, 23, SOFT, SOFT); txt('Como ler', M + 4, y + 5.5, { s: 8.5, b: true, c: NAVY });
    [['Tomada', 'serviço que a empresa contratou (entrada).   Prestada: serviço que ela vendeu (saída).'], ['Retido', 'imposto que quem contratou desconta da nota e paga no lugar de quem prestou o serviço.'], ['Conferência', 'compara o que o Portal Nacional enviou com o que foi baixado. Canceladas não entram nos valores.']]
      .forEach(([k, v], i) => { txt(k + ':', M + 4, y + 10.6 + i * 4.6, { s: 8, b: true }); doc.setFont('helvetica', 'bold').setFontSize(8); txt(v, M + 4 + doc.getTextWidth(k + ':') + 1.5, y + 10.6 + i * 4.6, { s: 8, c: MUTED }); });
    y = titulo('Resumo por empresa', y + 31, plural(emps.length, 'empresa', 'empresas'));
    autoTable(doc, { ...base, styles: { ...base.styles, fontSize: 7.5, cellPadding: { top: 1.7, bottom: 1.7, left: 1.5, right: 1.5 } }, startY: y, head: [[{ content: 'Empresa' }, 'UF', { content: 'Tomadas', colSpan: 2, styles: { halign: 'center' } }, { content: 'Prestadas', colSpan: 2, styles: { halign: 'center' } }, { content: 'Retido tomados', styles: { halign: 'right' } }, { content: 'Retido prestados', styles: { halign: 'right' } }, { content: 'Conferência', styles: { halign: 'center' } }]],
      body: emps.map(e => [latino(`${e.codigo ? e.codigo + ' - ' : ''}${e.nome}\n${e.cnpj}`), e.uf || '—', n(e.r.t.qtd), real(e.r.t.valor), n(e.r.p.qtd), real(e.r.p.valor), real(e.r.t.retido), real(e.r.p.retido), SIT[e.r.situacao][0]]),
      foot: [['Total', '', n(T.tq), real(T.tv), n(T.pq), real(T.pv), real(T.tr), real(T.pr), '']],
      columnStyles: { 0: { cellWidth: 43 }, 1: { cellWidth: 8 }, 2: { halign: 'right', cellWidth: 9 }, 3: { halign: 'right', cellWidth: 25 }, 4: { halign: 'right', cellWidth: 9 }, 5: { halign: 'right', cellWidth: 25 }, 6: { halign: 'right', cellWidth: 22 }, 7: { halign: 'right', cellWidth: 22 }, 8: { halign: 'center', fontStyle: 'bold' } },
      didParseCell: c => { if (c.section === 'foot' && c.column.index > 1) c.cell.styles.halign = 'right'; if (c.section === 'body' && c.column.index === 8) { const s = SIT[emps[c.row.index].r.situacao]; c.cell.styles.textColor = s[1]; c.cell.styles.fillColor = s[2]; } } });
  }
  if (modelo !== 'resumo') for (const e of emps) {
    if (!primeira) doc.addPage(); primeira = false;
    const { t, p, recebidas, motivo, situacao } = e.r, inicio = doc.getNumberOfPages();
    faixa(e.nome, [e.codigo && 'Código ' + e.codigo, e.cnpj, e.uf].filter(Boolean).join('  ·  '), dados.competencia);
    if (filtro) txt('Filtro: ' + filtro, M, 37, { s: 8, c: MUTED });
    let y = cartoes(40, [['Tomadas (entrada)', real(t.valor), plural(t.qtd, 'nota', 'notas'), AZUL], ['Prestadas (saída)', real(p.valor), plural(p.qtd, 'nota', 'notas'), VERDE], ['Imposto retido', real(t.retido + p.retido), 'tomados + prestados', GOLD], ['Canceladas', n(t.canceladas + p.canceladas), 'fora dos valores', VERM]]) + 5;
    // Conferência
    const [st, c1, c2] = SIT[situacao]; caixa(M, y, U, 26); txt('Conferência', M + 4, y + 6.5, { s: 10, b: true, c: NAVY }); selo(st, L - M - 4, y + 6.3, c1, c2);
    [['Notas enviadas pelo Portal', n(recebidas)], ['XMLs baixados', n(e.baixadas)], ['Diferença', n(recebidas - e.baixadas)], ['Última busca no Portal', quando(e.concluida_em)]].forEach(([k, v], i) => { const x = M + 4 + i * (U - 8) / 4; txt(k, x, y + 12.5, { s: 7.5, c: MUTED }); txt(v, x, y + 17, { s: 9, b: true }); });
    txt(motivo, M + 4, y + 22.8, { s: 7.6, b: situacao !== 'ok', c: situacao === 'ok' ? MUTED : c1, w: U - 8 });
    y += 30;
    // Um quadro de retenções para cada lado, zerado quando não houver
    const lados = RET.filter(l => !tipo || l[1] === tipo), w2 = (U - 4 * (lados.length - 1)) / lados.length, alt = 25.5 + 5.6 * Math.max(...lados.map(l => linhasRet(e.r[l[0]]).length));
    lados.forEach(([k, , nome, nota], i) => { const x = M + i * (w2 + 4), lado = e.r[k], ls = linhasRet(lado), max = Math.max(1, ...ls.map(l => l[1])), wb = w2 - 66; caixa(x, y, w2, alt); txt(nome, x + 4, y + 6.5, { s: 10, b: true, c: NAVY });
      ls.forEach(([l, v], j) => { const yy = y + 13.5 + j * 5.6; txt(l, x + 4, yy, { s: 8, c: MUTED }); fundo(LINE); doc.roundedRect(x + 31, yy - 2.5, wb, 2.8, 1.4, 1.4, 'F'); if (v) { fundo(GOLD); doc.roundedRect(x + 31, yy - 2.5, Math.max(2.8, wb * v / max), 2.8, 1.4, 1.4, 'F'); } txt(real(v), x + w2 - 4, yy, { s: 8.5, b: !!v, c: v ? INK : MUTED, a: 'right' }); });
      const yt = y + alt - 8.5; doc.setDrawColor(...LINE).setLineWidth(0.25).line(x + 4, yt - 4, x + w2 - 4, yt - 4); txt('Total retido', x + 4, yt, { s: 8.5, b: true }); txt(real(lado.retido), x + w2 - 4, yt, { s: 9.5, b: true, a: 'right' });
      txt(`${plural(lado.comRet, 'nota', 'notas')}. ${nota}`, x + 4, y + alt - 3.5, { s: 7.2, c: MUTED, w: w2 - 6 }); });
    y += alt + 8;
    for (const [k, qual, nome, outro] of LADOS) {
      const lado = e.r[k];
      if (tipo && tipo !== qual) continue;
      if (y > 250) { doc.addPage(); y = 22; }
      y = titulo(nome, y, `${plural(lado.qtd, 'nota', 'notas')}${lado.canceladas ? ' · ' + plural(lado.canceladas, 'cancelada', 'canceladas') : ''}`);
      if (!lado.todas.length) { txt(soRetencao ? 'Nenhuma nota com retenção.' : 'Nenhuma nota nesta competência.', M, y + 4, { s: 8.5, c: MUTED }); y += 13; continue; }
      autoTable(doc, { ...base, startY: y, head: [['Número', 'Emissão', outro, ...['Valor', 'Retido', 'Líquido'].map(x => ({ content: x, styles: { halign: 'right' } }))]],
        body: lado.todas.map(x => [x.numero || '—', data(x.emissao), latino(x.parte || 'Não identificado') + (x.cancelada ? '\nCANCELADA' : (x.em_analise ? '\nCancelamento em análise' : '') + (ret(x) ? '\n' + tribs(x) : '')), real(x.valor), x.cancelada || !ret(x) ? '—' : real(ret(x)), x.cancelada ? '—' : real(liq(x))]),
        foot: [['Total', '', lado.canceladas ? 'sem as canceladas' : '', real(lado.valor), real(lado.retido), real(lado.liquido)]],
        columnStyles: { 0: { cellWidth: 18 }, 1: { cellWidth: 20 }, 3: { halign: 'right', cellWidth: 26 }, 4: { halign: 'right', cellWidth: 24 }, 5: { halign: 'right', cellWidth: 26 } },
        didParseCell: c => { if (c.section === 'foot') { if (c.column.index > 2) c.cell.styles.halign = 'right'; return; } if (c.section !== 'body') return; const x = lado.todas[c.row.index]; if (x.cancelada) c.cell.styles.textColor = VERM; else if (ret(x)) { c.cell.styles.fillColor = [253, 248, 232]; if (c.column.index === 4) c.cell.styles.fontStyle = 'bold'; } } });
      y = doc.lastAutoTable.finalY + 10;
    }
    // Páginas de continuação: nome da empresa no alto
    for (let i = inicio + 1; i <= doc.getNumberOfPages(); i++) { doc.setPage(i); fundo(NAVY); doc.rect(0, 0, L, 11, 'F'); fundo(GOLD); doc.rect(0, 11, L, 0.7, 'F'); txt(`${e.nome} (continuação)`, M, 7, { s: 9, b: true, c: [255, 255, 255], w: U - 30 }); txt(dados.competencia, L - M, 7, { s: 9, b: true, c: [255, 255, 255], a: 'right' }); }
    doc.setPage(doc.getNumberOfPages());
  }
  const tot = doc.getNumberOfPages();
  for (let i = 1; i <= tot; i++) { doc.setPage(i); doc.setDrawColor(...LINE).setLineWidth(0.25).line(M, 286, L - M, 286); txt(`${dados.escritorio} · NFS-e ${dados.competencia} · emitido em ${dados.emitido}${dados.rodape ? ' · ' + dados.rodape : ''}`, M, 290.5, { s: 7, c: MUTED, w: U - 25 }); txt(`Página ${i} de ${tot}`, L - M, 290.5, { s: 7, c: MUTED, a: 'right' }); }
  return doc;
}
function plural(x, um, varios) { return `${n(x)} ${x === 1 ? um : varios}`; }
