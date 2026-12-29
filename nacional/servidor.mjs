// Serviço do Portal Nacional (NFS-e): atende o painel e roda a fila de buscas.
import { createServer } from 'node:http';
import { criarNfse } from './busca.mjs';
import { Recusa, criarCofre, exigir, mmaaaa, montarZip, pastaEmpresa, zipResposta } from './comum.mjs';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_CORPO = 600_000;

/** usuarioDoToken(token) -> id do usuário no Supabase, ou null. */
export function criarServidor({ q, tx, cofreChave, origens, usuarioDoToken, consultar }) {
  const nfse = criarNfse({ q, tx, exigir, ...criarCofre(cofreChave), montarZip, zipResposta, pastaEmpresa, mmaaaa,
    ...(consultar && { consultar }),
    moduloLiberado: async (office) => Boolean((await q('select 1 from public.escritorios where id = $1 and ativo', [office])).rows[0]) });
  const acoes = { painel: nfse.painel, documentos: nfse.documentos, configurar: nfse.configurar, empresa: nfse.empresa,
    buscar: nfse.enfileirar, arquivos: nfse.arquivos, xml: nfse.xml };

  async function corpo(req) {
    const partes = []; let total = 0;
    for await (const p of req) { total += p.length; exigir(total <= MAX_CORPO, 'Arquivo muito grande.', 413); partes.push(p); }
    let d;
    try { d = JSON.parse(Buffer.concat(partes).toString('utf8') || '{}'); } catch { d = null; }
    exigir(d && typeof d === 'object' && !Array.isArray(d), 'Pedido inválido.');
    return d;
  }

  // Mesma regra do painel (pode_ver): admin vê tudo; os outros, só o próprio escritório.
  async function autorizar(req, office) {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const id = token && await usuarioDoToken(token);
    exigir(id, 'Entre de novo no painel.', 401);
    exigir(UUID.test(office ?? ''), 'Escritório inválido.');
    const p = (await q('select papel, escritorio_id from public.perfis where user_id = $1', [id])).rows[0];
    exigir(p && (p.papel === 'admin' || p.escritorio_id === office), 'Sem permissão para este escritório.', 403);
  }

  const servidor = createServer(async (req, res) => {
    const origem = req.headers.origin;
    if (origens.includes(origem)) {
      res.setHeader('access-control-allow-origin', origem);
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('access-control-allow-methods', 'POST');
      res.setHeader('access-control-max-age', '600');
    }
    res.setHeader('vary', 'origin');
    const json = (status, dados) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(dados)); };
    try {
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
      if (req.url === '/saude') { await q('select 1 from nacional.acesso limit 1'); return json(200, { ok: true }); }
      const nome = /^\/api\/([a-z]+)$/.exec(req.url)?.[1];
      exigir(req.method === 'POST' && nome && Object.hasOwn(acoes, nome), 'Não encontrado.', 404);
      const d = await corpo(req);
      await autorizar(req, d.escritorio);
      const r = await acoes[nome](d.escritorio, d);
      if (!(r instanceof Response)) return json(200, r);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      if (!(e instanceof Recusa)) console.error('falha em', req.url, e.message);
      json(e instanceof Recusa ? e.status : 500, { erro: e instanceof Recusa ? e.message : 'Falha no serviço do Portal Nacional.' });
    }
  });
  return { servidor, executar: nfse.executar };
}
