// Portal Nacional (NFS-e): função do Supabase usada pela tela web/nacional.js.
import pg from 'npm:pg@8.13.1';
import { criarAtendimento } from './atendimento.mjs';
import { criarArmazem } from './armazem.mjs';

const URL_SUPABASE = Deno.env.get('SUPABASE_URL')!;
const CHAVE_PUBLICA = 'sb_publishable_t18I7bwPJR3vH25OhbfpDA_dB99c4sR'; // a mesma do painel
const ORIGENS = ['https://automacao-de-notas.denise-vaz1541.workers.dev'];

const banco = new URL(Deno.env.get('SUPABASE_DB_URL')!);
banco.searchParams.delete('sslmode');
const pool = new pg.Pool({ connectionString: banco.toString(), max: 4, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 15_000, ssl: { rejectUnauthorized: false } });
pool.on('error', (e: Error) => console.error('conexão com o banco caiu:', e.message));
const q = (texto: string, params?: unknown[]) => pool.query(texto, params);
async function tx(fn: (c: pg.PoolClient) => Promise<unknown>) {
  const c = await pool.connect();
  let quebrada: Error | undefined;
  try { await c.query('begin'); const r = await fn(c); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback').catch((x: Error) => { quebrada = x; }); throw e; }
  finally { c.release(quebrada); }
}

// Chaves geradas pela migração 0040 e guardadas no Vault.
let guardadas: Promise<{ cofre: string; fila: string }> | undefined;
const chaves = () => (guardadas ??= q("select name, decrypted_secret from vault.decrypted_secrets where name in ('nacional_cofre', 'nacional_fila')")
  .then((r) => {
    const m = Object.fromEntries(r.rows.map((x: { name: string; decrypted_secret: string }) => [x.name, x.decrypted_secret]));
    if (!m.nacional_cofre || !m.nacional_fila) throw new Error('chaves do Vault não encontradas (migração 0040)');
    return { cofre: m.nacional_cofre, fila: m.nacional_fila };
  }).catch((e) => { guardadas = undefined; throw e; }));

// Chave do servidor: a antiga (service_role) ou a nova (sb_secret), a que o projeto tiver.
const novas = (() => { try { return Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')) as string[]; } catch { return []; } })();
const armazem = criarArmazem({ url: URL_SUPABASE, chaves: [...novas, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')].filter(Boolean) });

async function usuarioDoToken(token: string) {
  const r = await fetch(`${URL_SUPABASE}/auth/v1/user`, { headers: { apikey: CHAVE_PUBLICA, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  const d = await r.json().catch(() => null);
  if (r.status >= 500) throw new Error('login do Supabase fora do ar');
  return r.ok ? d?.id ?? null : null;
}
async function continuar() {
  const r = await fetch(`${URL_SUPABASE}/functions/v1/nacional/fila`, { method: 'POST', headers: { 'x-fila': (await chaves()).fila }, signal: AbortSignal.timeout(10_000) });
  await r.body?.cancel();
}

Deno.serve(criarAtendimento({ q, tx, armazem, chaves, origens: ORIGENS, usuarioDoToken, continuar, painel: ORIGENS[0], retorno: `${URL_SUPABASE}/functions/v1/nacional/google`,
  // @ts-ignore EdgeRuntime só existe no Supabase
  emSegundoPlano: (p: Promise<unknown>) => EdgeRuntime.waitUntil(p) }));
