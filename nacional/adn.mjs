import { execFile } from 'node:child_process';
import { Agent, request } from 'node:https';
import { createSecureContext } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { SaxesParser } from 'saxes';

const MAX_XML = 2_000_000;
const MAX_RESPONSE = 24_000_000;
const CNPJ = /^[0-9A-Z]{12}\d{2}$/;
const CHAVE = /^\d{50}$/;
const TLS_COMPATIBILIDADE = new Set([
  // Alguns servidores encerram a conexão sem enviar um alerta TLS.
  'ECONNRESET',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC',
  'ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC',
  'ERR_SSL_SSLV3_ALERT_DECRYPT_ERROR',
  'ERR_SSL_TLSV1_ALERT_DECRYPT_ERROR',
]);
const ERROS_REDE = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED',
  'EPIPE', 'ETIMEDOUT', 'ABORT_ERR', 'ERR_PROXY_TUNNEL',
]);
const FALHAS_TEMPORARIAS = new Set([
  'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED',
  'EPIPE', 'ETIMEDOUT', 'ABORT_ERR', 'RESPOSTA_INTERROMPIDA',
]);
const ERROS_CONFIANCA = new Set([
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);
const CERTIFICADO_ADN = {
  E2210: 'O ADN informou que o certificado A1 é inválido.',
  E2211: 'O ADN informou que o certificado A1 foi revogado.',
  E2212: 'O ADN rejeitou a cadeia de certificação do A1.',
  E2213: 'O ADN informou que o certificado A1 está vencido.',
};

export const cnpjAdn = (value) => String(value ?? '').toUpperCase().replace(/[.\s/-]/g, '');
export const temCnpjAdn = (value) => CNPJ.test(cnpjAdn(value));

export class ErroAdn extends Error {
  constructor(message, code = 'erro', espera = 15) {
    super(message);
    this.code = code;
    this.espera = espera;
  }
}

function lerA1Legado(pfx, passphrase) {
  return new Promise((resolve, reject) => {
    const processo = execFile('openssl', ['pkcs12', '-legacy', '-noenc', '-passin', 'env:A1_SENHA'], {
      env: { A1_SENHA: passphrase },
      timeout: 5_000, maxBuffer: 512_000,
    }, (erro, pem) => {
      if (erro) return reject(erro);
      const key = pem.match(/-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/)?.[0];
      const cert = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)?.join('\n');
      if (!key || !cert) return reject(new Error('PKCS#12 sem chave privada ou certificado.'));
      resolve({ key, cert });
    });
    processo.stdin.on('error', reject);
    processo.stdin.end(pfx);
  });
}

export async function validarA1(pfx, passphrase, maxVersion) {
  const versoes = { minVersion: 'TLSv1.2', maxVersion };
  try {
    return createSecureContext({ pfx, passphrase, ...versoes });
  } catch (erro) {
    if (erro.code === 'ERR_CRYPTO_UNSUPPORTED_OPERATION' || erro.code === 'ERR_OSSL_EVP_UNSUPPORTED') {
      try {
        const material = await lerA1Legado(pfx, passphrase);
        return createSecureContext({ ...material, ...versoes });
      } catch {
        // Mantém o erro público livre de detalhes do arquivo e da senha.
      }
    }
    throw new ErroAdn('Não foi possível abrir o certificado A1. Confira o arquivo e a senha do .pfx ou .p12.', 'certificado', 60);
  }
}

