// Google Drive do escritório: conexão (OAuth) e envio dos ZIPs para pasta mãe / empresa / NOTAS / MMAAAA.
// Regra: usa as pastas que já existem, cria só as que faltam e nunca mexe em arquivo que não foi o painel que salvou.
import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ESCOPO = 'https://www.googleapis.com/auth/drive';
const API = 'https://www.googleapis.com/drive/v3/files';
const ENVIO = 'https://www.googleapis.com/upload/drive/v3/files';
const PASTA = 'application/vnd.google-apps.folder', ATALHO = 'application/vnd.google-apps.shortcut';
const ORIGEM = 'automacao-notas-nfse';
const ESPERAS = [2, 10, 30, 60, 180];
const TIPOS = [['tomadas', 'Tomadas'], ['prestadas', 'Prestadas'], ['cancelamentos', 'Cancelamentos']];
const COMP = /^20\d\d-(0[1-9]|1[0-2])$/;

class ErroDrive extends Error { constructor(msg, reconectar = false) { super(msg); this.reconectar = reconectar; } }

// ---- nomes de pasta: mesma regra do organizador da Sefaz (organizador/organizar.ps1) ----
export const normal = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const limpo = (t) => String(t ?? '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
const semZeros = (c) => normal(String(c ?? '').trim().replace(/^0+/, ''));
const temCodigo = (nome, codigo) => { const c = semZeros(codigo); return !!c && new RegExp(`^0*${c}(\\D|$)`).test(normal(nome)); };
/** Pasta da empresa entre as que existem: pelo código e depois pelo nome. */
export function acharEmpresa(pastas, { codigo, nome }) {
  const n = normal(nome);
  return (codigo && pastas.find((p) => temCodigo(p.name, codigo)))
    || (n && pastas.find((p) => { const x = normal(p.name); return x === n || x.endsWith(` ${n}`) || x.includes(n); })) || null;
}
/** "G:\Meu Drive\CLIENTES\NILZA" ou "CLIENTES / NILZA" -> ['CLIENTES','NILZA']. Caminho de disco fora do Drive -> null. */
export function partesDoDrive(caminho, livre = false) {
  const t = String(caminho ?? '').trim();
  const m = /^[A-Za-z]:[\\/]+(?:Meu Drive|My Drive)(?:[\\/]+(.*))?$/i.exec(t);
  if (!m && (!livre || /^[A-Za-z]:/.test(t) || /^\\\\/.test(t))) return null;
  const p = (m ? m[1] ?? '' : t.replace(/^[\\/]*\s*(?:Meu Drive|My Drive)\s*(?=[\\/]|$)/i, '')).split(/[\\/]+/).map((x) => x.trim()).filter(Boolean);
  return p.length ? p : null;
}

export function criarDrive({ q, armazem, exigir, cifrar, decifrar, chave, montarZip, retorno, painel, buscar = (...a) => fetch(...a) }) {
  // ---------- conexão ----------
  const credencial = async () => {
    const { rows: [g] } = await q('select client_id, segredo_cifrado from nacional.google');
    const segredo = g && decifrar(g.segredo_cifrado);
    return segredo ? { id: g.client_id, segredo } : null;
  };
  const assinar = (t) => createHmac('sha256', `drive:${chave}`).update(t).digest('base64url');

  async function situacao(office, _d, { admin }) {
    const [{ rows: [r] }, cred] = await Promise.all([q(`select d.*, (select count(*)::int from nacional.drive_fila f join nacional.empresas n on n.company_id = f.company_id where n.office_id = $1) as pendentes,
      (select count(*)::int from nacional.sefaz_fila f join public.empresas c on c.id = f.company_id where c.escritorio_id = $1) as sefaz_pendentes,
      (select f.erro from nacional.sefaz_fila f join public.empresas c on c.id = f.company_id where c.escritorio_id = $1 and f.erro is not null order by f.proxima desc limit 1) as sefaz_erro,
      (select f.erro from nacional.drive_fila f join nacional.empresas n on n.company_id = f.company_id where n.office_id = $1 and f.erro is not null order by f.proxima desc limit 1) as erro_fila
      from (select $1::uuid as id) o left join nacional.drive d on d.office_id = o.id`, [office]), credencial()]);
    return { credencial: Boolean(cred), admin, ...(admin && { retorno, client_id: cred?.id ?? null }), conectado: Boolean(r.refresh_cifrado), reconectar: Boolean(r.reconectar),
      email: r.email, ativo: Boolean(r.ativo), pasta: r.pasta ?? '', ultimo_envio: r.ultimo_envio, erro: r.ultimo_erro ?? r.erro_fila, pendentes: r.pendentes, sefaz_pendentes: r.sefaz_pendentes, sefaz_erro: r.sefaz_erro };
  }

  async function salvarCredencial(_office, d, { admin }) {
    exigir(admin, 'Só o administrador cadastra a credencial do Google.', 403);
    const id = String(d.client_id ?? '').trim(), segredo = String(d.client_secret ?? '').trim();
    exigir(/^[\w.-]{10,200}\.apps\.googleusercontent\.com$/.test(id), 'ID do cliente inválido. Ele termina com .apps.googleusercontent.com.');
    exigir(/^[\w-]{10,200}$/.test(segredo), 'Chave secreta inválida.');
    await q(`insert into nacional.google (client_id, segredo_cifrado) values ($1, $2)
      on conflict (id) do update set client_id = excluded.client_id, segredo_cifrado = excluded.segredo_cifrado, atualizada_em = now()`, [id, cifrar(segredo)]);
    return { ok: true };
  }

  async function conectar(office) {
    const c = await credencial();
    exigir(c, 'Falta a credencial do Google.');
    const base = Buffer.from(JSON.stringify({ o: office, v: Date.now() + 15 * 60_000, n: randomBytes(8).toString('hex') })).toString('base64url');
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.search = new URLSearchParams({ client_id: c.id, redirect_uri: retorno, response_type: 'code', scope: `openid email ${ESCOPO}`,
      access_type: 'offline', prompt: 'consent select_account', state: `${base}.${assinar(base)}` }).toString();
    return { url: u.toString() };
  }

  /** Volta do Google: guarda a autorização e devolve a pessoa para o painel. */
  async function voltar(url) {
    const [base, ass] = (url.searchParams.get('state') ?? '').split('.');
    const certa = Buffer.from(assinar(base ?? '')), veio = Buffer.from(ass ?? '');
    let office = '';
    const ir = (r) => new Response(null, { status: 302, headers: { location: `${painel}/#/importacao?fonte=portal&aba=config${office ? `&esc=${office}` : ''}&drive=${r}` } });
    if (certa.length !== veio.length || !timingSafeEqual(certa, veio)) return ir('expirou');
    const estado = JSON.parse(Buffer.from(base, 'base64url').toString());
    office = estado.o;
    if (estado.v < Date.now()) return ir('expirou');
    const code = url.searchParams.get('code');
    if (!code) return ir('recusado');
    const c = await credencial();
    if (!c) return ir('credencial');
    const r = await buscar('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ code, client_id: c.id, client_secret: c.segredo, redirect_uri: retorno, grant_type: 'authorization_code' }) });
    const t = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('Google recusou a conexão:', t.error); return ir(['invalid_client', 'unauthorized_client', 'redirect_uri_mismatch'].includes(t.error) ? 'credencial' : 'falhou'); }
    if (!String(t.scope ?? '').split(' ').includes(ESCOPO)) return ir('permissao');
    if (!t.refresh_token) return ir('falhou');
    let email = null;
    try { email = JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url').toString()).email ?? null; } catch { /* só para mostrar na tela */ }
    await q(`insert into nacional.drive (office_id, email, refresh_cifrado) values ($1, $2, $3)
      on conflict (office_id) do update set email = excluded.email, refresh_cifrado = excluded.refresh_cifrado, reconectar = false, ultimo_erro = null`, [office, email, cifrar(t.refresh_token)]);
    await q('update nacional.drive_fila f set proxima = now() from nacional.empresas n where n.company_id = f.company_id and n.office_id = $1', [office]);
    return ir('ok');
  }

  async function desconectar(office) {
    const { rows: [d] } = await q('delete from nacional.drive where office_id = $1 returning email, refresh_cifrado', [office]);
    await q('delete from nacional.drive_fila f using nacional.empresas n where n.company_id = f.company_id and n.office_id = $1', [office]);
    await q('delete from nacional.sefaz_fila f using public.empresas c where c.id = f.company_id and c.escritorio_id = $1', [office]);
    // A autorização no Google é por conta: só cancela lá se nenhum outro escritório usa a mesma.
    const outro = d && (await q('select 1 from nacional.drive where email is not distinct from $1 limit 1', [d.email])).rows.length;
    const refresh = d && !outro && decifrar(d.refresh_cifrado);
    if (refresh) await buscar('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: refresh }), signal: AbortSignal.timeout(10_000) }).then((r) => r.body?.cancel()).catch(() => {});
    return { ok: true };
  }

  // ---------- Drive ----------
  /** Sessão de um escritório: guarda o acesso e as listas de pastas durante o envio. */
  async function abrir(office) {
    const [{ rows: [d] }, c] = await Promise.all([q('select refresh_cifrado, pasta from nacional.drive where office_id = $1', [office]), credencial()]);
    const refresh = d && decifrar(d.refresh_cifrado);
    if (!refresh || !c) throw new ErroDrive('Conecte o Google Drive deste escritório.', true);
    const r = await buscar('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ refresh_token: refresh, client_id: c.id, client_secret: c.segredo, grant_type: 'refresh_token' }) });
    const t = await r.json().catch(() => ({}));
    if (!r.ok) throw t.error === 'invalid_grant' ? new ErroDrive('O Google encerrou a autorização. Conecte a conta de novo.', true) : new ErroDrive('O Google não liberou o acesso agora.');
    const listas = new Map();
    async function pedir(url, op = {}) {
      const u = new URL(url); u.searchParams.set('supportsAllDrives', 'true');
      const x = await buscar(u, { ...op, headers: { authorization: `Bearer ${t.access_token}`, ...op.headers }, signal: AbortSignal.timeout(60_000) });
      if (x.ok) return x;
      const motivo = (await x.json().catch(() => null))?.error?.errors?.[0]?.reason;
      if (motivo === 'storageQuotaExceeded') throw new ErroDrive('O Google Drive desta conta está sem espaço.');
      if (motivo === 'accessNotConfigured') throw new ErroDrive('Ative a API do Google Drive no projeto da credencial.');
      throw Object.assign(new ErroDrive(`O Google Drive recusou o pedido (${x.status}${motivo ? ` ${motivo}` : ''}).`), { status: x.status });
    }
    async function listar(pai, filtro, campos) {
      const itens = []; let pagina;
      do {
        const u = new URL(API);
        u.search = new URLSearchParams({ q: `'${pai}' in parents and trashed = false and ${filtro}`, fields: `nextPageToken,files(${campos})`, pageSize: '1000', includeItemsFromAllDrives: 'true', ...(pagina && { pageToken: pagina }) }).toString();
        const j = await (await pedir(u)).json();
        itens.push(...j.files); pagina = j.nextPageToken;
      } while (pagina);
      return itens;
    }
    const s = {
      pasta: d.pasta, pedir, listar,
      /** Pastas dentro de "pai", em ordem alfabética. Atalho para pasta vale como pasta. */
      async pastas(pai) {
        if (!listas.has(pai)) {
          const l = await listar(pai, `(mimeType = '${PASTA}' or mimeType = '${ATALHO}')`, 'id,name,mimeType,shortcutDetails');
          listas.set(pai, l.map((p) => p.mimeType === ATALHO ? { id: p.shortcutDetails?.targetId, name: p.name, ok: p.shortcutDetails?.targetMimeType === PASTA } : { id: p.id, name: p.name, ok: true })
            .filter((p) => p.ok && p.id).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')));
        }
        return listas.get(pai);
      },
      async criar(pai, name) {
        const p = await (await pedir(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: PASTA, parents: [pai] }) })).json();
        (await s.pastas(pai)).push({ id: p.id, name });
        return { id: p.id, name };
      },
      async acharOuCriar(pai, name) { const n = name.toUpperCase(); return (await s.pastas(pai)).find((p) => p.name.trim().toUpperCase() === n) ?? s.criar(pai, name); },
      /** Pasta mãe: precisa existir (evita criar tudo na conta errada). */
      async mae(partes) {
        let atual = { id: 'root', name: '' };
        for (const parte of partes) {
          const n = parte.toUpperCase();
          atual = (await s.pastas(atual.id)).find((p) => p.name.trim().toUpperCase() === n);
          if (!atual) throw new ErroDrive(`Não achei a pasta "${partes.join(' / ')}" no Meu Drive da conta conectada.`);
        }
        return atual;
      },
    };
    return s;
  }

  async function salvar(office, d) {
    exigir(typeof d.ativo === 'boolean' && typeof d.pasta === 'string' && d.pasta.length <= 400, 'Configuração inválida.');
    const partes = partesDoDrive(d.pasta, true);
    exigir(partes || !d.pasta.trim(), 'Informe uma pasta do Meu Drive, como CLIENTES / NILZA. Pasta do disco C: não serve aqui.');
    const pasta = partes?.join(' / ') ?? '';
    if (partes) try { await (await abrir(office)).mae(partes); } catch (e) { exigir(!(e instanceof ErroDrive), e.message); throw e; }
    const r = await q('update nacional.drive set ativo = $2, pasta = $3, ultimo_erro = null where office_id = $1', [office, d.ativo, pasta]);
    exigir(r.rowCount, 'Conecte o Google Drive antes.');
    if (!d.ativo) await q('delete from nacional.sefaz_fila f using public.empresas c where c.id = f.company_id and c.escritorio_id = $1', [office]);
    else await enfileirarSefaz(office);
    if (!d.ativo) await q('delete from nacional.drive_fila f using nacional.empresas n where n.company_id = f.company_id and n.office_id = $1', [office]);
    else await q('update nacional.drive_fila f set proxima = now(), tentativas = 0 from nacional.empresas n where n.company_id = f.company_id and n.office_id = $1', [office]);
    return { ok: true, pasta };
  }

  // ZIPs da Sefaz que estão no site e ainda não foram para o Drive.
  const enfileirarSefaz = (office, comp = null) => q(`insert into nacional.sefaz_fila (company_id, competence, tipo)
    select distinct d.empresa_id, to_char(d.competencia, 'YYYY-MM'), p from public.downloads d cross join unnest(coalesce(d.partes, array[d.tipo])) as p
    where d.escritorio_id = $1 and d.guardado_em > now() - interval '30 days' and d.drive_em is null and ($2::date is null or $2 = d.competencia)
    on conflict (company_id, competence, tipo) do update set proxima = now(), tentativas = 0, erro = null`, [office, comp && `${comp}-01`]);
  const enfileirarSql = (filtro) => `insert into nacional.drive_fila (company_id, competence)
    select distinct x.company_id, x.competence from nacional.documentos x join nacional.empresas n on n.company_id = x.company_id and n.cnpj = x.cnpj
    where not x.evento and (x.tomada or x.prestada) and ${filtro}
    on conflict (company_id, competence) do update set proxima = now(), tentativas = 0, erro = null`;

  async function enviarAgora(office, d) {
    exigir(COMP.test(d.competencia ?? ''), 'Competência inválida.');
    exigir((await q('select 1 from nacional.drive where office_id = $1 and not reconectar', [office])).rows.length, 'Conecte o Google Drive antes.');
    const portal = (await q(enfileirarSql('n.office_id = $1 and n.ativa and x.competence = $2'), [office, d.competencia])).rowCount;
    return { novos: portal, sefaz: (await enfileirarSefaz(office, d.competencia)).rowCount };
  }

  /** Chamado quando a busca de uma empresa termina. */
  const aoTerminar = (c, empresa, office, comps) => c.query(enfileirarSql(`n.company_id = $1 and x.competence = any($2)
    and exists (select 1 from nacional.drive d where d.office_id = $3 and d.ativo and not d.reconectar)`), [empresa, comps, office]);

  // ---------- envio ----------
  const mmaaaa = (c) => `${c.slice(5)}${c.slice(0, 4)}`;
  /** Pasta mãe / empresa / NOTAS / MMAAAA: usa as que existem e cria as que faltam. */
  async function pastaDoMes(s, partes, f) {
    const mae = await s.mae(partes), folha = partes.at(-1);
    const jaEhEmpresa = f.codigo && temCodigo(folha, f.codigo) || normal(folha) === normal(f.nome);
    const emp = jaEhEmpresa ? mae : acharEmpresa(await s.pastas(mae.id), f) ?? await s.criar(mae.id, limpo(f.codigo ? `${f.codigo.trim()} - ${f.nome}` : f.nome));
    return s.acharOuCriar((await s.acharOuCriar(emp.id, 'NOTAS')).id, mmaaaa(f.competence));
  }
  /** Salva um ZIP. Só atualiza arquivo que o painel salvou; os outros (Sefaz, manuais) ficam como estão. Devolve null se já estava igual. */
  async function subir(s, destino, naPasta, { tipo, titulo, mes, empresa, salvo, assinatura, zip: gerar }) {
    const meu = naPasta.find((x) => x.id === salvo?.file_id) ?? naPasta.find((x) => x.appProperties?.origem === ORIGEM && x.appProperties?.tipo === tipo && x.appProperties?.empresa === empresa);
    if (meu && salvo?.assinatura === assinatura) return null;
    let nome = `${titulo}_${mes}.zip`;
    if (!meu) for (let k = 2; naPasta.some((x) => x.name.toUpperCase() === nome.toUpperCase()); k++) nome = `${titulo}_${mes} (${k}).zip`;
    const zip = gerar();
    const ini = await s.pedir(`${ENVIO}${meu ? `/${meu.id}` : ''}?uploadType=resumable&fields=id`, { method: meu ? 'PATCH' : 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/zip', 'x-upload-content-length': String(zip.length) },
      body: JSON.stringify(meu ? {} : { name: nome, parents: [destino.id], mimeType: 'application/zip', appProperties: { origem: ORIGEM, tipo, empresa } }) });
    await ini.body?.cancel();
    const local = ini.headers.get('location');
    if (!local || new URL(local).hostname !== 'www.googleapis.com') throw new ErroDrive('O Google Drive não aceitou o envio.');
    return (await (await s.pedir(local, { method: 'PUT', headers: { 'content-type': 'application/zip' }, body: zip })).json()).id;
  }
  async function enviarEmpresa(s, f) {
    const { rows } = await q(`select x.chave, x.xml, x.tomada, x.prestada, ev.xml as cancelamento from nacional.documentos x
      left join lateral (select e.xml from nacional.documentos e where e.company_id = x.company_id and e.cnpj = x.cnpj and e.chave = x.chave
        and e.evento and nacional.eh_cancelamento(e.chave, e.xml) order by e.nsu desc limit 1) ev on true
      where x.company_id = $1 and x.cnpj = $2 and x.competence = $3 and not x.evento and (x.tomada or x.prestada) order by x.chave`, [f.company_id, f.cnpj, f.competence]);
    if (!rows.length) return;
    // Pasta mãe: a do cadastro da empresa (se for do Drive), depois a da rotina do Portal, depois a da rotina da Sefaz.
    const partes = partesDoDrive(f.pasta) ?? partesDoDrive(s.pasta, true) ?? partesDoDrive(f.pasta_rotina);
    if (!partes) throw new ErroDrive('Informe a pasta mãe no Drive.');
    const mes = mmaaaa(f.competence), destino = await pastaDoMes(s, partes, f);

    const salvos = new Map((await q('select tipo, file_id, assinatura from nacional.drive_arquivos where company_id = $1 and cnpj = $2 and competence = $3', [f.company_id, f.cnpj, f.competence])).rows.map((x) => [x.tipo, x]));
    let naPasta;
    for (const [tipo, titulo] of TIPOS) {
      const itens = rows.filter((x) => tipo === 'tomadas' ? x.tomada : tipo === 'prestadas' ? x.prestada : x.cancelamento)
        .map((x) => tipo === 'cancelamentos' ? { caminho: `${x.chave}-cancelamento.xml`, dados: x.cancelamento } : { caminho: `${x.chave}.xml`, dados: x.xml });
      if (!itens.length) continue;
      const assinatura = createHash('sha256').update(destino.id).update(itens.map((x) => x.caminho).join()).digest('hex');
      naPasta ??= await s.listar(destino.id, `mimeType != '${PASTA}'`, 'id,name,appProperties');
      const id = await subir(s, destino, naPasta, { tipo, titulo, mes, empresa: f.company_id, salvo: salvos.get(tipo), assinatura, zip: () => montarZip(itens) });
      if (!id) continue;
      await q(`insert into nacional.drive_arquivos (company_id, cnpj, competence, tipo, file_id, assinatura) values ($1, $2, $3, $4, $5, $6)
        on conflict (company_id, cnpj, competence, tipo) do update set file_id = excluded.file_id, assinatura = excluded.assinatura, enviado_em = now()`, [f.company_id, f.cnpj, f.competence, tipo, id, assinatura]);
    }
  }

  async function pedirReconexao(office, msg, sessoes) {
    sessoes.delete(office);
    const r = await q('update nacional.drive set reconectar = true, ultimo_erro = $2 where office_id = $1 and not reconectar', [office, msg]);
    if (r.rowCount) await q(`insert into public.alertas (escritorio_id, tipo, titulo, detalhe, acao) values ($1, 'erro', 'Google Drive desconectado', $2, 'google_drive')`, [office, msg]);
  }

  /** ZIPs da Sefaz guardados no site: mesma regra de pastas, um arquivo por tipo (Entrada, Saida; no DF, Saida_NFE e Saida_NFCE).
   *  Salvou no Drive: sai do site na hora (pedido do Kaio). Se o envio falhar, fica no site e tenta de novo. */
  const TITULO_SEFAZ = { entrada: 'Entrada', saida: 'Saida', saida_nfe: 'Saida_NFE', saida_nfce: 'Saida_NFCE' };
  async function enviarSefaz() {
    const { rows } = await q(`select f.company_id, f.competence, f.tipo, f.tentativas, f.proxima::text as vez, c.escritorio_id as office_id, c.codigo, c.razao_social as nome, c.pasta, r.pasta_destino as pasta_rotina, a.file_id, a.assinatura
      from nacional.sefaz_fila f join public.empresas c on c.id = f.company_id
      join nacional.drive d on d.office_id = c.escritorio_id and not d.reconectar
      left join public.rotinas r on r.escritorio_id = c.escritorio_id
      left join nacional.sefaz_arquivos a on a.company_id = f.company_id and a.competence = f.competence and a.tipo = f.tipo
      where f.proxima <= now() order by f.proxima, c.escritorio_id, f.company_id limit 3`);
    const sessoes = new Map(), lado = (f) => f.tipo.startsWith('saida') ? 'saida' : 'entrada';
    const marcar = (f, campos, ...extra) => q(`update public.downloads set ${campos} where id = (select id from public.downloads where empresa_id = $1 and competencia = $2::date and tipo = $3 and guardado_em is not null order by guardado_em desc limit 1)`, [f.company_id, `${f.competence}-01`, lado(f), ...extra]);
    const versao = async (caminho) => (await q("select updated_at::text as v from storage.objects where bucket_id = 'notas-sefaz' and name = $1", [caminho])).rows[0]?.v;
    for (const f of rows) {
      try {
        if (!sessoes.has(f.office_id)) sessoes.set(f.office_id, await abrir(f.office_id));
        const s = sessoes.get(f.office_id);
        const partes = partesDoDrive(f.pasta) ?? partesDoDrive(f.pasta_rotina) ?? partesDoDrive(s.pasta, true);
        if (!partes) throw new ErroDrive('Informe a pasta mãe no Drive.');
        const caminho = `${f.office_id}/${f.competence}/${f.company_id}/${f.tipo}.zip`, antes = await versao(caminho);
        const zip = Buffer.from(await armazem.baixar(caminho));
        const destino = await pastaDoMes(s, partes, f), naPasta = await s.listar(destino.id, `mimeType != '${PASTA}'`, 'id,name,appProperties');
        const assinatura = createHash('sha256').update(destino.id).update(zip).digest('hex');
        const id = await subir(s, destino, naPasta, { tipo: f.tipo, titulo: TITULO_SEFAZ[f.tipo], mes: mmaaaa(f.competence), empresa: f.company_id, salvo: f.file_id && f, assinatura, zip: () => zip });
        if (id) await q(`insert into nacional.sefaz_arquivos (company_id, competence, tipo, file_id, assinatura) values ($1, $2, $3, $4, $5)
          on conflict (company_id, competence, tipo) do update set file_id = excluded.file_id, assinatura = excluded.assinatura, enviado_em = now()`, [f.company_id, f.competence, f.tipo, id, assinatura]);
        // Se chegou um ZIP mais novo enquanto este subia, a fila e o arquivo novos ficam para a próxima volta.
        const igual = antes && antes === await versao(caminho);
        const saiu = await q('delete from nacional.sefaz_fila where company_id = $1 and competence = $2 and tipo = $3 and proxima = $4::timestamptz', [f.company_id, f.competence, f.tipo, f.vez]);
        const falta = await q('select 1 from nacional.sefaz_fila where company_id = $1 and competence = $2 and tipo like $3', [f.company_id, f.competence, `${lado(f)}%`]);
        if (!falta.rows.length) await marcar(f, 'drive_em = now(), drive_erro = null');
        if (igual && saiu.rowCount) await armazem.apagar([caminho]).catch((e) => console.warn('ZIP já no Drive, mas não saiu do site:', e.message));   // a limpeza de 30 dias tira
        await q('update nacional.drive set ultimo_envio = now(), ultimo_erro = null where office_id = $1', [f.office_id]);
      } catch (e) {
        if (e.semArquivo) { await q('delete from nacional.sefaz_fila where company_id = $1 and competence = $2 and tipo = $3', [f.company_id, f.competence, f.tipo]); continue; }   // já foi apagado do site
        if (!(e instanceof ErroDrive)) console.error('falha no envio da Sefaz ao Drive:', e.message);
        const msg = e instanceof ErroDrive ? e.message : 'Falha de conexão ao enviar para o Google Drive.';
        await q('update nacional.sefaz_fila set proxima = now() + make_interval(mins => $4::int), tentativas = least(tentativas + 1, 100), erro = $5 where company_id = $1 and competence = $2 and tipo = $3',
          [f.company_id, f.competence, f.tipo, ESPERAS[Math.min(f.tentativas, ESPERAS.length - 1)], `${f.nome}: ${msg}`.slice(0, 300)]);
        await marcar(f, 'drive_erro = $4', msg.slice(0, 300));
        if (e.reconectar) await pedirReconexao(f.office_id, msg, sessoes);
      }
    }
    return rows.length;
  }

  /** Apaga do site os ZIPs da Sefaz guardados há mais de 30 dias. O que foi para o Drive ou para o computador continua lá. */
  async function limparSefaz() {
    for (;;) {
      const { rows } = await q("select name from storage.objects where bucket_id = 'notas-sefaz' and updated_at < now() - interval '30 days' limit 200");
      if (!rows.length) return;
      await armazem.apagar(rows.map((x) => x.name));
      if (rows.length < 200) return;
    }
  }

  /** Envia algumas empresas da fila. Devolve quantas tratou. */
  async function enviar() {
    const { rows } = await q(`select f.company_id, f.competence, f.tentativas, n.cnpj, n.office_id, c.codigo, c.razao_social as nome, c.pasta, r.pasta_destino as pasta_rotina,
        (select coalesce(sum(octet_length(x.xml)), 0)::bigint from nacional.documentos x where x.company_id = f.company_id and x.cnpj = n.cnpj and x.competence = f.competence) as bytes
      from nacional.drive_fila f join nacional.empresas n on n.company_id = f.company_id join public.empresas c on c.id = f.company_id
      join nacional.drive d on d.office_id = n.office_id and not d.reconectar
      left join public.rotinas r on r.escritorio_id = n.office_id
      where f.proxima <= now() order by f.proxima, n.office_id limit 3`);
    const sessoes = new Map();
    for (const f of rows) {
      try {
        if (Number(f.bytes) > 40_000_000) throw new ErroDrive('Notas demais neste mês para o envio automático. Baixe o ZIP pela aba Notas.');
        if (!sessoes.has(f.office_id)) sessoes.set(f.office_id, await abrir(f.office_id));
        await enviarEmpresa(sessoes.get(f.office_id), f);
        await q('delete from nacional.drive_fila where company_id = $1 and competence = $2', [f.company_id, f.competence]);
        await q('update nacional.drive set ultimo_envio = now(), ultimo_erro = null where office_id = $1', [f.office_id]);
      } catch (e) {
        if (!(e instanceof ErroDrive)) console.error('falha no envio ao Drive:', e.message);
        const msg = e instanceof ErroDrive ? e.message : 'Falha de conexão com o Google Drive.';
        await q('update nacional.drive_fila set proxima = now() + make_interval(mins => $3::int), tentativas = least(tentativas + 1, 100), erro = $4 where company_id = $1 and competence = $2',
          [f.company_id, f.competence, ESPERAS[Math.min(f.tentativas, ESPERAS.length - 1)], `${f.nome}: ${msg}`.slice(0, 300)]);
        if (e.reconectar) await pedirReconexao(f.office_id, msg, sessoes);
      }
    }
    return rows.length;
  }

  return { situacao, salvarCredencial, conectar, voltar, desconectar, salvar, enviarAgora, aoTerminar, enviar, enviarSefaz, limparSefaz };
}
