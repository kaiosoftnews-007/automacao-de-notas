// Certificado A1: abre o .pfx e conecta no Portal Nacional com ele.
import forge from 'npm:node-forge@1.3.1';
import { ErroAdn } from './adn.mjs';

const MAX_RESPOSTA = 24_000_000;

// O forge deriva a chave do .pfx moderno com a senha crua; o padrão pede UTF-8 (só muda em senha com acento).
const pbkdf2 = forge.pkcs5.pbkdf2;
forge.pkcs5.pbkdf2 = (senha, ...resto) => pbkdf2(forge.util.encodeUtf8(senha), ...resto);

/** .pfx/.p12 em base64 + senha -> { key, cert } em PEM (certificado da chave primeiro, depois a cadeia). */
export function abrirA1(pfxBase64, senha) {
  let chave, certs;
  try {
    const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(pfxBase64)), senha);
    const { pkcs8ShroudedKeyBag, keyBag, certBag } = forge.pki.oids;
    const bolsas = (t) => p12.getBags({ bagType: t })[t] ?? [];
    chave = [...bolsas(pkcs8ShroudedKeyBag), ...bolsas(keyBag)].find((b) => b.key)?.key;
    certs = bolsas(certBag).map((b) => b.cert).filter(Boolean);
  } catch { /* mensagem única, sem detalhes do arquivo nem da senha */ }
  const titular = chave && certs?.find((c) => c.publicKey?.n?.equals(chave.n));
  if (!titular) throw new ErroAdn('Não foi possível abrir o certificado A1. Confira o arquivo e a senha do .pfx ou .p12.', 'certificado', 60);
  if (titular.validity.notAfter < new Date()) {
    throw new ErroAdn(`Este certificado A1 venceu em ${titular.validity.notAfter.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`, 'certificado', 60);
  }
  return {
    key: forge.pki.privateKeyInfoToPem(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(chave))),
    cert: [titular, ...certs.filter((c) => c !== titular)].map((c) => forge.pki.certificateToPem(c)).join(''),
  };
}

function erroConexao(erro) {
  if (erro instanceof ErroAdn) return erro;
  const texto = `${erro?.message ?? ''} ${erro?.cause ?? ''}`;
  console.warn('Portal Nacional: falha de conexão:', texto.slice(0, 400));
  const alerta = /received fatal alert: (\w+)/.exec(texto)?.[1];
  if (alerta && /HandshakeFailure|Certificate|UnknownCA|AccessDenied/.test(alerta)) {
    return new ErroAdn(`O Portal Nacional recusou o certificado A1 na conexão (${alerta}). Confira a validade e se é um A1 ICP-Brasil.`, 'certificado', 60);
  }
  const falha = new ErroAdn(erro?.name === 'TimeoutError' ? 'O Portal Nacional demorou para responder.' : 'Falha de rede ao acessar o Portal Nacional.');
  falha.transitoria = true;
  return falha;
}

export function criarTransporte({ key, cert }, opcoes = {}) {
  let client;
  return {
    async requisitar(url) {
      try {
        client ??= Deno.createHttpClient({ key, cert, ...opcoes });
        const r = await fetch(url, { client, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
        const texto = await r.text();
        if (texto.length > MAX_RESPOSTA) throw new ErroAdn('O ADN retornou um lote maior que o suportado.');
        let dados;
        try { dados = JSON.parse(texto); } catch { dados = null; }
        return { status: r.status, dados, retryAfter: r.headers.get('retry-after') };
      } catch (erro) { throw erroConexao(erro); }
    },
    fechar() { client?.close(); client = undefined; },
  };
}
