import pg from 'pg';
import { criarServidor } from './servidor.mjs';

const env = process.env;
for (const v of ['DATABASE_URL', 'COFRE_CHAVE']) if (!env[v]) { console.error(`Falta a variável ${v}.`); process.exit(1); }
if (env.COFRE_CHAVE.length < 32) { console.error('COFRE_CHAVE precisa ter 32 caracteres ou mais.'); process.exit(1); }
const SUPABASE_URL = env.SUPABASE_URL || 'https://ankmyrxwxaevxmorfedd.supabase.co';
const SUPABASE_KEY = env.SUPABASE_KEY || 'sb_publishable_t18I7bwPJR3vH25OhbfpDA_dB99c4sR'; // chave pública, a mesma do painel

// SUPABASE_CA (opcional): certificado do banco (Supabase → Database → SSL). Com ele, a identidade do servidor é conferida.
const url = new URL(env.DATABASE_URL);
url.searchParams.delete('sslmode');
const pool = new pg.Pool({ connectionString: url.toString(), max: 5, idleTimeoutMillis: 30_000,
  ssl: env.SUPABASE_CA ? { ca: env.SUPABASE_CA.replace(/\\n/g, '\n') } : { rejectUnauthorized: false } });
pool.on('error', (e) => console.error('conexão com o banco caiu:', e.message));
const q = (texto, params) => pool.query(texto, params);
async function tx(fn) {
  const c = await pool.connect();
  let quebrada;
  try {
    await c.query('begin'); const r = await fn(c); await c.query('commit'); return r;
  } catch (e) { await c.query('rollback').catch((x) => { quebrada = x; }); throw e; } finally { c.release(quebrada); }
}
async function usuarioDoToken(token) {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  if (r.status >= 500) throw new Error('login do Supabase fora do ar');
  return r.ok ? (await r.json()).id : null;
}
const origens = (env.PAINEL_ORIGEM || 'https://automacao-de-notas.denise-vaz1541.workers.dev').split(',').map((s) => s.trim());
const { servidor, executar } = criarServidor({ q, tx, cofreChave: env.COFRE_CHAVE, origens, usuarioDoToken });

let rodando = false;
setInterval(async () => {
  if (rodando) return;
  rodando = true;
  try { await executar(); } catch (e) { console.error('falha na busca:', e.message); } finally { rodando = false; }
}, 15_000);

const PORT = Number(env.PORT) || 3000;
servidor.listen(PORT, '0.0.0.0', () => console.log(`Portal Nacional no ar na porta ${PORT}.`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { servidor.close(); pool.end().finally(() => process.exit(0)); });
