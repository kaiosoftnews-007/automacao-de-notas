// Dígitos verificadores do CNPJ, com números ou letras (cada caractere vale o código ASCII menos 48).
export function cnpjValido(valor) {
  const c = String(valor ?? '').toUpperCase().replace(/[.\s/-]/g, '');
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return false;
  const dv = n => { let s = 0; for (let i = n - 1, p = 2; i >= 0; i--, p = p === 9 ? 2 : p + 1) s += (c.charCodeAt(i) - 48) * p; return s % 11 < 2 ? 0 : 11 - s % 11; };
  return dv(12) === +c[12] && dv(13) === +c[13];
}
