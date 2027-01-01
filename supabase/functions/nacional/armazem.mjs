// Arquivos guardados no site (Supabase Storage, pasta privada notas-sefaz): lidos e apagados só pelo servidor.
const BALDE = 'notas-sefaz';

/** chaves: possíveis chaves de servidor do projeto (a antiga e a nova); usa a primeira que o Supabase aceitar. */
export function criarArmazem({ url, chaves, buscar = (...a) => fetch(...a) }) {
  let boa;
  async function pedir(caminho, init = {}) {
    for (const k of boa ? [boa] : chaves) {
      const r = await buscar(`${url}/storage/v1/${caminho}`, { ...init, headers: { ...init.headers, apikey: k, authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(60_000) });
      if (r.ok) { boa = k; return r; }
      const erro = await r.text();
      if (boa || !/jwt|jws|signature|unauthorized|api key/i.test(erro) && ![401, 403].includes(r.status)) throw Object.assign(new Error(`arquivo do site: ${r.status} ${erro.slice(0, 120)}`), { semArquivo: /not.?found/i.test(erro) });
    }
    throw new Error('o Supabase não aceitou a chave do servidor para ler os arquivos');
  }
  const json = { 'content-type': 'application/json' };
  return {
    baixar: async (caminho) => new Uint8Array(await (await pedir(`object/${BALDE}/${caminho}`)).arrayBuffer()),
    apagar: async (caminhos) => { await (await pedir(`object/${BALDE}`, { method: 'DELETE', headers: json, body: JSON.stringify({ prefixes: caminhos }) })).body?.cancel(); },
    conferir: async () => { await (await pedir(`object/list/${BALDE}`, { method: 'POST', headers: json, body: JSON.stringify({ prefix: '', limit: 1 }) })).body?.cancel(); },
  };
}
