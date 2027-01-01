// Pedidos do painel (/api/...) e disparo da fila (/fila).
import { criarNfse } from './busca.mjs';
import { criarDrive } from './drive.mjs';
import { Recusa, criarCofre, exigir, mmaaaa, montarZip, pastaEmpresa, zipResposta } from './comum.mjs';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_CORPO = 600_000;

/**
 * usuarioDoToken(token) -> id do usuário, ou null · chaves() -> { cofre, fila } · emSegundoPlano(promessa) · continuar() chama a fila de novo.
 */
export function criarAtendimento({ q, tx, chaves, origens, usuarioDoToken, emSegundoPlano, continuar, consultar, retorno, painel, buscarGoogle, armazem }) {
  let nfseP;
  const nfse = () => (nfseP ??= chaves().then(({ cofre }) => {
    const c = criarCofre(cofre);
    const drive = criarDrive({ q, armazem, exigir, ...c, chave: cofre, montarZip, retorno, painel, ...(buscarGoogle && { buscar: buscarGoogle }) });
    return { ...criarNfse({ q, tx, exigir, ...c, montarZip, zipResposta, pastaEmpresa, mmaaaa, aoTerminar: drive.aoTerminar, ...(consultar && { consultar }),
    moduloLiberado: async (office) => Boolean((await q('select 1 from public.escritorios where id = $1 and ativo', [office])).rows[0]) }),
      driveVoltar: drive.voltar, driveEnviar: drive.enviar, sefazEnviar: drive.enviarSefaz, sefazLimpar: drive.limparSefaz,
      drive: drive.situacao, drivecredencial: drive.salvarCredencial, driveconectar: drive.conectar, drivesalvar: drive.salvar, drivedesconectar: drive.desconectar, driveenviar: drive.enviarAgora };
  })
    .catch((e) => { nfseP = undefined; throw e; }));
  const ACOES = { painel: 'painel', documentos: 'documentos', configurar: 'configurar', empresa: 'empresa', acesso: 'acesso', buscar: 'enfileirar', arquivos: 'arquivos', arquivopc: 'arquivopc', xml: 'xml', relatorio: 'relatorio',
    ...Object.fromEntries(['drive', 'drivecredencial', 'driveconectar', 'drivesalvar', 'drivedesconectar', 'driveenviar'].map((x) => [x, x])) };

  // Um lote de empresas por chamada (a função tem limite de processamento); sobrando trabalho, chama a si mesma.
  // A trava deixa uma fila só rodando, mesmo que o banco e o painel disparem juntos.
  async function rodarFila() {
    const n = await nfse();
    const feitas = await tx(async (c) => {
      const { rows: [t] } = await c.query("select pg_try_advisory_xact_lock(hashtext('nacional_fila')) as ok");
      return t.ok ? await n.executar() + await n.driveEnviar() + await n.sefazEnviar() : 0;
    });
    if (!feitas) return;
    const { rows } = await q(`select 1 from nacional.empresas where ativa and proxima_busca <= now() + interval '5 seconds'
      union all select 1 from nacional.drive_fila f join nacional.empresas n on n.company_id = f.company_id join nacional.drive d on d.office_id = n.office_id and not d.reconectar where f.proxima <= now()
      union all select 1 from nacional.sefaz_fila f join public.empresas c on c.id = f.company_id join nacional.drive d on d.office_id = c.escritorio_id and not d.reconectar where f.proxima <= now() limit 1`);
    if (rows.length) { await new Promise((ok) => setTimeout(ok, 2500)); await continuar(); }
  }
  const dispararFila = () => emSegundoPlano(rodarFila().catch((e) => console.error('falha na fila:', e.message)));

  // Mesma regra do painel (pode_ver): admin vê tudo; os outros, só o próprio escritório.
  async function autorizar(req, office) {
    const token = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
    const id = token && await usuarioDoToken(token);
    exigir(id, 'Entre de novo no painel.', 401);
    exigir(UUID.test(office ?? ''), 'Escritório inválido.');
    const p = (await q('select papel, escritorio_id from public.perfis where user_id = $1', [id])).rows[0];
    exigir(p && (p.papel === 'admin' || p.escritorio_id === office), 'Sem permissão para este escritório.', 403);
    return { admin: p.papel === 'admin' };
  }

  async function tratar(req) {
    const caminho = new URL(req.url).pathname;
    if (req.method === 'GET' && caminho.endsWith('/saude')) {
      await chaves(); await q('select 1 from nacional.acesso limit 1');
      const site = await armazem.conferir().then(() => true, (e) => { console.error(e.message); return false; });   // guarda as notas da Sefaz
      return Response.json({ ok: true, arquivos: site });
    }
    if (req.method === 'GET' && caminho.endsWith('/google')) return await (await nfse()).driveVoltar(new URL(req.url));
    exigir(req.method === 'POST', 'Não encontrado.', 404);
    if (caminho.endsWith('/fila')) {
      exigir(req.headers.get('x-fila') === (await chaves()).fila, 'Sem permissão.', 403);
      dispararFila();
      return Response.json({ ok: true }, { status: 202 });
    }
    if (caminho.endsWith('/limpar')) {
      exigir(req.headers.get('x-fila') === (await chaves()).fila, 'Sem permissão.', 403);
      await (await nfse()).sefazLimpar();
      return Response.json({ ok: true });
    }
    const nome = /\/api\/([a-z]+)$/.exec(caminho)?.[1];
    exigir(nome && Object.hasOwn(ACOES, nome), 'Não encontrado.', 404);
    exigir(Number(req.headers.get('content-length') ?? 0) <= MAX_CORPO, 'Arquivo muito grande.', 413);
    const texto = await req.text();
    exigir(texto.length <= MAX_CORPO, 'Arquivo muito grande.', 413);
    let d;
    try { d = JSON.parse(texto || '{}'); } catch { d = null; }
    exigir(d && typeof d === 'object' && !Array.isArray(d), 'Pedido inválido.');
    const quem = await autorizar(req, d.escritorio);
    const r = await (await nfse())[ACOES[nome]](d.escritorio, d, quem);
    if (['buscar', 'driveenviar'].includes(nome) && (r.novos || r.sefaz)) dispararFila();
    return r instanceof Response ? r : Response.json(r);
  }

  return async function atender(req) {
    let r;
    try { r = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await tratar(req); }
    catch (e) {
      const recusa = e instanceof Recusa;
      if (!recusa) console.error('falha em', new URL(req.url).pathname, e.message);
      r = Response.json({ erro: recusa ? e.message : 'Falha no serviço do Portal Nacional.' }, { status: recusa ? e.status : 500 });
    }
    const h = new Headers(r.headers);
    h.set('vary', 'origin'); h.set('cache-control', 'no-store');
    const origem = req.headers.get('origin');
    if (origens.includes(origem)) {
      h.set('access-control-allow-origin', origem);
      h.set('access-control-allow-headers', 'authorization, content-type');
      h.set('access-control-allow-methods', 'POST');
      h.set('access-control-max-age', '600');
    }
    return new Response(r.body, { status: r.status, headers: h });
  };
}
