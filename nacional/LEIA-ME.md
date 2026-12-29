# Portal Nacional (NFS-e)

Serviço que busca as notas de serviço (tomadas e prestadas) no Portal Nacional com o certificado A1 do escritório. Copiado do Orbi Contábil.

- `adn.mjs`: conversa com o Portal Nacional e lê o XML.
- `busca.mjs`: fila, rotina, notas, cancelamentos e ZIP.
- `servidor.mjs` / `index.mjs`: rotas usadas pelo painel e a fila (a cada 15 s).
- Tela: `web/nacional.js`. Banco: `supabase/migrations/0039_portal_nacional.sql`.

## Colocar no ar (Coolify)
1. Novo recurso → repositório `automacao-de-notas`, branch `main`, tipo **Dockerfile**, pasta base `/nacional`, porta `3000`.
2. Domínio: `https://nacional.orbisistemas.com` (o DNS precisa apontar para a VPS). Se usar outro, troque `NACIONAL_URL` em `web/config.js`.
3. Variáveis:

| Variável | Obrigatória | Valor |
|---|---|---|
| `DATABASE_URL` | sim | Supabase da Denise → Connect → **Session pooler**, com a senha do banco |
| `COFRE_CHAVE` | sim | texto aleatório com 32+ caracteres. Guarde: se trocar, os certificados precisam ser cadastrados de novo |
| `SUPABASE_CA` | recomendada | certificado SSL do banco (Supabase → Database → SSL). Sem ele a conexão é cifrada, mas a identidade do servidor não é conferida |
| `PAINEL_ORIGEM` | não | endereço do painel, se mudar |

4. Conferir: `https://nacional.orbisistemas.com/saude` mostra `{"ok":true}`.

Se o Orbi Contábil também consulta a mesma empresa, evite os dois no mesmo horário: o Portal Nacional limita as consultas.

## Testes
`TEST_DATABASE_URL=postgres://... npm test` (Postgres vazio, só de teste).
