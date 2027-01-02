// Fluxo inteiro num Postgres de teste (TEST_DATABASE_URL, banco vazio): deno test -A supabase/functions/_testes, com o Portal Nacional simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import pg from 'npm:pg@8.13.1';
import { acharEmpresa, partesDoDrive } from '../nacional/drive.mjs';
import { driveFalso } from './drive-falso.mjs';
import { criarAtendimento } from '../nacional/atendimento.mjs';
import { abrirA1, criarTransporte } from '../nacional/certificado.mjs';
import { consultarAdn, lerDocumentoAdn, lerDocumentoAdnTolerante } from '../nacional/adn.mjs';
import { ErroAdn } from '../nacional/adn.mjs';

const fim = []; // conexões e processos fechados no último teste
const DB = process.env.TEST_DATABASE_URL;
const ESC = '00000000-0000-4000-8000-000000000001', OUTRO = '00000000-0000-4000-8000-000000000002';
const E1 = '00000000-0000-4000-8000-0000000000e1', E2 = '00000000-0000-4000-8000-0000000000e2';
const ADMIN = '00000000-0000-4000-8000-0000000000a1', COMUM = '00000000-0000-4000-8000-0000000000a2';
const { cnpjValido } = await import('../../../web/cnpj.js');
const CNPJ = '11111111000111', chave = (d) => String(d).repeat(50);
const nota = (nsu, ch, prest, toma, extra = '') => ({ NSU: nsu, ChaveAcesso: ch, TipoDocumento: 'NFSE', ArquivoXml: gzipSync(`<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe><nNFSe>${nsu}</nNFSe><DPS><infDPS><dhEmi>2026-11-10T10:00:00-03:00</dhEmi><dCompet>2026-11-10</dCompet><prest><CNPJ>${prest}</CNPJ></prest><toma><CNPJ>${toma}</CNPJ></toma>${extra}</infDPS></DPS></infNFSe></NFSe>`).toString('base64') });
const cancel = (nsu, ch) => ({ NSU: nsu, ChaveAcesso: ch, TipoDocumento: 'EVENTO', ArquivoXml: gzipSync(`<evento xmlns="http://www.sped.fazenda.gov.br/nfse"><infEvento Id="EVT${ch}101101001"/></evento>`).toString('base64') });