export async function requisitarAdn(url, pfx, passphrase, maxVersion, agent = false) {
  const secureContext = agent ? agent.options.secureContext : await validarA1(pfx, passphrase, maxVersion);
  return new Promise((resolve, reject) => {
    let etapa = 'conexao_tcp';
    let tls;
    const falha = (code) => Object.assign(new Error(), { code, etapa, tls, reutilizada: req.reusedSocket });
    const interrompida = () => falha('RESPOSTA_INTERROMPIDA');
    const req = request(url, {
      secureContext, minVersion: 'TLSv1.2', maxVersion, agent,
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000),
    }, (res) => {
      etapa = 'recebendo_http';
      const partes = [];
      let total = 0;
      res.on('data', (parte) => {
        total += parte.length;
        if (total > MAX_RESPONSE) {
          res.destroy(new ErroAdn('O ADN retornou um lote maior que o suportado.'));
          return;
        }
        partes.push(parte);
      });
      res.on('error', (erro) => reject(erro instanceof ErroAdn ? erro : interrompida()));
      res.on('end', () => {
        let dados;
        try { dados = JSON.parse(Buffer.concat(partes).toString('utf8')); } catch { dados = null; }
        resolve({ status: res.statusCode, dados, retryAfter: res.headers['retry-after'] });
      });
    });
    req.on('socket', (socket) => {
      if (req.reusedSocket) {
        tls = socket.getProtocol();
        etapa = 'aguardando_http';
        return;
      }
      socket.once('connect', () => { etapa = 'negociacao_tls'; });
      socket.once('secureConnect', () => {
        tls = socket.getProtocol();
        etapa = 'aguardando_http';
      });
    });
    req.on('error', (erro) => reject(etapa === 'recebendo_http' ? interrompida() : falha(erro.code)));
    req.end();
  });
}

export function criarTransporteAdn(pfx, senha) {
  const agentes = new Map();
  return {
    async requisitar(url, _pfx, _senha, maxVersion) {
      if (!agentes.has(maxVersion)) {
        const secureContext = await validarA1(pfx, senha, maxVersion);
        agentes.set(maxVersion, new Agent({
          keepAlive: true, maxSockets: 1, maxFreeSockets: 1, secureContext,
        }));
      }
      const agent = agentes.get(maxVersion);
      try {
        return await requisitarAdn(url, pfx, senha, maxVersion, agent);
      } catch (erro) {
        // Um GET pode ser retomado no mesmo NSU se o socket ficou obsoleto antes do HTTP.
        if (!erro.reutilizada || !['ECONNRESET', 'EPIPE'].includes(erro.code)) throw erro;
        return requisitarAdn(url, pfx, senha, maxVersion, agent);
      }
    },
    fechar() {
      for (const agent of agentes.values()) agent.destroy();
      agentes.clear();
    },
  };
}

const normalizar = (valor) => String(valor ?? '').replace(/[^a-z]/gi, '').toUpperCase();

function erroConexao(erro, tentouTls12) {
  if (erro instanceof ErroAdn) return erro;
  const codigo = erro?.code ?? '';
  const contexto = tentouTls12 ? ' após a nova tentativa com TLS 1.2' : '';
  if (codigo === 'ECONNRESET') {
    return new ErroAdn(`A conexão com o ADN foi encerrada antes de uma resposta${contexto} (ECONNRESET).`);
  }
  if (codigo === 'RESPOSTA_INTERROMPIDA') {
    return new ErroAdn('A conexão com o ADN foi interrompida durante o recebimento da resposta.');
  }
  if (ERROS_REDE.has(codigo)) {
    return new ErroAdn(`Falha de rede ao acessar o ADN${contexto} (${codigo}).`);
  }
  if (ERROS_CONFIANCA.has(codigo)) {
    return new ErroAdn(`O sistema não conseguiu validar o certificado do servidor do ADN (${codigo}).`);
  }
  if (/^ERR_SSL_.*ALERT_(?:BAD_CERTIFICATE|CERTIFICATE_REQUIRED|CERTIFICATE_EXPIRED|CERTIFICATE_REVOKED|CERTIFICATE_UNKNOWN|UNKNOWN_CA|UNSUPPORTED_CERTIFICATE)$/.test(codigo)) {
    return new ErroAdn(`O ADN recusou o certificado A1 na conexão TLS (${codigo}). Confira a validade e a cadeia do A1.`, 'certificado', 60);
  }
  if (/^ERR_(SSL|TLS)_[A-Z0-9_]+$/.test(codigo)) {
    return new ErroAdn(`Falha na conexão TLS com o ADN${contexto} (${codigo}).`);
  }
  return new ErroAdn(`Não foi possível estabelecer conexão com o ADN${contexto}.`);
}

