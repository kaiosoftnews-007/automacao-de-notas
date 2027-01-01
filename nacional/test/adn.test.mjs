import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { createConnection, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createServer } from 'node:tls';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { consultarAdn, lerDocumentoAdn, lerDocumentoAdnTolerante, validarA1 } from '../adn.mjs';
import { criarNfse } from '../busca.mjs';

const cnpj = '12345678000195';
const chave = '1'.repeat(50);
const item = (xml, extra = {}) => ({
  NSU: 42, ChaveAcesso: chave, TipoDocumento: 'NFSE', ArquivoXml: gzipSync(xml).toString('base64'), ...extra,
});
const xml = (prestador, tomador) => `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse">
  <infNFSe><DPS><infDPS><dCompet>2026-11-30</dCompet><prest><CNPJ>${prestador}</CNPJ></prest>
  <toma><CNPJ>${tomador}</CNPJ></toma></infDPS></DPS></infNFSe></NFSe>`;

test('usa o NSU do cliente e solicita a distribuição em lote', async () => {
  const lote = [{ NSU: 42 }];
  const retorno = await consultarAdn({ cnpj, nsu: '41' }, async (url) => {
    assert.equal(url.origin, 'https://adn.nfse.gov.br');
    assert.equal(url.pathname, '/contribuintes/DFe/41');
    assert.equal(url.searchParams.get('cnpjConsulta'), cnpj);
    assert.equal(url.searchParams.get('lote'), 'true');
    return { status: 200, dados: { LoteDFe: lote } };
  });
  assert.deepEqual(retorno, lote);
});

test('distingue falta de procuração, limite, fim do lote e falha inesperada', async () => {
  const resposta = (status, dados) => consultarAdn({ cnpj, nsu: '0' }, async () => ({ status, dados }));
  await assert.rejects(resposta(400, { Erros: [{ Codigo: 'E2245' }] }), { code: 'procuracao' });
  await assert.rejects(resposta(429, null), { code: 'limite', espera: 60 });
  await assert.rejects(resposta(404, null), { code: 'erro' });
  assert.deepEqual(await resposta(404, { Erros: [{ Codigo: 'E2220' }] }), []);
  await assert.rejects(resposta(400, { Erros: [{ Codigo: 'E2213' }] }), { code: 'certificado', message: /vencido.*E2213/ });
  await assert.rejects(resposta(400, { Erros: [{ Codigo: 'E2214' }] }), { code: 'erro', message: /lista de revogação.*E2214/ });
  await assert.rejects(resposta(503, null), { code: 'erro', message: /HTTP 503/ });
});

test('repete apenas uma vez com TLS 1.2 para erros compatíveis', async () => {
  const versoes = [];
  const resultado = await consultarAdn({ cnpj, nsu: '0', pfx: 'a1-teste', senha: 'teste' }, async (url, pfx, senha, versao) => {
    versoes.push(versao);
    assert.equal(url.hostname, 'adn.nfse.gov.br');
    assert.equal(pfx, 'a1-teste');
    assert.equal(senha, 'teste');
    if (!versao) throw Object.assign(new Error(), { code: 'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC' });
    return { status: 404, dados: { Erros: [{ Codigo: 'E2220' }] } };
  });
  assert.deepEqual(resultado, []);
  assert.deepEqual(versoes, [undefined, 'TLSv1.2']);

  let tentativas = 0;
  await assert.rejects(consultarAdn({ cnpj, nsu: '0' }, async () => {
    tentativas++;
    throw Object.assign(new Error(), { code: 'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE' });
  }), { code: 'erro', message: /TLS 1\.2.*HANDSHAKE_FAILURE/ });
  assert.equal(tentativas, 2);
});

test('diferencia rede, confiança no servidor e recusa do A1 sem repetir nem expor detalhes brutos', async () => {
  for (const [causa, code, message] of [
    ['ENOTFOUND', 'erro', /Falha de rede.*ENOTFOUND/],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'erro', /validar o certificado do servidor/],
    ['ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE', 'certificado', /ADN recusou o certificado A1/],
    ['ERR_SSL_UNSAFE_LEGACY_RENEGOTIATION_DISABLED', 'erro', /Falha na conexão TLS/],
  ]) {
    let chamadas = 0;
    await assert.rejects(consultarAdn({ cnpj, nsu: '0' }, async () => {
      chamadas++;
      throw Object.assign(new Error('detalhe privado'), { code: causa });
    }), (erro) => erro.code === code && message.test(erro.message) && !erro.message.includes('detalhe privado'));
    assert.equal(chamadas, 1);
  }
});

