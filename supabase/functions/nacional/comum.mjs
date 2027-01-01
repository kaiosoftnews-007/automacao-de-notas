// Cofre do certificado A1 e montagem do ZIP (copiados do Orbi Contábil).
import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export class Recusa extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
export const exigir = (cond, msg, status) => { if (!cond) throw new Recusa(msg, status); };

// AES-256-GCM. Trocar a chave obriga a cadastrar os certificados de novo.
export function criarCofre(segredo) {
  const chave = createHash('sha256').update(segredo).digest();
  return {
    cifrar(texto) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', chave, iv);
      const dado = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
      return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), dado.toString('base64')].join(':');
    },
    decifrar(guardado) {
      const [v, iv, tag, dado] = String(guardado || '').split(':');
      if (v !== 'v1' || !dado) return null;
      try {
        const d = createDecipheriv('aes-256-gcm', chave, Buffer.from(iv, 'base64'));
        d.setAuthTag(Buffer.from(tag, 'base64'));
        return Buffer.concat([d.update(Buffer.from(dado, 'base64')), d.final()]).toString('utf8');
      } catch { return null; }
    },
  };
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** arquivos: [{ caminho, dados: Buffer }] -> Buffer do .zip (sem compressão) */
export function montarZip(arquivos) {
  const partes = [], central = [];
  let pos = 0;
  for (const { caminho, dados } of arquivos) {
    const nome = Buffer.from(caminho, 'utf8'), crc = crc32(dados);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(0x0800, 6);
    loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(dados.length, 18); loc.writeUInt32LE(dados.length, 22); loc.writeUInt16LE(nome.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(dados.length, 20); cen.writeUInt32LE(dados.length, 24); cen.writeUInt16LE(nome.length, 28);
    cen.writeUInt32LE(pos, 42);
    partes.push(loc, nome, dados); central.push(cen, nome);
    pos += 30 + nome.length + dados.length;
  }
  const tam = central.reduce((n, b) => n + b.length, 0), fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(tam, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...partes, ...central, fim]);
}

const nomeLimpo = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'empresa';
/** Mesmo nome de pasta que a automação da Sefaz cria: "código - nome". */
export const pastaEmpresa = (e) => nomeLimpo(e.codigo ? `${e.codigo} - ${e.nome}` : e.nome);
export const mmaaaa = (c) => `${c.slice(5, 7)}${c.slice(0, 4)}`;
export const zipResposta = (buf, nome) => new Response(buf, { headers: {
  'content-type': 'application/zip', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${nome}"`,
} });
