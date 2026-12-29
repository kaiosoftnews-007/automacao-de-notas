// Fluxo inteiro num Postgres de teste (TEST_DATABASE_URL, banco vazio), com o Portal Nacional simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { criarServidor } from '../servidor.mjs';
import { ErroAdn } from '../adn.mjs';

const DB = process.env.TEST_DATABASE_URL;
const ESC = '00000000-0000-4000-8000-000000000001', OUTRO = '00000000-0000-4000-8000-000000000002';
const E1 = '00000000-0000-4000-8000-0000000000e1', E2 = '00000000-0000-4000-8000-0000000000e2';
const ADMIN = '00000000-0000-4000-8000-0000000000a1', COMUM = '00000000-0000-4000-8000-0000000000a2';
const CNPJ = '11111111000111', chave = (d) => String(d).repeat(50);
const nota = (nsu, ch, prest, toma, extra = '') => ({ NSU: nsu, ChaveAcesso: ch, TipoDocumento: 'NFSE', ArquivoXml: gzipSync(`<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe><nNFSe>${nsu}</nNFSe><DPS><infDPS><dhEmi>2026-11-10T10:00:00-03:00</dhEmi><dCompet>2026-11-10</dCompet><prest><CNPJ>${prest}</CNPJ></prest><toma><CNPJ>${toma}</CNPJ></toma>${extra}</infDPS></DPS></infNFSe></NFSe>`).toString('base64') });
const cancel = (nsu, ch) => ({ NSU: nsu, ChaveAcesso: ch, TipoDocumento: 'EVENTO', ArquivoXml: gzipSync(`<evento xmlns="http://www.sped.fazenda.gov.br/nfse"><infEvento Id="EVT${ch}101101001"/></evento>`).toString('base64') });

test('certificado, fila, notas, cancelamento, ZIP e permissões', { skip: !DB && 'sem TEST_DATABASE_URL' }, async (t) => {
  const pool = new pg.Pool({ connectionString: DB });
  const q = (s, p) => pool.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); } };
  await q(`do $$ begin create role anon; exception when duplicate_object then null; end $$; do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
    create table public.escritorios (id uuid primary key, nome text, ativo boolean default true);
    create table public.perfis (user_id uuid primary key, papel text, escritorio_id uuid);
    create table public.empresas (id uuid primary key, escritorio_id uuid references public.escritorios(id), codigo text, razao_social text, cnpj text, ativa boolean default true)`);
  await q(readFileSync(new URL('../../supabase/migrations/0039_portal_nacional.sql', import.meta.url), 'utf8'));
  await q(`insert into escritorios values ('${ESC}','Um',true),('${OUTRO}','Dois',true)`);
  await q(`insert into perfis values ('${ADMIN}','admin',null),('${COMUM}','escritorio','${OUTRO}')`);
  await q(`insert into empresas values ('${E1}','${ESC}','101','ALFA LTDA','11.111.111/0001-11',true),('${E2}','${ESC}','102','BETA LTDA','22.222.222/0001-22',true)`);
  const lote = [nota(1, chave(1), '99999999000199', CNPJ, '<valores><trib><tribFed><vRetIRRF>15.00</vRetIRRF></tribFed></trib></valores>'), nota(2, chave(2), CNPJ, '99999999000199'), cancel(3, chave(2))];
  const pedidos = [];
  const { servidor, executar } = criarServidor({ q, tx, cofreChave: 'x'.repeat(32), origens: ['https://painel.teste'],
    usuarioDoToken: async (k) => ({ admin: ADMIN, comum: COMUM })[k] ?? null,
    consultar: async ({ cnpj, nsu }) => { pedidos.push([cnpj, String(nsu)]); if (cnpj !== CNPJ) throw new ErroAdn('Sem procuração.', 'procuracao', 60); return String(nsu) === '0' ? lote : []; } });
  await new Promise((r) => servidor.listen(0, r));
  t.after(async () => { servidor.close(); servidor.closeAllConnections(); await pool.end(); });
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const api = (acao, d = {}, token = 'admin') => fetch(`${base}/api/${acao}`, { method: 'POST', headers: { origin: 'https://painel.teste', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify({ escritorio: ESC, ...d }) });
  const ok = async (...a) => { const r = await api(...a); const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j; };

  assert.equal((await api('painel', { competencia: '2026-11' }, null)).status, 401);
  assert.equal((await api('painel', { competencia: '2026-11' }, 'comum')).status, 403);
  assert.equal((await api('painel', { competencia: '2026-11', escritorio: OUTRO }, 'comum')).status, 200);
  assert.equal((await api('buscar', { empresas: null, competencia: '2026-11' })).status, 400, 'sem A1 não busca');
  assert.equal((await fetch(`${base}/saude`)).status, 200);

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
  await q("update nacional.empresas set proxima_busca = now() where status = 'sincronizando'");
  await executar();
  assert.deepEqual(pedidos.filter(([c]) => c === CNPJ).map(([, n]) => n), ['0', '3'], 'continua do último NSU');

  const p = await ok('painel', { competencia: '2026-11' });
  assert.equal(p.tem_a1, true); assert.ok(!JSON.stringify(p).includes('a1_cifrado'));
  const [a, b] = p.empresas;
  assert.deepEqual([a.tomadas, a.prestadas, a.prestadas_canceladas, a.ret_irrf, a.status], [1, 1, 1, 1500, 'ok']);
  assert.ok(a.concluida_em); assert.equal(b.status, 'procuracao');
  assert.equal((await ok('documentos', { competencia: '2026-11', empresa: E1, tipo: 'prestadas', pagina: 0 })).notas[0].cancelada, true);

  const zip = Buffer.from(await (await api('arquivos', { competencia: '2026-11' })).arrayBuffer());
  assert.ok(zip.includes(`101 - ALFA LTDA/112026/${chave(1)}.xml`));
  assert.ok(Buffer.from(await (await api('arquivos', { competencia: '2026-11', lote: 'cancelamentos' })).arrayBuffer()).includes(`${chave(2)}-cancelamento.xml`));
  assert.match(await (await api('xml', { competencia: '2026-11', empresa: E1, chave: chave(1) })).text(), /<nNFSe>1</);
  assert.equal((await api('xml', { competencia: '2026-11', empresa: E1, chave: chave(1), escritorio: OUTRO }, 'comum')).status, 404, 'não vê nota de outro escritório');

  await ok('configurar', { diaria: true, frequencia: 'mensal', dia_mes: 1, horario: '08:00' });
  const ag = (await q(`select to_char(proxima_busca at time zone 'America/Sao_Paulo','DD HH24:MI') d from nacional.empresas where company_id = '${E1}'`)).rows[0].d;
  assert.equal(ag, '01 08:00');
  await ok('configurar', { remover: true });
  assert.equal((await q('select a1_cifrado from nacional.acesso')).rows[0].a1_cifrado, null);
  await assert.rejects(tx(async (c) => { await c.query('set local role authenticated'); await c.query('select * from nacional.documentos'); }), /permission denied/);
});