function falhaConexao(falhas) {
  const ultima = falhas.at(-1);
  const falha = erroConexao(ultima, falhas.length > 1);
  if (falha === ultima) return falha;

  falha.transitoria = FALHAS_TEMPORARIAS.has(ultima?.code);
  falha.diagnostico = falhas.map((erro, i) => ({
    tentativa: i ? 'TLS 1.2' : 'padrão',
    codigo: /^[A-Z0-9_]{1,80}$/.test(erro?.code ?? '') ? erro.code : 'DESCONHECIDO',
    etapa: erro?.etapa ?? 'desconhecida',
    protocolo: erro?.tls ?? null,
  }));
  return falha;
}

export async function consultarAdn({ cnpj, nsu, pfx, senha }, transporte = requisitarAdn) {
  const url = new URL(`https://adn.nfse.gov.br/contribuintes/DFe/${nsu}`);
  url.search = new URLSearchParams({ cnpjConsulta: cnpj, lote: 'true' });
  let resposta;
  try {
    resposta = await transporte(url, pfx, senha);
  } catch (erro) {
    if (!TLS_COMPATIBILIDADE.has(erro?.code)) throw falhaConexao([erro]);
    try {
      resposta = await transporte(url, pfx, senha, 'TLSv1.2');
    } catch (erroTls12) {
      throw falhaConexao([erro, erroTls12]);
    }
  }
  const { status, dados, retryAfter } = resposta;
  const erros = (Array.isArray(dados?.Erros) ? dados.Erros : []).map((e) => e.Codigo);
  if (erros.includes('E2245')) throw new ErroAdn('O ADN não encontrou procuração válida para este CNPJ.', 'procuracao', 60);
  const certificado = erros.find((c) => Object.hasOwn(CERTIFICADO_ADN, c));
  if (certificado) throw new ErroAdn(`${CERTIFICADO_ADN[certificado]} (${certificado})`, 'certificado', 60);
  if (erros.includes('E2214')) throw new ErroAdn('O ADN não conseguiu consultar a lista de revogação de certificados (E2214).');
  if (status === 429) {
    const segundos = /^\d+$/.test(String(retryAfter)) ? Number(retryAfter) : (Date.parse(retryAfter) - Date.now()) / 1000;
    throw new ErroAdn('Limite de consultas do ADN atingido. O sistema tentará novamente.', 'limite', Math.max(60, Math.ceil((segundos || 0) / 60)));
  }
  if (status >= 500 && status < 600) throw new ErroAdn(`O serviço do ADN retornou uma falha temporária (HTTP ${status}).`);
  const estado = normalizar(dados?.StatusProcessamento);
  if ([200, 404].includes(status) && (erros.includes('E2220') || estado === 'NENHUMDOCUMENTOLOCALIZADO')) return [];
  if (status !== 200 || erros.length || !Array.isArray(dados?.LoteDFe) || !dados.LoteDFe.length) {
    throw new ErroAdn('O ADN não retornou um lote válido. Nenhum documento foi marcado como sincronizado.');
  }
  return dados.LoteDFe;
}

export function dadosNotaAdn(xml, cnpj) {
  const leitor = new SaxesParser({ xmlns: true });
  const caminho = [];
  const campos = new Map();
  leitor.on('doctype', () => { throw new Error('DTD não permitido'); });
  leitor.on('opentag', (tag) => caminho.push(tag.local));
  leitor.on('closetag', () => caminho.pop());
  const registrar = (texto) => {
    const campo = caminho.join('/');
    campos.set(campo, (campos.get(campo) ?? '') + texto);
  };
  leitor.on('text', registrar);
  leitor.on('cdata', registrar);
  leitor.write(xml.toString('utf8')).close();

  const nota = 'NFSe/infNFSe';
  const dps = `${nota}/DPS/infDPS`;
  // Sem dCompet, usa o mês da emissão (ou do processamento) para a nota não travar a busca.
  const competencia = [campos.get(`${dps}/dCompet`), campos.get(`${dps}/dhEmi`), campos.get(`${nota}/dhProc`)]
    .map((v) => v?.trim().slice(0, 7)).find((v) => /^20\d\d-(0[1-9]|1[0-2])$/.test(v ?? ''));
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(competencia ?? '')) throw new Error('Competência ausente no XML');
  const prestador = cnpjAdn(campos.get(`${dps}/prest/CNPJ`) ?? campos.get(`${nota}/emit/CNPJ`));
  const tomador = cnpjAdn(campos.get(`${dps}/toma/CNPJ`));
  return { competencia, prestada: prestador === cnpj, tomada: tomador === cnpj,
    numero: campos.get(`${nota}/nNFSe`)?.trim() || null,
    emissao: campos.get(`${dps}/dhEmi`)?.trim() || campos.get(`${nota}/dhProc`)?.trim() || null,
    retencoes: retencoesNota(campos, nota, dps) };
}

