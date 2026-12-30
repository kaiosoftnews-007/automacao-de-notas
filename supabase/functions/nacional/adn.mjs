// Conversa com o Portal Nacional (ADN) e leitura do XML da NFS-e.
import { Buffer } from 'node:buffer';
import { gunzipSync } from 'node:zlib';
import { SaxesParser } from 'npm:saxes@6.0.0';

const MAX_XML = 2_000_000;
const CNPJ = /^[0-9A-Z]{12}\d{2}$/;
// Desde 07/12/2026 a chave tem letras (NT 009: código aleatório e CNPJ alfanuméricos).
export const CHAVE = /^[0-9A-Za-z]{50}$/;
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

const normalizar = (valor) => String(valor ?? '').replace(/[^a-z]/gi, '').toUpperCase();

export async function consultarAdn({ cnpj, nsu }, requisitar) {
  const url = new URL(`https://adn.nfse.gov.br/contribuintes/DFe/${nsu}`);
  url.search = new URLSearchParams({ cnpjConsulta: cnpj, lote: 'true' }).toString();
  const resposta = await requisitar(url);
  const { status, dados, retryAfter } = resposta;
  const recusas = (Array.isArray(dados?.Erros) ? dados.Erros : []).filter(Boolean);
  const erros = recusas.map((e) => e.Codigo);
  if (erros.includes('E2245')) throw new ErroAdn('Esta empresa não tem procuração válida para o CNPJ do certificado do escritório (E2245).', 'procuracao', 60);
  if (erros.includes('E2246')) throw new ErroAdn('O CNPJ desta empresa é inválido: o dígito verificador não confere. Corrija no cadastro (E2246).', 'cnpj', 60);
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
    // Mostra o motivo que o portal informou, com o código, em vez de um aviso genérico.
    const motivos = recusas.map((e) => [String(e.Descricao ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), e.Codigo && `(${e.Codigo})`].filter(Boolean).join(' ')).filter(Boolean);
    throw new ErroAdn(motivos.length ? `O Portal Nacional recusou a consulta: ${motivos.join('; ').slice(0, 400)}`
      : `O Portal Nacional respondeu sem a lista de notas e sem informar o motivo (HTTP ${status}).`);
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
    retencoes: retencoesNota(campos, nota, dps),
    resumo: resumoNota(campos, nota, dps) };
}

/** O que o relatório mostra de cada nota. Valores em centavos. */
function resumoNota(campos, nota, dps) {
  const txt = (...cs) => cs.map((c) => campos.get(c)?.trim()).find(Boolean)?.replace(/\s+/g, ' ').slice(0, 150) ?? null;
  const liquido = campos.get(`${nota}/valores/vLiq`)?.trim() ? centavosXml(campos.get(`${nota}/valores/vLiq`)) : null;
  return {
    numero: txt(`${nota}/nNFSe`), emissao: txt(`${dps}/dhEmi`, `${nota}/dhProc`),
    prestador: txt(`${dps}/prest/xNome`, `${nota}/emit/xNome`, `${dps}/prest/CNPJ`, `${dps}/prest/CPF`, `${nota}/emit/CNPJ`),
    tomador: txt(`${dps}/toma/xNome`, `${dps}/toma/CNPJ`, `${dps}/toma/CPF`),
    valor: centavosXml(campos.get(`${dps}/valores/vServPrest/vServ`)) || liquido || 0, liquido,
  };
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

const nsuValido = (item) => /^\d{1,18}$/.test(String(item?.NSU ?? '')) && !(typeof item.NSU === 'number' && !Number.isSafeInteger(item.NSU));
// Sem o valor da chave: só o formato, para achar a causa sem expor a nota.
const formato = (item) => `tipo ${String(item?.TipoDocumento ?? 'ausente').slice(0, 30)}, NSU ${String(item?.NSU ?? 'ausente').slice(0, 20)}, chave com ${String(item?.ChaveAcesso ?? '').length} posições`;

export function lerDocumentoAdn(item, cnpj) {
  const nsu = String(item.NSU ?? '');
  const chave = String(item.ChaveAcesso ?? '').trim();
  if (!nsuValido(item) || !CHAVE.test(chave)) throw new Error(`Identificação inválida no lote do ADN: ${formato(item)}`);
  const comprimido = Buffer.from(item.ArquivoXml ?? '', 'base64');
  const xml = gunzipSync(comprimido, { maxOutputLength: MAX_XML });
  const evento = normalizar(item.TipoDocumento) === 'EVENTO';
  return { nsu, chave, xml, evento, ...(!evento && dadosNotaAdn(xml, cnpj)) };
}

/** Como lerDocumentoAdn, mas uma nota ilegível volta marcada (erroLeitura) em vez de derrubar o lote inteiro. */
export function lerDocumentoAdnTolerante(item, cnpj) {
  // Sem NSU válido não dá para avançar com segurança: o lote é retomado.
  if (!nsuValido(item)) throw new Error(`Identificação inválida no lote do ADN: ${formato(item)}`);
  const nsu = String(item.NSU), tipo = normalizar(item.TipoDocumento);
  // O ADN também distribui cadastro (CNC), DPS e pedidos de evento: não são notas, só avança.
  if (['CNC', 'DPS', 'PEDIDOREGISTROEVENTO', 'NENHUM'].includes(tipo)) return { nsu, ignorar: true };
  try {
    return lerDocumentoAdn(item, cnpj);
  } catch (erro) {
    const chave = String(item.ChaveAcesso ?? '').trim();
    const comprimido = Buffer.from(item.ArquivoXml ?? '', 'base64');
    let xml;
    try { xml = gunzipSync(comprimido, { maxOutputLength: MAX_XML }); } catch { xml = comprimido; }
    return { nsu, chave: CHAVE.test(chave) ? chave : `sem-chave-${nsu}`, xml, evento: tipo === 'EVENTO', competencia: null, tomada: false, prestada: false,
      erroLeitura: String(erro?.message || 'XML ilegível').slice(0, 200) };
  }
}
