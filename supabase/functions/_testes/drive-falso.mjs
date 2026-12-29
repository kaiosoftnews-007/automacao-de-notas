// Google Drive de mentira, em memória, para os testes.
import { Buffer } from 'node:buffer';
const PASTA = 'application/vnd.google-apps.folder';
export function driveFalso() {
  const itens = new Map(); let seq = 0;
  const g = { envios: 0, revogacoes: 0, falhar: 0, revogado: false, escopo: null,
    pasta: (name, pai) => novo({ name, mimeType: PASTA, parents: [pai] }), arquivo: (name, pai, conteudo) => novo({ name, mimeType: 'application/zip', parents: [pai], conteudo }),
    filhos: (pai) => [...itens.values()].filter((x) => x.parents[0] === pai), ler: (id) => String(itens.get(id).conteudo), contar: () => [...itens.values()].filter((x) => x.mimeType === PASTA).length, buscar };
  function novo(x) { const id = `id${++seq}`; itens.set(id, { id, ...x }); return id; }
  const json = (d, status = 200, headers = {}) => Response.json(d, { status, headers });
  async function buscar(url, op = {}) {
    const u = new URL(url), m = op.method ?? 'GET';
    if (u.pathname === '/token') {
      if (op.body.get('grant_type') === 'refresh_token') return g.revogado ? json({ error: 'invalid_grant' }, 400) : json({ access_token: 'a' });
      return json({ access_token: 'a', refresh_token: 'r', scope: g.escopo ?? 'openid https://www.googleapis.com/auth/drive', id_token: `x.${Buffer.from('{"email":"conta@exemplo.com"}').toString('base64url')}.y` });
    }
    if (u.pathname === '/revoke') { g.revogacoes++; return json({}); }
    if (op.headers.authorization !== 'Bearer a') return json({}, 401);
    if (g.falhar) { g.falhar--; return json({}, 500); }
    if (u.pathname === '/drive/v3/files' && m === 'GET') {
      const c = u.searchParams.get('q'), pai = /'([^']+)' in parents/.exec(c)[1], soPasta = c.includes(`mimeType = '${PASTA}'`);
      return json({ files: g.filhos(pai).filter((x) => (x.mimeType === PASTA) === soPasta).map(({ conteudo: _, ...x }) => x) });
    }
    if (u.pathname === '/drive/v3/files') { const d = JSON.parse(op.body); return json({ id: novo(d) }); }
    if (u.searchParams.has('enviar')) { const x = itens.get(u.searchParams.get('enviar')); x.conteudo = Buffer.from(op.body); g.envios++; return json({ id: x.id }); }
    const id = m === 'PATCH' ? u.pathname.split('/').pop() : novo(JSON.parse(op.body));
    return json({}, 200, { location: `https://www.googleapis.com/upload/x?enviar=${id}` });
  }
  return g;
}