/** "1234.56" (formato do XML) -> centavos inteiros; vazio ou inválido -> 0. */
const centavosXml = (valor) => {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(String(valor ?? '').trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : 0;
};

/**
 * Tributos retidos da NFS-e Nacional, em centavos.
 * ISS: só quando tpRetISSQN = 2 (retido pelo tomador) ou 3 (pelo intermediário), com o vISSQN da nota.
 * Federais (DPS/valores/trib/tribFed): vRetCP (INSS), vRetIRRF e vRetCSLL (pela NT 007, a soma de PIS, COFINS e CSLL retidos).
 * Total: vTotalRet calculado pelo sistema nacional (soma dos retidos); sem ele, a soma dos campos acima.
 */
function retencoesNota(campos, nota, dps) {
  const trib = `${dps}/valores/trib`;
  const tpRet = campos.get(`${trib}/tribMun/tpRetISSQN`)?.trim();
  const iss = tpRet === '2' || tpRet === '3' ? centavosXml(campos.get(`${nota}/valores/vISSQN`)) : 0;
  const inss = centavosXml(campos.get(`${trib}/tribFed/vRetCP`));
  const irrf = centavosXml(campos.get(`${trib}/tribFed/vRetIRRF`));
  const csll = centavosXml(campos.get(`${trib}/tribFed/vRetCSLL`));
  const total = centavosXml(campos.get(`${nota}/valores/vTotalRet`)) || iss + inss + irrf + csll;
  return { iss, inss, irrf, csll, total };
}

export function lerDocumentoAdn(item, cnpj) {
  const nsu = String(item.NSU ?? '');
  const chave = String(item.ChaveAcesso ?? '');
  if (!/^\d{1,18}$/.test(nsu) || typeof item.NSU === 'number' && !Number.isSafeInteger(item.NSU) || !CHAVE.test(chave)) {
    throw new Error('Identificação inválida no lote do ADN');
  }
  const comprimido = Buffer.from(item.ArquivoXml ?? '', 'base64');
  const xml = gunzipSync(comprimido, { maxOutputLength: MAX_XML });
  const evento = normalizar(item.TipoDocumento) === 'EVENTO';
  return { nsu, chave, xml, evento, ...(!evento && dadosNotaAdn(xml, cnpj)) };
}

/** Como lerDocumentoAdn, mas uma nota ilegível volta marcada (erroLeitura) em vez de derrubar o lote inteiro. */
export function lerDocumentoAdnTolerante(item, cnpj) {
  try {
    return lerDocumentoAdn(item, cnpj);
  } catch (erro) {
    const nsu = String(item?.NSU ?? '');
    const chave = String(item?.ChaveAcesso ?? '');
    // Sem NSU e chave válidos não dá para avançar com segurança: o lote é retomado.
    if (!/^\d{1,18}$/.test(nsu) || typeof item.NSU === 'number' && !Number.isSafeInteger(item.NSU) || !CHAVE.test(chave)) throw erro;
    const comprimido = Buffer.from(item.ArquivoXml ?? '', 'base64');
    let xml;
    try { xml = gunzipSync(comprimido, { maxOutputLength: MAX_XML }); } catch { xml = comprimido; }
    return { nsu, chave, xml, evento: normalizar(item.TipoDocumento) === 'EVENTO', competencia: null, tomada: false, prestada: false,
      erroLeitura: String(erro?.message || 'XML ilegível').slice(0, 200) };
  }
}