test('registra a etapa das falhas de conexão e permite que a fila prossiga sem avançar o NSU', async (t) => {
  const outroCnpj = '22345678000195';
  const respostas = [];
  const atualizacoes = [];
  const chamadas = [];
  const log = t.mock.method(console, 'warn', () => {});
  const candidatas = [
    { company_id: 'empresa-A', office_id: 'escritorio' },
    { company_id: 'empresa-B', office_id: 'escritorio' },
  ];
  let falhasRede = 0;
  const nfse = criarNfse({
    q: async () => ({ rows: candidatas }),
    moduloLiberado: async () => true,
    tx: (fn) => fn({ query: async (sql, params) => {
      if (sql.includes('for update of n')) {
        const primeira = params[0] === 'empresa-A';
        return { rows: [{ cnpj: primeira ? cnpj : outroCnpj, ultimo_nsu: primeira ? '41' : '7', falhas_rede: falhasRede }] };
      }
      respostas.push(sql);
      if (sql.startsWith('update')) atualizacoes.push(params);
    } }),
    decifrar: () => '{"pfx":"","senha":""}',
    consultar: (dados) => consultarAdn(dados, async (url, _pfx, _senha, versao) => {
      chamadas.push([url.searchParams.get('cnpjConsulta'), url.pathname, versao]);
      if (dados.cnpj === outroCnpj) return { status: 404, dados: { Erros: [{ Codigo: 'E2220' }] } };
      throw Object.assign(new Error('detalhe privado'), {
        code: 'ECONNRESET', etapa: versao ? 'aguardando_http' : 'negociacao_tls', tls: versao,
      });
    }),
  });

  for (const espera of [2, 5, 15, 30, 60, 60]) {
    await nfse.executar();
    const [falha, sucesso] = atualizacoes.splice(0);
    assert.equal(falha[0], 'empresa-A');
    assert.equal(falha[3], espera);
    assert.equal(falha[4], true);
    assert.match(falha[2], /Etapa da falha: espera pela resposta HTTP\./);
    assert.match(falha[2], new RegExp(`Nova tentativa automática em ${espera} min`));
    falhasRede = falha[5];
    assert.deepEqual(sucesso.slice(0, 3), ['empresa-B', '7', false]);
    assert.ok(!respostas.splice(0)[0].includes('ultimo_nsu'));
    assert.deepEqual(chamadas.splice(0), [
      [cnpj, '/contribuintes/DFe/41', undefined],
      [cnpj, '/contribuintes/DFe/41', 'TLSv1.2'],
      [outroCnpj, '/contribuintes/DFe/7', undefined],
    ]);
  }
  const registro = log.mock.calls[0].arguments[1];
  assert.deepEqual(JSON.parse(registro).tentativas, [
    { tentativa: 'padrão', codigo: 'ECONNRESET', etapa: 'negociacao_tls', protocolo: null },
    { tentativa: 'TLS 1.2', codigo: 'ECONNRESET', etapa: 'aguardando_http', protocolo: 'TLSv1.2' },
  ]);
  assert.ok(!registro.includes(cnpj) && !registro.includes('detalhe privado'));
});

test('classifica tomadas e prestadas pela identidade fiscal no XML e usa a competência da DPS', () => {
  const terceiros = '22345678000195';
  const prestada = lerDocumentoAdn(item(xml(cnpj, terceiros)), cnpj);
  const tomada = lerDocumentoAdn(item(xml(terceiros, cnpj)), cnpj);
  assert.deepEqual([prestada.competencia, prestada.prestada, prestada.tomada], ['2026-11', true, false]);
  assert.deepEqual([tomada.competencia, tomada.prestada, tomada.tomada], ['2026-11', false, true]);
  const evento = lerDocumentoAdn(item('<evento/>', { TipoDocumento: 'EVENTO' }), cnpj);
  assert.equal(evento.evento, true);
  assert.equal(evento.tomada, undefined);
  assert.throws(() => lerDocumentoAdn(item('<NFSe/>'), cnpj), /Competência ausente/);
  assert.throws(() => lerDocumentoAdn(item('<!DOCTYPE NFSe><NFSe/>'), cnpj), /DTD não permitido/);
});

test('nota ilegível não derruba o lote; sem dCompet usa o mês da emissão', () => {
  const semCompet = '<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe><DPS><infDPS><dhEmi>2026-10-15T10:00:00-03:00</dhEmi>'
    + `<prest><CNPJ>${cnpj}</CNPJ></prest></infDPS></DPS></infNFSe></NFSe>`;
  const lida = lerDocumentoAdn(item(semCompet), cnpj);
  assert.deepEqual([lida.competencia, lida.prestada], ['2026-10', true]);
  const ruim = lerDocumentoAdnTolerante(item('<NFSe/>'), cnpj);
  assert.deepEqual([ruim.competencia, ruim.tomada, ruim.prestada, ruim.evento], [null, false, false, false]);
  assert.match(ruim.erroLeitura, /Competência ausente/);
  assert.equal(ruim.xml.toString(), '<NFSe/>');
  assert.equal(lerDocumentoAdnTolerante(item(xml(cnpj, '22345678000195')), cnpj).erroLeitura, undefined);
  assert.throws(() => lerDocumentoAdnTolerante({ ...item('<NFSe/>'), NSU: 'x' }, cnpj), /Identificação inválida/);
});

