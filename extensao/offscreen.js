// 3.14.0: transforma o ZIP que veio da janela anônima do DF em um arquivo que o Chrome consegue salvar.
chrome.runtime.onMessage.addListener((m, _r, responder) => {
  if (m.tipo !== 'offBlob') return;
  const bin = atob(m.b64), b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([b], { type: 'application/zip' }));
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60e3);
  responder({ url });
});
