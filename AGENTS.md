# Guia para agentes de IA

Regras para qualquer agente (Claude Code, Copilot, Cursor...) que altere este repositório.

## Antes de entregar

- Rode `npm run check` (lint, formatação, tipos, testes com cobertura e build). Tudo precisa passar.
- Mudou `src/lib`, `src/services` ou `src/handlers`? Rode também `npm run test:mutation` (nota mínima 70%).
- Mudou o `template.yaml`? Rode `sam validate --lint` e `cfn-lint template.yaml`.

## Segurança (não negociável)

- Toda rota nova é protegida pelo authorizer e precisa de uma permissão em `ROUTE_SCOPES` (`src/lib/auth.ts`).
  Rota pública só com `Auth: Authorizer: NONE` explícito e justificativa.
- Toda entrada passa por um schema (zod mini, `import * as z from '../lib/z'`) com limites, via `parseBody`.
  A documentação (`docs/api.md` e `/openapi.json`) sai desses schemas: rode `npm run docs:api` depois de mudar.
- Logs só com `log` (`src/lib/log.ts`): nunca `console.log`, nunca HTML, base64, token ou corpo de requisição.
- Lambdas leves não podem importar `services/pdf.ts` (Chromium): o build falha se isso acontecer.
- O PDF é assíncrono: nada de gerar PDF dentro da requisição HTTP (limites de 30 s e 6 MB).
- Fontes da Lambda do PDF: pasta `fonts/` (copiada para `/var/task/fonts`); extras baixadas por
  `scripts/fetch-fonts.mjs` com hash conferido. Nunca baixar fonte sem versão fixa e SHA-256.
- Limites do PDF vêm da configuração (`PDF_RENDER_TIMEOUT_SECONDS`, `MAX_PDF_MB`, `MAX_HTML_KB`); não use números fixos no código.
- Nunca registre token, senha, chave, corpo da requisição ou HTML recebido nos logs.
- Erros de serviços da AWS viram `unavailable()` (503); nunca devolva a mensagem interna ao cliente.
- O PDF trata o HTML como não confiável: não libere JavaScript nem requisições de rede no `htmlToPdf`.
- Permissões IAM mínimas: ação e recurso específicos, nunca `*`.
- Segredos só no Secrets Manager (AWS) ou no `.env` local (fora do Git). Nada de segredo em código ou teste.

## Testes

- Todo comportamento novo ou defeito corrigido ganha teste (Vitest, pasta `test/`).
- Casos de borda exatos (limites, formatos, mensagens de erro) ficam em `test/hardening.test.ts`.
- Regressão de ponta a ponta em `test/e2e/` (roda contra a API rodando).

## Estilo

- TypeScript estrito, comentários e mensagens em português.
- Commits em Conventional Commits (`feat:`, `fix:`, `test:`...), pequenos e um assunto por commit.

## Usar a API a partir de um agente

O servidor MCP (`npm run build && npm run mcp`) expõe as ferramentas `html_to_pdf` e `generate_qrcode`.
Veja a seção "Agentes de IA" do README.
