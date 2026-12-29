// TESTE TEMPORÁRIO: o Supabase consegue apresentar um certificado de cliente (mTLS) ao Portal Nacional?
// Usa um certificado descartável, criado na hora. Não recebe dados, não lê o banco e não consulta empresa nenhuma.
import forge from 'npm:node-forge@1.3.1';
import { generateKeyPairSync } from 'node:crypto';

const ALVOS = { badssl: 'https://client.badssl.com/', portal: 'https://adn.nfse.gov.br/contribuintes/DFe/0' };

function descartavel() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey);
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 3600e3);
  cert.validity.notAfter = new Date(Date.now() + 86400e3);
  const nome = [{ name: 'commonName', value: 'teste descartavel' }];
  cert.setSubject(nome); cert.setIssuer(nome);
  cert.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
  // Vai e volta por um .pfx com senha, como o A1 de verdade.
  const p12 = forge.pkcs12.toPkcs12Asn1(forge.pki.privateKeyFromPem(privateKey), [cert], 'senha', { algorithm: '3des', count: 2048 });
  const lido = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.asn1.toDer(p12).getBytes()), 'senha');
  const bag = (t: string) => lido.getBags({ bagType: t })[t]![0];
  return {
    key: forge.pki.privateKeyInfoToPem(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(bag(forge.pki.oids.pkcs8ShroudedKeyBag).key!))),
    cert: forge.pki.certificateToPem(bag(forge.pki.oids.certBag).cert!),
  };
}

async function pedir(url: string, client?: Deno.HttpClient) {
  try {
    const r = await fetch(url, { client, signal: AbortSignal.timeout(12_000), headers: { accept: 'application/json' } } as RequestInit);
    return { status: r.status, texto: (await r.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) };
  } catch (e) { return { erro: String((e as Error).message).slice(0, 300), causa: String((e as Error).cause ?? '').slice(0, 300) }; }
}

async function testar() {
  const saida: Record<string, unknown> = { deno: Deno.version?.deno, quando: new Date().toISOString() };
  try {
    const t = performance.now();
    const par = descartavel();
    saida.certificado_ms = Math.round(performance.now() - t);
    const client = Deno.createHttpClient(par);
    for (const [nome, url] of Object.entries(ALVOS)) saida[nome] = { sem_certificado: await pedir(url), com_certificado: await pedir(url, client) };
    client.close();
  } catch (e) { saida.falha = String((e as Error).stack ?? e).slice(0, 600); }
  return saida;
}

// Um teste por instância: chamar de novo devolve o mesmo resultado, sem repetir pedidos ao portal.
let resultado: Promise<unknown> | undefined;
Deno.serve(async () => new Response(JSON.stringify(await (resultado ??= testar()), null, 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } }));