test('cadastra A1 moderno e legado e recupera ECONNRESET em HTTPS com TLS mútuo', { timeout: 10_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orbi-a1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keyFile = join(dir, 'chave.pem');
  const certFile = join(dir, 'cert.pem');
  const senha = 'teste-a1';
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
    '-subj', '/CN=Orbi A1 de teste', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
  const exportar = (...opcoes) => execFileSync('openssl', ['pkcs12', '-export', ...opcoes,
    '-inkey', keyFile, '-in', certFile, '-passout', 'pass:' + senha], { stdio: ['ignore', 'pipe', 'pipe'] });
  const moderno = exportar();
  const legado = exportar('-legacy', '-certpbe', 'PBE-SHA1-RC2-40');

  const cifras = [];
  const nfse = criarNfse({
    exigir: (condicao, mensagem) => { if (!condicao) throw new Error(mensagem); },
    cifrar: (valor) => { cifras.push(JSON.parse(valor)); return 'cifrado'; },
    tx: (fn) => fn({ query: async () => ({ rows: [{ tem_a1: false, diaria: false }] }) }),
  });
  for (const pfx of [moderno, legado]) {
    await assert.rejects(nfse.configurar('escritorio-teste', { pfx: pfx.toString('base64'), senha: 'errada' }), /Confira o arquivo e a senha/);
    assert.deepEqual(await nfse.configurar('escritorio-teste', { pfx: pfx.toString('base64'), senha }), { ok: true });
  }
  assert.deepEqual(cifras, [moderno, legado].map(pfx => ({ pfx: pfx.toString('base64'), senha })));
  await assert.rejects(validarA1(Buffer.from('arquivo inválido'), senha), { code: 'certificado' });

  const cert = readFileSync(certFile);
  const servidor = createServer({ key: readFileSync(keyFile), cert, ca: cert, requestCert: true });
  servidor.listen(0, '127.0.0.1');
  t.after(() => servidor.close());
  await once(servidor, 'listening');
  const conexaoServidor = once(servidor, 'secureConnection');
  const socket = connect({
    host: '127.0.0.1', port: servidor.address().port, rejectUnauthorized: false,
    secureContext: await validarA1(legado, senha, 'TLSv1.2'),
  });
  t.after(() => socket.destroy());
  await once(socket, 'secureConnect');
  const [cliente] = await conexaoServidor;
  assert.equal(cliente.authorized, true);
  assert.equal(cliente.getProtocol(), 'TLSv1.2');
  assert.equal(cliente.getPeerCertificate().subject.CN, 'Orbi A1 de teste');
  cliente.end();

  const certificado = join(dir, 'cliente.p12');
  writeFileSync(certificado, legado);
  let consultaRecebida;
  const api = createHttpsServer({ key: readFileSync(keyFile), cert, ca: cert, requestCert: true }, (req, res) => {
    consultaRecebida = {
      url: req.url, autorizado: req.socket.authorized, versao: req.socket.getProtocol(),
    };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ LoteDFe: [{ NSU: 42 }] }));
  });
  api.listen(0, '127.0.0.1');
  t.after(() => api.close());
  await once(api, 'listening');
  let conexoes = 0;
  const entrada = createTcpServer((socket) => {
    if (++conexoes === 1) {
      socket.resetAndDestroy();
      return;
    }
    const destino = createConnection(api.address().port, '127.0.0.1');
    socket.on('error', () => destino.destroy());
    destino.on('error', () => socket.destroy());
    socket.pipe(destino).pipe(socket);
  });
  entrada.listen(0, '127.0.0.1');
  t.after(() => entrada.close());
  await once(entrada, 'listening');

  const modulo = new URL('../adn.mjs', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { consultarAdn, requisitarAdn } from ${JSON.stringify(modulo)};
    const pfx = readFileSync(process.argv[1]);
    const lote = await consultarAdn({ cnpj: '${cnpj}', nsu: '41', pfx, senha: 'teste-a1' },
      (url, ...args) => requisitarAdn(new URL(url.pathname + url.search, 'https://127.0.0.1:${entrada.address().port}'), ...args));
    assert.deepEqual(lote, [{ NSU: 42 }]);
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, certificado], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: certFile }, timeout: 7000,
  });
  assert.equal(conexoes, 2);
  assert.deepEqual(consultaRecebida, {
    url: `/contribuintes/DFe/41?cnpjConsulta=${cnpj}&lote=true`, autorizado: true, versao: 'TLSv1.2',
  });

  const consultas = [];
  const apiLote = createHttpsServer({ key: readFileSync(keyFile), cert, ca: cert, requestCert: true }, (req, res) => {
    assert.equal(req.socket.authorized, true);
    consultas.push({ url: req.url, porta: req.socket.remotePort });
    if (consultas.length === 3) {
      req.socket.destroy();
      return;
    }
    res.end(JSON.stringify({ LoteDFe: [{ NSU: 42 }] }));
  });
  apiLote.listen(0, '127.0.0.1');
  t.after(() => apiLote.close());
  await once(apiLote, 'listening');
  const origem = 'https://127.0.0.1:' + apiLote.address().port;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { consultarAdn, criarTransporteAdn } from ${JSON.stringify(modulo)};
    const pfx = readFileSync(process.argv[1]);
    const A = criarTransporteAdn(pfx, 'teste-a1');
    const B = criarTransporteAdn(pfx, 'teste-a1');
    const buscar = (conexao, cnpj) => consultarAdn({ cnpj, nsu: '41' }, (url, ...args) =>
      conexao.requisitar(new URL(url.pathname + url.search, '${origem}'), ...args));
    try {
      for (const [conexao, cnpj] of [[A, '12345678000195'], [A, '22345678000195'], [A, '32345678000195'], [B, '42345678000195']]) {
        assert.deepEqual(await buscar(conexao, cnpj), [{ NSU: 42 }]);
      }
    } finally {
      A.fechar();
      B.fechar();
    }
  `, certificado], { env: { ...process.env, NODE_EXTRA_CA_CERTS: certFile }, timeout: 7000 });
  assert.equal(consultas.length, 5);
  assert.deepEqual(consultas.map((x) => new URL(x.url, origem).searchParams.get('cnpjConsulta')),
    ['12345678000195', '22345678000195', '32345678000195', '32345678000195', '42345678000195']);
  assert.ok(consultas.every((x) => new URL(x.url, origem).pathname === '/contribuintes/DFe/41'));
  const [primeira, segunda, interrompida, retomada, outroEscritorio] = consultas.map((x) => x.porta);
  assert.equal(primeira, segunda);
  assert.equal(primeira, interrompida);
  assert.notEqual(interrompida, retomada);
  assert.notEqual(retomada, outroEscritorio);
});

test('lê os tributos retidos da NFS-e tomada (ISS retido pelo tomador, INSS, IRRF, CSLL e total)', () => {
  const nota = `<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infNFSe Id="NFS1">
    <nNFSe>123</nNFSe><valores><vBC>10000.00</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>500.00</vISSQN><vTotalRet>1765.50</vTotalRet><vLiq>8235.00</vLiq></valores>
    <DPS versao="1.00"><infDPS Id="DPS1"><dhEmi>2026-11-10T10:00:00-03:00</dhEmi><dCompet>2026-11-10</dCompet>
      <prest><CNPJ>${'9'.repeat(14)}</CNPJ></prest><toma><CNPJ>${cnpj}</CNPJ></toma>
      <valores><vServPrest><vServ>10000.00</vServ></vServPrest><trib>
        <tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>2</tpRetISSQN></tribMun>
        <tribFed><piscofins><CST>01</CST><vPis>65.00</vPis><vCofins>300.00</vCofins><tpRetPisCofins>3</tpRetPisCofins></piscofins>
          <vRetCP>1100.00</vRetCP><vRetIRRF>150.00</vRetIRRF><vRetCSLL>15.5</vRetCSLL></tribFed>
      </trib></valores></infDPS></DPS></infNFSe></NFSe>`;
  const doc = lerDocumentoAdn(item(nota), cnpj);
  assert.equal(doc.tomada, true);
  assert.deepEqual(doc.retencoes, { iss: 50000, inss: 110000, irrf: 15000, csll: 1550, total: 176550 });

  // ISS não retido (tpRetISSQN 1) e sem federais: nada retido.
  const semRetencao = nota.replace('<tpRetISSQN>2</tpRetISSQN>', '<tpRetISSQN>1</tpRetISSQN>')
    .replace(/<vTotalRet>[^<]*<\/vTotalRet>/, '').replace(/<vRet(CP|IRRF|CSLL)>[^<]*<\/vRet\1>/g, '');
  assert.deepEqual(lerDocumentoAdn(item(semRetencao), cnpj).retencoes, { iss: 0, inss: 0, irrf: 0, csll: 0, total: 0 });

  // Sem vTotalRet, o total é a soma dos retidos.
  const semTotal = nota.replace(/<vTotalRet>[^<]*<\/vTotalRet>/, '');
  assert.equal(lerDocumentoAdn(item(semTotal), cnpj).retencoes.total, 50000 + 110000 + 15000 + 1550);
});
