// Salva os ZIPs das notas (Portal Nacional e Sefaz) numa pasta deste computador: pasta mãe / empresa / NOTAS / MMAAAA.
// O navegador grava direto na pasta escolhida (Chrome ou Edge); não usa a extensão nem o organizador.
// Regra: usa as pastas que já existem, cria só as que faltam e nunca substitui arquivo.

// ---- nomes de pasta: mesma regra do Google Drive (supabase/functions/nacional/drive.mjs) ----
const normal = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const temCodigo = (nome, codigo) => { const c = normal(String(codigo ?? '').trim().replace(/^0+/, '')); return !!c && new RegExp(`^0*${c}(\\D|$)`).test(normal(nome)); };
/** Pasta da empresa entre as que existem: pelo código e depois pelo nome. */
export function acharPasta(nomes, { codigo, nome }) {
  const n = normal(nome);
  return (codigo && nomes.find(p => temCodigo(p, codigo)))
    || (n && nomes.find(p => { const x = normal(p); return x === n || x.endsWith(` ${n}`) || x.includes(n); })) || null;
}
export const nomePasta = e => (e.codigo ? `${String(e.codigo).trim()} - ${e.nome}` : String(e.nome ?? '')).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '') || 'empresa';
export const mesPasta = comp => comp.slice(5, 7) + comp.slice(0, 4);

// ---- pasta escolhida, lembrada neste navegador (uma por escritório) ----
export const suportado = () => typeof window.showDirectoryPicker === 'function';
const banco = (modo, usar) => new Promise((ok, erro) => {
  const a = indexedDB.open('notas-pasta-pc', 1);
  a.onupgradeneeded = () => a.result.createObjectStore('pastas');
  a.onerror = () => erro(a.error);
  a.onsuccess = () => {
    const t = a.result.transaction('pastas', modo), r = usar(t.objectStore('pastas'));
    t.oncomplete = () => { a.result.close(); ok(r.result); };
    t.onerror = t.onabort = () => { a.result.close(); erro(t.error); };
  };
});
export const lembrada = esc => banco('readonly', s => s.get(esc)).catch(() => null);
/** Abre a janela de escolher pasta. Devolve null se a pessoa cancelar. */
export async function escolher(esc) {
  let p;
  try { p = await window.showDirectoryPicker({ id: 'notas-nfse', mode: 'readwrite' }); }
  catch (e) { if (e?.name === 'AbortError') return null; throw new Error('O navegador não abriu a janela de escolher pasta neste computador.'); }
  await banco('readwrite', s => s.put(p, esc)).catch(() => { throw new Error('O navegador não conseguiu lembrar a pasta. Use uma janela normal, não a anônima.'); });
  return p;
}
export async function permitir(pasta) {
  const m = { mode: 'readwrite' };
  return await pasta.queryPermission(m) === 'granted' || await pasta.requestPermission(m) === 'granted';
}

export function motivo(e) {
  return { NotAllowedError: 'Sem permissão para gravar nesta pasta.', NotFoundError: 'A pasta não foi encontrada. Ela foi movida, apagada ou a unidade está desligada.',
    NoModificationAllowedError: 'O arquivo ou a pasta está em uso ou bloqueado.', QuotaExceededError: 'Sem espaço no disco.' }[e?.name] || e?.message || 'Falha ao gravar.';
}

// ---- gravação ----
async function nomes(dir, tipo) { const l = []; for await (const [nome, x] of dir.entries()) if (x.kind === tipo) l.push(nome); return l.sort((a, b) => a.localeCompare(b, 'pt-BR')); }
async function abrirOuCriar(pai, nome) {
  const existe = (await nomes(pai, 'directory')).find(x => x.trim().toUpperCase() === nome.toUpperCase());
  return pai.getDirectoryHandle(existe ?? nome, { create: !existe });
}
const iguais = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// Conteúdo do ZIP (nome, tamanho e CRC de cada arquivo): a Sefaz gera um ZIP novo a cada pedido, mesmo com as mesmas notas.
export function conteudoZip(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let f = b.length - 22; while (f >= 0 && v.getUint32(f, true) !== 0x06054b50) f--;
  if (f < 0) return null;
  const n = v.getUint16(f + 10, true), l = []; let o = v.getUint32(f + 16, true);
  for (let i = 0; i < n; i++) {
    if (o + 46 > b.length || v.getUint32(o, true) !== 0x02014b50) return null;
    const t = v.getUint16(o + 28, true);
    l.push([new TextDecoder().decode(b.subarray(o + 46, o + 46 + t)), v.getUint32(o + 24, true), v.getUint32(o + 16, true)].join('|'));
    o += 46 + t + v.getUint16(o + 30, true) + v.getUint16(o + 32, true);
  }
  return l.sort().join('\n');
}
const mesmoZip = (a, b) => { if (a.length === b.length && iguais(a, b)) return true; const x = conteudoZip(a); return !!x && x === conteudoZip(b); };
/** Grava sem substituir: conteúdo igual não repete; diferente vira "nome (2).zip". Devolve true se gravou. */
export async function gravarSemSubstituir(dir, base, dados) {
  const tem = new Map((await nomes(dir, 'file')).map(x => [x.toUpperCase(), x]));
  let nome = `${base}.zip`;
  for (let k = 2; tem.has(nome.toUpperCase()); k++) {
    const f = await (await dir.getFileHandle(tem.get(nome.toUpperCase()))).getFile();
    if (mesmoZip(new Uint8Array(await f.arrayBuffer()), dados)) return false;
    nome = `${base} (${k}).zip`;
  }
  const arq = await dir.getFileHandle(nome, { create: true });
  let w;
  try { w = await arq.createWritable(); await w.write(dados); await w.close(); }
  catch (e) { await w?.abort?.().catch(() => {}); await dir.removeEntry(nome).catch(() => {}); throw e; }   // não deixa arquivo vazio
  return true;
}

/** empresas: [{ codigo, nome, zips: [[tipo, título]] }]. baixar(empresa, tipo) -> Uint8Array. aoAndar(andamento) a cada empresa. */
export async function salvarTudo(mae, empresas, comp, baixar, aoAndar) {
  const r = { total: empresas.length, feitas: 0, salvos: 0, iguais: 0, erros: [] }, mes = mesPasta(comp);
  const pastas = await nomes(mae, 'directory');   // pasta mãe fora do ar: para aqui, com o motivo
  aoAndar(r);
  for (const e of empresas) {
    try {
      const zips = [];
      for (const [tipo, titulo] of e.zips) {
        zips.push([titulo, await baixar(e, tipo)]);   // baixa antes de criar pasta: se falhar, não deixa pasta vazia
      }
      let nome = acharPasta(pastas, e);
      const existe = !!nome;
      nome ??= nomePasta(e);
      const emp = await mae.getDirectoryHandle(nome, { create: !existe });
      if (!existe) pastas.push(nome);
      const dir = await abrirOuCriar(await abrirOuCriar(emp, 'NOTAS'), mes);
      for (const [titulo, dados] of zips) await gravarSemSubstituir(dir, `${titulo}_${mes}`, dados) ? r.salvos++ : r.iguais++;
    } catch (x) { r.erros.push({ nome: e.nome, motivo: motivo(x) }); }
    r.feitas++; aoAndar(r);
  }
  return r;
}