test('certificado, fila, notas, cancelamento, ZIP e permissões', { skip: !DB && 'sem TEST_DATABASE_URL' }, async () => {
  const pool = new pg.Pool({ connectionString: DB });
  const q = (s, p) => pool.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); } };
  await q(`do $$ begin create role anon; exception when duplicate_object then null; end $$; do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
    create table public.escritorios (id uuid primary key, nome text, ativo boolean default true);
    create table public.perfis (user_id uuid primary key, papel text, escritorio_id uuid);
    create table public.empresas (id uuid primary key, escritorio_id uuid references public.escritorios(id), codigo text, razao_social text, cnpj text, ativa boolean default true, uf text default 'GO', pasta text);
    create table public.rotinas (escritorio_id uuid, pasta_destino text)`);
  await q(readFileSync(new URL('../../migrations/0039_portal_nacional.sql', import.meta.url), 'utf8'));
  await q(`create table public.alertas (id uuid default gen_random_uuid(), escritorio_id uuid, empresa_id uuid, tipo text, titulo text, detalhe text, acao text);
    create function public.pode_ver(e uuid) returns boolean language sql as 'select true';
    create schema cron; create function cron.schedule(a text, b text, c text) returns bigint language sql as 'select 1::bigint'`);
  await q(readFileSync(new URL('../../migrations/0041_portal_nacional_certificado_proprio.sql', import.meta.url), 'utf8'));
  await q(readFileSync(new URL('../../migrations/0042_portal_nacional_relatorio.sql', import.meta.url), 'utf8'));
  await q(readFileSync(new URL('../../migrations/0043_portal_nacional_drive.sql', import.meta.url), 'utf8'));
  await q(readFileSync(new URL('../../migrations/0047_portal_nacional_dias_e_novas.sql', import.meta.url), 'utf8'));
  await q(`create table public.downloads (id uuid primary key default gen_random_uuid(), empresa_id uuid references public.empresas(id), escritorio_id uuid, competencia date, tipo text, status text);
    create table public.execucoes (id uuid); create function public.eh_admin() returns boolean language sql as 'select true'; create function public.meu_escritorio() returns uuid language sql as 'select null::uuid';
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text, updated_at timestamptz default now()); create function storage.foldername(n text) returns text[] language sql as $f$ select string_to_array(n, '/') $f$`);
  await q(readFileSync(new URL('../../migrations/0048_sefaz_guardada_no_site.sql', import.meta.url), 'utf8'));
  await q(readFileSync(new URL('../../migrations/0052_sefaz_df_no_site.sql', import.meta.url), 'utf8'));
  await q(`insert into escritorios values ('${ESC}','Um',true),('${OUTRO}','Dois',true)`);
  await q(`insert into perfis values ('${ADMIN}','admin',null),('${COMUM}','escritorio','${OUTRO}')`);
  await q(`insert into empresas values ('${E1}','${ESC}','101','ALFA LTDA','11.111.111/0001-11',true),('${E2}','${ESC}','102','BETA LTDA','22.222.222/0001-22',true)`);
  let novidade = [];   // o que aparece no portal depois do último NSU
  const lote = [nota(1, chave(1), '99999999000199', CNPJ, '<valores><vServPrest><vServ>1000.00</vServ></vServPrest><trib><tribFed><vRetIRRF>15.00</vRetIRRF></tribFed></trib></valores>'), nota(2, chave(2), CNPJ, '99999999000199'), cancel(3, chave(2)), { NSU: 4, TipoDocumento: 'CNC', ChaveAcesso: null, ArquivoXml: null }];
  const pedidos = [];
  const site = new Map(), apagados = [];
  const g = driveFalso(); let fundo = [], continuou = 0;
  const atender = criarAtendimento({ q, tx, chaves: async () => ({ cofre: 'x'.repeat(32), fila: 'segredo' }), origens: ['https://painel.teste'],
    usuarioDoToken: async (k) => ({ admin: ADMIN, comum: COMUM })[k] ?? null,
    emSegundoPlano: (p) => { fundo.push(p); }, continuar: async () => { continuou++; }, retorno: 'https://x/google', painel: 'https://painel.teste', buscarGoogle: g.buscar,
    armazem: { conferir: async () => {}, apagar: async (l) => { await q('delete from storage.objects where name = any($1)', [l]); apagados.push(...l); for (const x of l) site.delete(x); }, baixar: async (c) => { if (!site.has(c)) throw Object.assign(new Error('x'), { semArquivo: true }); return new TextEncoder().encode(site.get(c)); } },
    consultar: async ({ cnpj, nsu }) => { pedidos.push([cnpj, String(nsu)]); if (cnpj !== CNPJ) throw new ErroAdn('Sem procuração.', 'procuracao', 60); return String(nsu) === '0' ? lote : String(nsu) === '4' ? novidade : []; } });
  fim.push(() => pool.end());
  const base = 'https://x.supabase.co/nacional';
  const api = (acao, d = {}, token = 'admin') => atender(new Request(`${base}/api/${acao}`, { method: 'POST', headers: { origin: 'https://painel.teste', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify({ escritorio: ESC, ...d }) }));
  const fila = (s) => atender(new Request(`${base}/fila`, { method: 'POST', headers: { 'x-fila': s } }));
  const executar = async () => { await Promise.all(fundo.splice(0)); };
  const ok = async (...a) => { const r = await api(...a); const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j; };

  assert.equal((await api('painel', { competencia: '2026-11' }, null)).status, 401);
  assert.equal((await api('painel', { competencia: '2026-11' }, 'comum')).status, 403);
  assert.equal((await api('painel', { competencia: '2026-11', escritorio: OUTRO }, 'comum')).status, 200);
  assert.equal((await api('buscar', { empresas: null, competencia: '2026-11' })).status, 400, 'sem A1 não busca');
  assert.equal((await atender(new Request(`${base}/saude`))).status, 200);
  const pre = await atender(new Request(`${base}/api/painel`, { method: 'OPTIONS', headers: { origin: 'https://painel.teste' } }));
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://painel.teste');
  assert.equal((await atender(new Request(`${base}/api/painel`, { method: 'OPTIONS', headers: { origin: 'https://outro.teste' } }))).headers.get('access-control-allow-origin'), null);
  assert.equal((await fila('errado')).status, 403);

  const dir = mkdtempSync(join(tmpdir(), 'a1-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k`, '-out', `${dir}/c`, '-subj', '/CN=teste', '-days', '2'], { stdio: 'ignore' });
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', `${dir}/k`, '-in', `${dir}/c`, '-out', `${dir}/p`, '-passout', 'pass:certa'], { stdio: 'ignore' });
  const pfx = readFileSync(`${dir}/p`).toString('base64');
  assert.equal((await api('configurar', { pfx, senha: 'errada' })).status, 400);
  await ok('configurar', { pfx, senha: 'certa' });
  const guardado = (await q('select a1_cifrado from nacional.acesso')).rows[0].a1_cifrado;
  assert.ok(guardado.startsWith('v1:') && !guardado.includes(pfx.slice(0, 40)));

  assert.equal((await ok('empresa', { todas: true })).novos, 2);
  assert.equal((await ok('buscar', { empresas: null, competencia: '2026-11' })).novos, 2);
  await executar();
  assert.equal(continuou, 1, 'sobrou trabalho: chama a fila de novo');
  await q("update nacional.empresas set proxima_busca = now() where status = 'sincronizando'");
  assert.equal((await fila('segredo')).status, 202);
  assert.equal((await fila('segredo')).status, 202, 'duas filas juntas: uma só trabalha');
  await executar();
  assert.deepEqual(pedidos.filter(([c]) => c === CNPJ).map(([, n]) => n), ['0', '4'], 'continua do último NSU');

  const p = await ok('painel', { competencia: '2026-11' });
  assert.equal(p.tem_a1, true); assert.ok(!JSON.stringify(p).includes('a1_cifrado'));
  const [a, b] = p.empresas;
  assert.deepEqual([a.tomadas, a.prestadas, a.prestadas_canceladas, a.ret_irrf, a.status], [1, 1, 1, 1500, 'ok']);
  assert.ok(a.concluida_em); assert.equal(b.status, 'procuracao');
  // Buscar de novo: antes de 1 hora espera (e diz até quando); depois, a data da última busca muda mesmo sem nota nova.
  const denovo = await ok('buscar', { empresas: [E1], competencia: '2026-11' }); assert.deepEqual([denovo.novos, denovo.esperam, Boolean(denovo.ate)], [1, 1, true]);
  await executar();
  assert.ok((await ok('painel', { competencia: '2026-11' })).empresas.find((e) => e.id === E1).espera_ate);
  await q(`update nacional.empresas set ultima_busca = now() - interval '3 days', proxima_busca = now() where company_id = '${E1}'`);
  await q(`update nacional.consultas set concluida_em = now() - interval '3 days' where company_id = '${E1}'`);
  assert.equal((await fila('segredo')).status, 202); await executar();
  const refeita = (await ok('painel', { competencia: '2026-11' })).empresas.find((e) => e.id === E1);
  assert.equal(refeita.espera_ate, null); for (const d of [refeita.ultima_busca, refeita.concluida_em]) assert.ok(Date.now() - new Date(d) < 60_000, 'a data da última busca tem que mudar');
  assert.equal((await ok('documentos', { competencia: '2026-11', empresa: E1, tipo: 'prestadas', pagina: 0 })).notas[0].cancelada, true);

  const zip = Buffer.from(await (await api('arquivos', { competencia: '2026-11' })).arrayBuffer());
  assert.ok(zip.includes(`101 - ALFA LTDA/112026/${chave(1)}.xml`));
  assert.ok(Buffer.from(await (await api('arquivos', { competencia: '2026-11', lote: 'cancelamentos' })).arrayBuffer()).includes(`${chave(2)}-cancelamento.xml`));
  assert.match(await (await api('xml', { competencia: '2026-11', empresa: E1, chave: chave(1) })).text(), /<nNFSe>1</);
  // Salvar neste computador: um ZIP por empresa e tipo, sem subpastas, sempre com os mesmos bytes
  const pc = async (tipo, mais) => { const r = await api('arquivopc', { competencia: '2026-11', empresa: E1, tipo, ...mais }); return [r.status, Buffer.from(await r.arrayBuffer())]; };
  const [, zt] = await pc('tomadas'), [, zp] = await pc('prestadas'), [, zc] = await pc('cancelamentos');
  assert.deepEqual([zt.includes(`${chave(1)}.xml`), zt.includes(chave(2)), zp.includes(`${chave(2)}.xml`), zp.includes(chave(1)), zc.includes(`${chave(2)}-cancelamento.xml`), zt.includes('ALFA LTDA/')], [true, false, true, false, true, false]);
  assert.ok(zt.equals((await pc('tomadas'))[1]));
  assert.deepEqual([(await pc('outro'))[0], (await pc('tomadas', { competencia: '2026-10' }))[0]], [400, 404]);
  assert.equal((await api('arquivopc', { competencia: '2026-11', empresa: E1, tipo: 'tomadas', escritorio: OUTRO }, 'comum')).status, 404);
  assert.equal((await api('xml', { competencia: '2026-11', empresa: E1, chave: chave(1), escritorio: OUTRO }, 'comum')).status, 404, 'não vê nota de outro escritório');

  // Relatório: guarda o resumo na busca e lê do XML as notas antigas
  const rel = await ok('relatorio', { competencia: '2026-11' });
  assert.deepEqual(rel.empresas.map((e) => [e.nome, e.uf, e.recebidas, e.baixadas, Boolean(e.concluida_em)]), [['ALFA LTDA', 'GO', 2, 2, true], ['BETA LTDA', 'GO', 0, 0, false]]);
  const tom = rel.empresas[0].notas.find((x) => x.tipo === 'tomadas');
  assert.deepEqual([tom.numero, tom.parte, tom.valor, tom.retencoes.total, tom.cancelada], ['1', '99999999000199', 100000, 1500, false]);
  // Retidos do painel: todos os impostos, de tomadas e prestadas; cancelada não conta.
  await q(`insert into nacional.documentos select company_id, cnpj, 60, '${chave(8)}', competence, false, false, true, xml, null, '{"iss":5000,"inss":1100,"irrf":0,"csll":465,"total":6600}', resumo from nacional.documentos where nsu = 1`);
  const comRet = (await ok('painel', { competencia: '2026-11' })).empresas.find((e) => e.id === E1);
  assert.deepEqual([comRet.ret_total, comRet.ret_tomadas, comRet.ret_prestadas, comRet.ret_iss, comRet.ret_inss, comRet.ret_irrf, comRet.ret_csll], [8100, 1500, 6600, 5000, 1100, 1500, 465]);
  await q('delete from nacional.documentos where nsu = 60');
  assert.equal(rel.empresas[0].notas.find((x) => x.tipo === 'prestadas').cancelada, true);
  await q('update nacional.documentos set resumo = null');
  assert.deepEqual(await ok('relatorio', { competencia: '2026-11' }), rel);
  assert.equal((await api('relatorio', { competencia: '2026-11' }, 'comum')).status, 403);
  // Certificado da própria empresa
  const cria = (n, cn, dias) => { const x = (...z) => execFileSync('openssl', z, { stdio: 'ignore' });
    x('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k${n}`, '-out', `${dir}/c${n}`, '-subj', `/CN=${cn}`, '-days', String(dias), ...(n === 'san' ? ['-addext', 'subjectAltName=otherName:2.16.76.1.3.3;UTF8:22222222000122'] : []));
    x('pkcs12', '-export', '-inkey', `${dir}/k${n}`, '-in', `${dir}/c${n}`, '-out', `${dir}/p${n}`, '-passout', 'pass:s'); return readFileSync(`${dir}/p${n}`).toString('base64'); };
  const mens = async (d) => (await (await api('acesso', { empresa: E2, acesso: 'proprio', senha: 's', ...d })).json()).erro;
  assert.match(await mens({ pfx: cria('cpf', 'FULANO', 40) }), /e-CNPJ/);
  assert.match(await mens({ pfx: cria('outro', 'OUTRA LTDA:33333333000133', 40) }), /outro CNPJ/);
  const seu = cria('san', 'BETA LTDA', 10);
  assert.ok((await ok('acesso', { empresa: E2, acesso: 'proprio', pfx: seu, senha: 's', conferir: true })).validade);
  assert.equal((await ok('painel', { competencia: '2026-11' })).empresas[1].acesso, 'procuracao', 'conferir não grava');
  await ok('acesso', { empresa: E2, acesso: 'proprio', pfx: seu, senha: 's' });
  let beta = (await ok('painel', { competencia: '2026-11' })).empresas[1];
  assert.deepEqual([beta.acesso, beta.tem_a1, beta.status], ['proprio', true, 'nao_consultada']); assert.ok(beta.a1_validade);
  await ok('acesso', { empresa: E2, acesso: 'proprio', pfx: cria('fil', 'BETA LTDA:22222222000200', 10), senha: 's' });
  await q('select nacional.avisar_vencimentos()'); await q('select nacional.avisar_vencimentos()');
  assert.deepEqual((await q('select tipo, empresa_id from alertas order by empresa_id nulls last')).rows, [{ tipo: 'aviso', empresa_id: E2 }, { tipo: 'aviso', empresa_id: null }], 'um alerta por certificado');
  assert.deepEqual((await q("select empresa_id, status, tomadas from public.nacional_resumo('2026-11-01') order by empresa_id")).rows.map((x) => [x.status, x.tomadas]), [['ok', 1], ['pendente', 0]]);
  assert.equal((await q("select status from public.nacional_resumo(date_trunc('month', now())::date) where empresa_id = $1", [E1])).rows[0].status, 'pendente', 'mês ainda aberto não fica pronto');

  // Google Drive: pastas que já existem, sem tocar nos ZIPs da Sefaz
  const mes = '112026', dr = () => ok('drive');
  assert.equal((await dr()).credencial, false);
  assert.equal((await api('driveconectar')).status, 400);
  assert.equal((await api('drivecredencial', { escritorio: OUTRO, client_id: 'abcdefghij.apps.googleusercontent.com', client_secret: 'segredo-longo' }, 'comum')).status, 403);
  assert.equal((await dr()).retorno, 'https://x/google');
  await ok('drivecredencial', { client_id: 'abcdefghij.apps.googleusercontent.com', client_secret: 'segredo-longo' });
  assert.ok(!(await q('select segredo_cifrado s from nacional.google')).rows[0].s.includes('segredo-longo'));
  const ida = new URL((await ok('driveconectar')).url), estado = ida.searchParams.get('state');
  assert.equal(ida.searchParams.get('access_type'), 'offline');
  const volta = async (qs) => (await atender(new Request(`${base}/google?${new URLSearchParams(qs)}`))).headers.get('location');
  assert.match(await volta({ state: estado.slice(0, -2) + 'xx', code: 'c' }), /drive=expirou/);
  assert.match(await volta({ state: estado, error: 'access_denied' }), /drive=recusado/);
  g.escopo = 'openid email'; assert.match(await volta({ state: estado, code: 'c' }), /drive=permissao/); g.escopo = null;
  assert.match(await volta({ state: estado, code: 'c' }), new RegExp(`^https://painel.teste/#/importacao.*esc=${ESC}&drive=ok$`));
  assert.deepEqual([(await dr()).conectado, (await dr()).email], [true, 'conta@exemplo.com']);
  assert.match((await (await api('drivesalvar', { ativo: true, pasta: 'NAO EXISTE' })).json()).erro, /Não achei a pasta/);
  assert.match((await (await api('drivesalvar', { ativo: true, pasta: 'C:\\Clientes' })).json()).erro, /Meu Drive/);
  const clientes = g.pasta('CLIENTES', 'root'), nilza = g.pasta('Nilza', clientes), alfa = g.pasta('0101 alfa', nilza), notas = g.pasta('Notas', alfa), pMes = g.pasta(mes, notas);
  g.pasta('1010 - OUTRA', nilza);
  const sefaz = g.arquivo('Entrada_112026.zip', pMes, 'da sefaz'), manual = g.arquivo('Prestadas_112026.zip', pMes, 'posto na mão');
  assert.equal((await ok('drivesalvar', { ativo: true, pasta: 'G:\\Meu Drive\\clientes\\NILZA' })).pasta, 'clientes / NILZA');
  const pastasAntes = g.contar();
  assert.equal((await ok('driveenviar', { competencia: '2026-11' })).novos, 1); await executar();
  const noMes = () => g.filhos(pMes).map((x) => x.name).sort();
  assert.deepEqual(noMes(), ['Cancelamentos_112026.zip', 'Entrada_112026.zip', 'Prestadas_112026 (2).zip', 'Prestadas_112026.zip', 'Tomadas_112026.zip'], 'usa as pastas que já existem');
  assert.equal(g.contar(), pastasAntes, 'não criou pasta repetida');
  assert.deepEqual([g.ler(sefaz), g.ler(manual)], ['da sefaz', 'posto na mão'], 'não mexe no que já estava lá');
  assert.ok(g.ler(g.filhos(pMes).find((x) => x.name.startsWith('Tomadas')).id).includes(`${chave(1)}.xml`));
  const env = g.envios; await ok('driveenviar', { competencia: '2026-11' }); await executar(); assert.equal(g.envios, env, 'nada novo: não envia de novo');
  await q(`insert into nacional.documentos select company_id, cnpj, 50, '${chave(9)}', competence, evento, tomada, prestada, xml, null, retencoes, resumo from nacional.documentos where nsu = 1`);
  await ok('driveenviar', { competencia: '2026-11' }); await executar();
  assert.equal(noMes().length, 5, 'nota nova atualiza o próprio ZIP'); assert.ok(g.ler(g.filhos(pMes).find((x) => x.name.startsWith('Tomadas')).id).includes(chave(9)));
  await q('delete from nacional.documentos where nsu = 50');
  // Pasta do cadastro vale mais; empresa sem pasta ganha uma nova; NOTAS e mês são criados
  await q(`update public.empresas set pasta = 'G:\\Meu Drive\\CLIENTES', codigo = '77' where id = '${E1}'`);
  await ok('driveenviar', { competencia: '2026-11' }); await executar();
  const nova = g.filhos(clientes).find((x) => x.name === '77 - ALFA LTDA'); assert.ok(nova);
  assert.deepEqual(g.filhos(g.filhos(g.filhos(nova.id).find((x) => x.name === 'NOTAS').id).find((x) => x.name === mes).id).map((x) => x.name).sort(), ['Cancelamentos_112026.zip', 'Prestadas_112026.zip', 'Tomadas_112026.zip']);
  // Falha passageira tenta de novo; autorização encerrada avisa uma vez e para
  await q('delete from nacional.drive_arquivos'); g.falhar = 1; await ok('driveenviar', { competencia: '2026-11' }); await executar();
  assert.deepEqual([(await dr()).pendentes, /500/.test((await dr()).erro)], [1, true]);
  await q("update nacional.drive_fila set proxima = now()"); g.revogado = true; await fila('segredo'); await executar();
  assert.equal((await dr()).reconectar, true); assert.equal((await q("select count(*)::int n from alertas where acao = 'google_drive'")).rows[0].n, 1);
  g.revogado = false; assert.match(await volta({ state: estado, code: 'c' }), /drive=ok/); await fila('segredo'); await executar();
  assert.equal((await dr()).pendentes, 0);
  await q("delete from alertas"); await q(`update public.empresas set codigo = '101', pasta = null where id = '${E1}'`);
  // Terminou a busca de um mês pedido: vai sozinho para a fila do Drive
  await q('delete from nacional.drive_arquivos'); await q("update nacional.empresas set consultar_apos = null, status = 'ok'"); 
  await ok('buscar', { empresas: [E1], competencia: '2026-11' }); await executar();
  assert.equal((await q('select count(*)::int n from nacional.drive_arquivos')).rows[0].n, 3);
  // Sefaz guardada no site: vai para a mesma pasta; não mexe no que já está lá; atualiza só o que o painel salvou
  const guardar = async (emp, tipo, conteudo) => { const c = `${ESC}/2026-12/${emp}/${tipo}.zip`; site.set(c, conteudo); await q('delete from storage.objects where name = $1', [c]); await q("insert into storage.objects values ('notas-sefaz', $1, clock_timestamp())", [c]); };
  const chegou = async (emp, tipo, conteudo) => { await guardar(emp, tipo, conteudo); await q("insert into downloads (empresa_id, escritorio_id, competencia, tipo, status, guardado_em) values ($1, $2, '2026-12-01', $3, 'concluido', clock_timestamp())", [emp, ESC, tipo]); };
  const noDrive = () => Object.fromEntries(g.filhos(g.filhos(notas).find((x) => x.name === '122026').id).map((x) => [x.name, g.ler(x.id)]));
  await chegou(E1, 'entrada', 'zip-1'); await chegou(E1, 'saida', 'zip-s'); assert.equal((await dr()).sefaz_pendentes, 2);
  await fila('segredo'); await executar(); assert.deepEqual(noDrive(), { 'Entrada_122026.zip': 'zip-1', 'Saida_122026.zip': 'zip-s' });
  assert.equal((await q('select count(*)::int n from downloads where drive_em is not null and drive_erro is null')).rows[0].n, 2); assert.equal((await dr()).sefaz_pendentes, 0);
  assert.equal(site.size, 0, 'salvou no Drive: sai do site');
  await chegou(E1, 'entrada', 'zip-2'); await fila('segredo'); await executar(); assert.deepEqual(noDrive(), { 'Entrada_122026.zip': 'zip-2', 'Saida_122026.zip': 'zip-s' });
  g.falhar = 1; await chegou(E1, 'saida', 'zip-s3'); await fila('segredo'); await executar(); assert.match((await dr()).sefaz_erro, /ALFA LTDA: /); assert.equal((await q('select count(*)::int n from downloads where drive_erro is not null')).rows[0].n, 1);
  assert.equal(site.size, 1, 'falhou: continua no site');
  assert.equal((await ok('driveenviar', { competencia: '2026-12' })).sefaz, 1); await executar(); assert.equal(noDrive()['Saida_122026.zip'], 'zip-s3');
  // DF: saída em dois ZIPs (NF-e e NFC-e) e entrada em um; só conta como salvo quando os dois foram
  await guardar(E1, 'saida_nfe', 'df-55'); await guardar(E1, 'saida_nfce', 'df-65'); g.falhar = 1;
  await q("insert into downloads (empresa_id, escritorio_id, competencia, tipo, status, guardado_em, partes) values ($1, $2, '2026-12-01', 'saida', 'concluido', clock_timestamp(), '{saida_nfe,saida_nfce}')", [E1, ESC]);
  const ultimo = async () => (await q('select drive_em is not null as foi from downloads where partes is not null')).rows[0].foi;
  await fila('segredo'); await executar(); assert.deepEqual([await ultimo(), site.size, (await dr()).sefaz_pendentes], [false, 1, 1]);
  await q('update nacional.sefaz_fila set proxima = now()'); await fila('segredo'); await executar();
  assert.deepEqual([await ultimo(), site.size, noDrive()['Saida_NFE_122026.zip'], noDrive()['Saida_NFCE_122026.zip']], [true, 0, 'df-55', 'df-65']);
  apagados.length = 0;
  // 30 dias: apaga só o que venceu
  await q(`insert into storage.objects values ('notas-sefaz', 'velho.zip', now() - interval '31 days'), ('notas-sefaz', 'novo.zip', now() - interval '29 days')`);
  const limpar = (k) => atender(new Request(`${base}/limpar`, { method: 'POST', headers: { 'x-fila': k } }));
  assert.equal((await limpar('errado')).status, 403); assert.equal((await limpar('segredo')).status, 200); assert.deepEqual(apagados, ['velho.zip']);
  await ok('drivedesconectar'); assert.equal((await dr()).conectado, false); assert.equal(g.revogacoes, 1);
  pedidos.length = 0;

  // Ordem: procuração primeiro, certificado próprio depois (mesmo que tenha entrado antes na fila)
  await q("update nacional.empresas set ultimo_nsu = 0, consultar_apos = null, status = 'na_fila', proxima_busca = now() - case when acesso = 'proprio' then interval '1 hour' else interval '1 minute' end");
  pedidos.length = 0; await fila('segredo'); await executar();
  assert.deepEqual(pedidos.map(([c]) => c), [CNPJ], 'certificado próprio espera');
  await q("update nacional.empresas set proxima_busca = now() where acesso = 'procuracao'"); await fila('segredo'); await executar();
  assert.deepEqual(pedidos.map(([c]) => c), [CNPJ, CNPJ], 'ainda espera a procuração terminar');
  await fila('segredo'); await executar();
  assert.equal(pedidos.at(-1)[0], '22222222000122', 'depois vem o certificado próprio');
  await q("update nacional.empresas set consultar_apos = null, proxima_busca = null, status = 'nao_consultada'");

  await ok('configurar', { diaria: true, frequencia: 'mensal', dia_mes: 1, horario: '08:00' });
  const ag = (await q(`select to_char(proxima_busca at time zone 'America/Sao_Paulo','DD HH24:MI') d from nacional.empresas where company_id = '${E1}'`)).rows[0].d;
  assert.equal(ag, '01 08:00');
  // Nota que entra depois da primeira busca do mês fechado: um alerta por empresa, sem repetir; a primeira busca não avisa
  const doAlerta = async () => (await q("select empresa_id, tipo, titulo, detalhe, competencia from alertas where acao = 'ver_notas' order by titulo")).rows;
  const rodar = async () => { for (let i = 0; i < 2; i++) { await q("update nacional.empresas set consultar_apos = null, proxima_busca = now(), status = 'na_fila' where company_id = $1", [E1]); await fila('segredo'); await executar(); } };
  assert.deepEqual(await doAlerta(), []); await rodar(); assert.deepEqual(await doAlerta(), [], 'sem novidade não avisa');
  let pn = (await ok('painel', { competencia: '2026-11' })).empresas[0]; assert.ok(pn.fechada_em); assert.deepEqual([pn.novas_tomadas, pn.canceladas_depois], [0, 0]);
  novidade = [nota(5, chave(5), '99999999000199', CNPJ, '<valores><vServPrest><vServ>1850.00</vServ></vServPrest></valores>'), cancel(6, chave(1))];
  await rodar(); await rodar();
  assert.deepEqual(await doAlerta(), [
    { empresa_id: E1, tipo: 'mudanca', titulo: 'Entrou nota nova de nov/2026 depois da primeira busca', detalhe: '1 tomada, R$ 1.850,00. Confira a apuração e baixe as notas de novo.', competencia: '2026-11' },
    { empresa_id: E1, tipo: 'mudanca', titulo: 'Nota de nov/2026 cancelada depois da primeira busca', detalhe: 'tomada nº 1, R$ 1.000,00. Confira a apuração.', competencia: '2026-11' }]);
  pn = (await ok('painel', { competencia: '2026-11' })).empresas[0]; assert.deepEqual([pn.novas_tomadas, pn.novas_prestadas, pn.novas_valor, pn.canceladas_depois], [1, 0, 185000, 1]); assert.ok(pn.novas_em);
  await q("update nacional.empresas set consultar_apos = null, proxima_busca = null, status = 'nao_consultada'");

  // Rotina em vários dias do mês
  const agenda = async (ref) => (await q(`select to_char(nacional.proxima_agenda_dias('08:00', $1, 'mensal', dias_mes, null) at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') d from nacional.acesso where office_id = $2`, [ref, ESC])).rows[0].d;
  await ok('configurar', { dias_mes: [5, 1, 5] });
  assert.deepEqual([await agenda('2027-01-01T16:00:00-03:00'), await agenda('2027-01-05T08:00:00-03:00'), await agenda('2027-01-31T10:00:00-03:00')], ['05/01 08:00', '01/02 08:00', '01/02 08:00']);
  const cf = await ok('painel', { competencia: '2026-11' }); assert.deepEqual(cf.dias_mes, [1, 5]); assert.equal(cf.proximas.length, 2);
  assert.equal((await api('configurar', { dias_mes: [] })).status, 400); assert.equal((await api('configurar', { dias_mes: [32] })).status, 400);
  await ok('configurar', { remover: true });
  assert.equal((await q('select diaria from nacional.acesso')).rows[0].diaria, true, 'rotina segue para quem tem certificado próprio');
  assert.equal((await ok('buscar', { empresas: null, competencia: '2026-11' })).novos, 1, 'só a que tem certificado próprio');
  pedidos.length = 0; await executar();
  beta = (await ok('painel', { competencia: '2026-11' })).empresas[1];
  assert.deepEqual([pedidos[0][0], beta.status], ['22222222000122', 'certificado']); assert.match(beta.mensagem, /não aceitou este certificado/);
  await ok('acesso', { empresa: E2, acesso: 'procuracao' });
  assert.equal((await q("select a1_cifrado from nacional.empresas where company_id = $1", [E2])).rows[0].a1_cifrado, null, 'voltar para procuração apaga o certificado');
  assert.equal((await api('buscar', { empresas: null, competencia: '2026-11' })).status, 400);
  await q('update public.empresas set escritorio_id = $1 where id = $2', [OUTRO, E2]);
  assert.equal((await q('select office_id from nacional.empresas where company_id = $1', [E2])).rows[0].office_id, OUTRO);
  assert.equal((await q('select a1_cifrado from nacional.acesso')).rows[0].a1_cifrado, null);
  await assert.rejects(tx(async (c) => { await c.query('set local role authenticated'); await c.query('select * from nacional.documentos'); }), /permission denied/);
});

test('abre A1 moderno e antigo e apresenta o certificado na conexão', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tls-')), x = (...a) => execFileSync('openssl', a, { stdio: 'ignore', cwd: dir });
  x('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ck', '-out', 'cc', '-subj', '/CN=cliente', '-days', '2');
  x('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'sk', '-out', 'sc', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-addext', 'basicConstraints=critical,CA:FALSE', '-days', '2');
  x('pkcs12', '-export', '-inkey', 'ck', '-in', 'cc', '-out', 'novo.pfx', '-passout', 'pass:çenha');
  x('pkcs12', '-export', '-legacy', '-inkey', 'ck', '-in', 'cc', '-out', 'velho.pfx', '-passout', 'pass:s');
  const ler = (f) => readFileSync(join(dir, f)).toString('base64');
  const a1 = abrirA1(ler('novo.pfx'), 'çenha');
  assert.match(abrirA1(ler('velho.pfx'), 's').key, /BEGIN PRIVATE KEY/);
  assert.throws(() => abrirA1(ler('novo.pfx'), 'errada'), { code: 'certificado' });
  writeFileSync(join(dir, 's.cjs'), `const f=require('fs');require('https').createServer({key:f.readFileSync('sk'),cert:f.readFileSync('sc'),ca:f.readFileSync('cc'),requestCert:true,rejectUnauthorized:true},(q,r)=>r.end(JSON.stringify({StatusProcessamento:'DOCUMENTOS_LOCALIZADOS',LoteDFe:[{NSU:1,cn:q.socket.getPeerCertificate().subject.CN,url:q.url}]}))).listen(0,function(){console.log(this.address().port)})`);
  const srv = spawn('node', ['s.cjs'], { cwd: dir });
  fim.push(() => srv.kill());
  const porta = await new Promise((r) => srv.stdout.once('data', (d) => r(Number(String(d)))));
  const caCerts = [readFileSync(join(dir, 'sc'), 'utf8')];
  const troca = (tr) => (u) => tr.requisitar(new URL(u.pathname + u.search, `https://localhost:${porta}`));
  const certo = criarTransporte(a1, { caCerts });
  const lote = await consultarAdn({ cnpj: CNPJ, nsu: 0 }, troca(certo));
  assert.equal(lote[0].cn, 'cliente'); assert.match(lote[0].url, /DFe\/0\?cnpjConsulta=11111111000111&lote=true/);
  certo.fechar();
  x('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ek', '-out', 'ec', '-subj', '/CN=estranho', '-days', '2');
  const errado = criarTransporte({ key: readFileSync(join(dir, 'ek'), 'utf8'), cert: readFileSync(join(dir, 'ec'), 'utf8') }, { caCerts });
  await assert.rejects(consultarAdn({ cnpj: CNPJ, nsu: 0 }, troca(errado)), ErroAdn);
  const real = globalThis.fetch;   // recusa como o Portal Nacional respondeu em 29/12/2026
  globalThis.fetch = async () => { throw new TypeError('client error (SendRequest): connection error: received fatal alert: HandshakeFailure'); };
  try { await assert.rejects(consultarAdn({ cnpj: CNPJ, nsu: 0 }, errado.requisitar), { code: 'certificado' }); } finally { globalThis.fetch = real; }
  errado.fechar();
  await assert.rejects(criarTransporte(a1).requisitar('https://127.0.0.1:1/'), (e) => e.transitoria === true);
});

test('respostas do portal e leitura da nota', async () => {
  const com = (status, dados, retryAfter) => consultarAdn({ cnpj: CNPJ, nsu: 0 }, async () => ({ status, dados, retryAfter }));
  assert.deepEqual(await com(404, { StatusProcessamento: 'NENHUM_DOCUMENTO_LOCALIZADO' }), []);
  await assert.rejects(com(400, { Erros: [{ Codigo: 'E2245' }] }), { code: 'procuracao' });
  await assert.rejects(com(400, { Erros: [{ Codigo: 'E2213' }] }), { code: 'certificado' });
  await assert.rejects(com(429, null, '7200'), { code: 'limite', espera: 120 });
  await assert.rejects(com(503, null), { code: 'erro' });
  await assert.rejects(com(200, { LoteDFe: [] }), { code: 'erro' });
  await assert.rejects(com(400, { Erros: [{ Codigo: 'E2246' }] }), { code: 'cnpj', message: /CNPJ desta empresa é inválido/ });
  await assert.rejects(com(400, { Erros: [{ Codigo: 'E999', Descricao: 'Falha não tratada. Id 123' }] }), { code: 'erro', message: 'O Portal Nacional recusou a consulta: Falha não tratada. Id 123 (E999)' });
  // Chave com letras (NT 009, desde 07/12/2026), documentos que não são nota e item sem chave não travam o lote
  const nova = '5208707226780706000107000000000002939226125AB9Z00001';
  assert.equal(lerDocumentoAdn(nota(1, nova.slice(0, 50), CNPJ, '9'), CNPJ).chave.length, 50);
  assert.deepEqual(lerDocumentoAdnTolerante({ NSU: 7, TipoDocumento: 'CNC', ChaveAcesso: null }, CNPJ), { nsu: '7', ignorar: true });
  const ruim = lerDocumentoAdnTolerante(nota(8, null, CNPJ, '9'), CNPJ);
  assert.deepEqual([ruim.nsu, ruim.chave], ['8', 'sem-chave-8']); assert.match(ruim.erroLeitura, /tipo NFSE, NSU 8, chave com 0 posições/);
  assert.throws(() => lerDocumentoAdnTolerante(nota('x', chave(1), CNPJ, '9'), CNPJ), /Identificação inválida/);
  const d = lerDocumentoAdn(nota(1, chave(1), CNPJ, '99999999000199'), CNPJ);
  assert.deepEqual([d.competencia, d.prestada, d.tomada, d.numero], ['2026-11', true, false, '1']);
});

test('dígito verificador do CNPJ', () => {
  for (const c of ['04.207.527/0001-42', '67.728.416/0001-00', '12.ABC.345/01DE-35']) assert.equal(cnpjValido(c), true, c);
  for (const c of ['04.207.527/0001-24', '00000000000000', '123', '', null]) assert.equal(cnpjValido(c), false, String(c));
});

test('caminho do Drive e pasta da empresa seguem a regra da Sefaz', () => {
  assert.deepEqual(partesDoDrive('G:\\Meu Drive\\CLIENTES\\NILZA'), ['CLIENTES', 'NILZA']);
  assert.equal(partesDoDrive('C:\\PASTA DENISE\\EMPRESAS'), null); assert.equal(partesDoDrive('CLIENTES / NILZA'), null);
  assert.deepEqual(partesDoDrive('Meu Drive / CLIENTES / NILZA', true), ['CLIENTES', 'NILZA']); assert.equal(partesDoDrive('C:\\X', true), null);
  const p = ['12 - BETA', '2 - ALFA', 'Serviços Ômega Ltda'].map((name) => ({ name }));
  assert.equal(acharEmpresa(p, { codigo: '002', nome: 'X' }).name, '2 - ALFA');
  assert.equal(acharEmpresa(p, { codigo: '9', nome: 'SERVICOS OMEGA LTDA' }).name, 'Serviços Ômega Ltda');
  assert.equal(acharEmpresa(p, { codigo: '1', nome: 'NOVA' }), null);
});

test('encerra', async () => { for (const f of fim) await f(); });
