# HTML to PDF & QR Code API

API **serverless na AWS** que gera **PDFs a partir de HTML** (em segundo plano, por fila) e **QR Codes**, com os
arquivos guardados no S3 e entregues por links temporários. Tem autenticação por **token JWT com validade**,
permissões por rota, limite de requisições e proteção contra SSRF, ambientes separados de dev e prod, deploy canário
com volta automática, backups com cópia em outra região, engenharia do caos, documentação das rotas gerada do próprio
código e integração com agentes de IA.

> Projeto de vitrine: está pronto para deploy (CI/CD configurado), mas não fica publicado.

![Node.js](https://img.shields.io/badge/Node.js_22-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![AWS Lambda](https://img.shields.io/badge/AWS_Lambda-FF9900?logo=awslambda&logoColor=white)
![Amazon SQS](https://img.shields.io/badge/Amazon_SQS-FF4F8B?logo=amazonsqs&logoColor=white)
![DynamoDB](https://img.shields.io/badge/DynamoDB-4053D6?logo=amazondynamodb&logoColor=white)
![S3](https://img.shields.io/badge/S3-569A31?logo=amazons3&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)
![OWASP ZAP](https://img.shields.io/badge/OWASP_ZAP-00549E?logo=owasp&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-2088FF?logo=githubactions&logoColor=white)

## Arquitetura

```mermaid
flowchart LR
  subgraph Clientes
    APP[Sistemas e apps]
    AG[Agentes de IA<br/>via MCP]
  end

  subgraph AWS["AWS (um stack por ambiente: dev e prod)"]
    GW[API Gateway HTTP<br/>limite por rota]
    AU[authorizer<br/>token, validade, permissão]
    TK[token]
    SUB[pdf-submit<br/>registra o pedido]
    ST[pdf-status<br/>situação + link]
    QR[qrcode]
    DOC[docs<br/>OpenAPI + Swagger UI]
    Q[[SQS<br/>fila do PDF]]
    DLQ[[DLQ<br/>3 falhas]]
    W[pdf-worker<br/>Chromium, até 15 min]
    DB[(DynamoDB<br/>pedidos, TTL, PITR)]
    S3[(S3 privado<br/>PDFs, QR Codes, HTML)]
    SM[(Secrets Manager<br/>chave + clientes)]
    CW[CloudWatch<br/>logs, X-Ray, alarmes]
  end

  APP & AG --> GW
  GW --> AU --> SM
  GW --> TK --> SM
  GW -->|POST /pdf| SUB -->|HTML| S3
  SUB --> DB
  SUB -->|só o id| Q --> W
  Q -.->|falhou 3x| DLQ
  W -->|PDF| S3
  W --> DB
  GW -->|GET /pdf/id| ST --> DB
  ST -.->|link assinado| APP
  GW -->|POST /qrcode| QR -->|PNG| S3
  GW --> DOC
  W & SUB & ST & QR & TK & AU --> CW
```

### Por que o PDF é assíncrono

Gerar PDF com um navegador é lento e o arquivo pode ser grande, e a API tem dois limites que não dá para mudar: **30
segundos** de resposta no API Gateway e **6 MB** de resposta na Lambda. Por isso o fluxo é dividido:

1. `POST /pdf` só guarda o HTML no S3, registra o pedido no DynamoDB e coloca **o id** na fila. Responde **202** em
   milissegundos.
2. A Lambda da fila (`pdf-worker`) gera o PDF com até **15 minutos** de prazo e salva **direto no S3**, sem passar pela
   resposta da API.
3. `GET /pdf/{jobId}` mostra a situação e, quando pronto, devolve um **link temporário**.

Se a geração falhar, a fila tenta de novo (até 3 vezes) e depois manda o pedido para a **DLQ**, o que dispara um alarme.
O processamento é idempotente: a mesma mensagem entregue duas vezes não gera dois PDFs.

### Limites do PDF (configuráveis)

| Limite                    | Padrão  | Onde mudar (AWS)                    | Onde mudar (local, `.env`)   | Faixa aceita |
| ------------------------- | ------- | ----------------------------------- | ---------------------------- | ------------ |
| Tempo para gerar cada PDF | 90 s    | parâmetro `PdfRenderTimeoutSeconds` | `PDF_RENDER_TIMEOUT_SECONDS` | 5 a 840 s    |
| Tamanho máximo do PDF     | 50 MB   | parâmetro `PdfMaxMegabytes`         | `MAX_PDF_MB`                 | 1 a 500 MB   |
| Tempo da Lambda do PDF    | 120 s   | parâmetro `PdfWorkerTimeout`        | —                            | 30 a 900 s   |
| Memória da Lambda do PDF  | 2048 MB | parâmetro `PdfWorkerMemory`         | —                            | 1024 a 10240 |
| Tamanho do HTML enviado   | 1 MB    | parâmetro `MaxHtmlKilobytes`        | `MAX_HTML_KB`                | 1 KB a 5 MB  |

O limite de 5 MB do HTML é o teto real desta arquitetura: o pedido passa pelo API Gateway e entra na Lambda, que
aceita no máximo 6 MB por chamada (o resto é margem para o JSON e os cabeçalhos). Imagens grandes devem ir comprimidas
(JPEG/WebP) ou em SVG.

**Fontes:** o Chromium da Lambda só traz a Open Sans, então a imagem do PDF inclui fontes Noto para emoji, chinês,
japonês, coreano, árabe, hindi, tailandês e símbolos. Elas ficam no servidor: o HTML não precisa embutir fonte nenhuma
e o Chrome só usa cada uma quando o texto tem esses caracteres. Dá para desligar (imagem ~31 MB menor) ou colocar suas
próprias fontes: ver [fonts/README.md](fonts/README.md).

Passou do tempo ou do tamanho, o pedido termina como `failed` com o motivo (`RENDER_FAILED` ou `PDF_TOO_LARGE`).
Mesmo com um valor alto, o Chrome nunca usa mais tempo do que a Lambda ainda tem: são guardados 20 s no fim para salvar
no S3. Ao aumentar o tempo, deixe `PdfWorkerTimeout` pelo menos 30 s acima de `PdfRenderTimeoutSeconds`; para PDFs muito
grandes, aumente também `PdfWorkerMemory`.

### Lambdas leves

| Lambda                         | Pacote        | Tamanho      | Por quê                 |
| ------------------------------ | ------------- | ------------ | ----------------------- |
| health                         | zip, ARM      | ~30 KB       | só o necessário         |
| docs                           | zip, ARM      | ~120 KB      | OpenAPI + página        |
| token, authorizer              | zip, ARM      | ~490 KB      | + Secrets Manager e JWT |
| qrcode, pdf-submit, pdf-status | zip, ARM      | 0,7 a 0,8 MB | + S3, SQS, DynamoDB     |
| pdf-worker                     | imagem Docker | Chromium     | a única com navegador   |

- Cada Lambda é um **único arquivo minificado** gerado pelo esbuild, só com o código que usa (tree-shaking, inclusive
  dos clientes modulares da AWS SDK v3). Um arquivo só carrega mais rápido na partida a frio do que um `node_modules`.
- Validação com **zod mini** (cerca de 18 KB em vez de 450 KB), com mensagens de erro em português.
- As leves rodam em **ARM (Graviton)**: mais baratas e rápidas. A imagem do PDF instala só o Chromium e o Puppeteer.
- O build **falha** se alguma Lambda leve passar a depender do Chromium.

### Escalabilidade

As Lambdas não guardam estado e escalam sozinhas; o custo acompanha o uso. O que poderia virar gargalo tem limite
explícito, ajustável por parâmetro: limite por rota no API Gateway, **concorrência máxima da fila** (os PDFs a mais
esperam na fila em vez de falhar), DynamoDB sob demanda e S3 sem limite prático. Picos de pedidos de PDF não derrubam
nada: viram fila.

## Rotas

| Rota                | Autenticação          | O que faz                                                |
| ------------------- | --------------------- | -------------------------------------------------------- |
| `GET /health`       | pública               | Situação da API                                          |
| `GET /docs`         | pública               | Documentação interativa (Swagger UI)                     |
| `GET /openapi.json` | pública               | Mapa OpenAPI 3.1                                         |
| `POST /auth/token`  | id e senha do cliente | Token JWT válido por 15 minutos                          |
| `POST /pdf`         | `pdf:create`          | Pede um PDF (responde 202 com o `jobId`)                 |
| `GET /pdf/{jobId}`  | `pdf:create`          | Situação do pedido e link do PDF quando pronto           |
| `POST /qrcode`      | `qrcode:create`       | Gera o QR Code, salva no S3 e devolve um link temporário |

```bash
# 1. Token
TOKEN=$(curl -s $API/auth/token -H 'Content-Type: application/json' \
  -d '{"clientId":"vitrine","clientSecret":"<senha>"}' | jq -r .accessToken)

# 2. Pedido de PDF (responde na hora)
curl -s $API/pdf -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"html":"<h1>Olá</h1>","format":"A4"}'
# 202 {"jobId":"3f1c...","status":"queued","statusUrl":"/pdf/3f1c..."}

# 3. Situação (repita até "done")
curl -s $API/pdf/3f1c... -H "Authorization: Bearer $TOKEN"
# {"jobId":"3f1c...","status":"done","url":"https://...s3...&X-Amz-Expires=900","expiresIn":900,"bytes":10234}

# 4. QR Code
curl -s $API/qrcode -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"https://github.com/lucasrennok","size":400}'
```

**Documentação de cada rota** (campos, limites, padrões e respostas): **[docs/api.md](docs/api.md)**. Ela é gerada
automaticamente dos mesmos schemas que validam as requisições (`npm run docs:api`), e o CI falha se estiver
desatualizada. Com a API rodando, a versão interativa fica em **`/docs`**, com botão para testar as rotas.

## Segurança

| Camada                       | O que tem                                                                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Autenticação**             | JWT HS256 com emissor, público, `jti` e expiração; senhas dos clientes só como hash scrypt; mesma resposta e mesmo tempo para cliente inexistente e senha errada |
| **Autorização**              | Lambda authorizer em toda rota protegida, permissão por rota, sem cache e **falha fechada**; pedido de PDF de outro cliente responde 404                         |
| **Entrada**                  | Schemas com limites em tudo, limite de tamanho do corpo, erros padronizados sem detalhes internos                                                                |
| **SSRF e HTML malicioso**    | No PDF, JavaScript desligado e nenhuma requisição de rede ou de arquivo (bloqueia `169.254.169.254`, `file://`)                                                  |
| **Dados**                    | S3 privado, criptografado, versionado, só HTTPS, links assinados que expiram; fila e tabela criptografadas                                                       |
| **Infra**                    | IAM de menor privilégio por função e por pasta do bucket; documentação com CSP restrita e Swagger UI com hash de integridade (SRI)                               |
| **Logs**                     | Estruturados em JSON no CloudWatch, **sem HTML, base64, tokens ou senhas**, com textos longos cortados                                                           |
| **Código e dependências**    | CodeQL, Semgrep, gitleaks, secretlint (antes de cada commit), npm audit, OSV-Scanner, Trivy (imagem e IaC), hadolint, cfn-lint, Dependabot                       |
| **Aplicação rodando (DAST)** | OWASP ZAP autenticado (OWASP Top 10 e API Top 10) e Schemathesis                                                                                                 |

## Logs e depuração

Todas as Lambdas gravam no **CloudWatch** em JSON (um campo por informação, pesquisável no Logs Insights):

```json
{
  "level": "info",
  "event": "pdf_job_done",
  "jobId": "3f1c...",
  "clientId": "vitrine",
  "bytes": 10234,
  "durationMs": 1840
}
```

- Uma linha por requisição (`event: request`, com rota, status e duração) e uma por etapa do PDF (`pdf_job_queued`,
  `pdf_job_done`, `pdf_job_retry`, `pdf_job_failed`).
- O logger **nunca grava** HTML, base64, tokens, senhas ou corpos de requisição, e corta textos acima de 200
  caracteres. Há teste garantindo isso.
- Nível `debug` em dev e `info` em prod (filtrado também pela AWS), com retenção de 7 dias em dev e 30 em prod.
- X-Ray em todas as funções para seguir uma requisição de ponta a ponta.

Exemplo no Logs Insights, para os pedidos de PDF que falharam:

```
fields @timestamp, jobId, clientId, errorCode | filter event = "pdf_job_failed" | sort @timestamp desc
```

## Qualidade e testes

| Tipo                       | Ferramenta                                       | O que garante                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unitários e integração** | Vitest                                           | Autenticação, authorizer, rotas, fila, idempotência e novas tentativas do PDF, falhas da AWS, logs sem dados sensíveis, documentação, bloqueio de SSRF com Chrome de verdade. Cobertura mínima de 80% |
| **Regressão E2E**          | Vitest + fetch                                   | Fluxo completo contra a API rodando: no container (DAST), em dev e em prod (só leitura) depois de cada deploy                                                                                         |
| **Mutação**                | Stryker                                          | Altera o código de propósito e confere se os testes percebem. Nota mínima 70%                                                                                                                         |
| **Contrato**               | Schemathesis                                     | Milhares de requisições geradas pelo OpenAPI: nenhum 5xx e respostas no formato documentado                                                                                                           |
| **Carga e estresse**       | k6                                               | Tempo de resposta e taxa de erro sob carga; estresse até 150 usuários                                                                                                                                 |
| **Caos**                   | Injeção de falhas + k6                           | Com 30% das chamadas falhando ou atrasando, 99% das respostas continuam controladas                                                                                                                   |
| **Estilo e commits**       | ESLint, Prettier, commitlint, husky, lint-staged | Lint e formatação antes de cada commit, Conventional Commits, tipos e testes antes de cada push                                                                                                       |

## Resiliência e contingência

- **Deploy canário em prod:** 10% do tráfego por 5 minutos; se um alarme disparar, o CodeDeploy desfaz sozinho.
- **Fila com novas tentativas e DLQ:** falha temporária na geração do PDF é repetida; depois de 3, vai para a DLQ com
  alarme e pode ser reprocessada.
- **Falhas de dependências:** novas tentativas com espera adaptativa, erro 503 com `Retry-After` e cache do segredo.
- **Backups automáticos:** versionamento do S3, restauração a qualquer ponto do DynamoDB (35 dias) e AWS Backup diário
  do bucket e da tabela com cópia em outra região; segredo replicado na região de contingência.
- **Observabilidade:** painel e alarmes de 5xx, erros, latência, DLQ e fila atrasada, com aviso por e-mail.
- **Uptime (prod):** canário do CloudWatch Synthetics chama o `GET /health` a cada 5 minutos, de fora da aplicação.
  Duas falhas seguidas (ou o canário parado) disparam o alarme `uptime`. Para ver em outra ferramenta, o Grafana
  (Grafana Cloud ou Amazon Managed Grafana) pode usar o CloudWatch como fonte de dados.
- **Engenharia do caos:** com `ChaosEnabled=true` (só dev; travado em prod), uma fração das chamadas recebe erro ou
  atraso de propósito.

Detalhes, metas de RTO/RPO e procedimentos: **[plano de contingência](docs/contingencia.md)**.

## Limitações conhecidas

Escolhas conscientes deste projeto (com o motivo e o caminho para mudar, se um dia precisar):

| Limitação                                           | Por quê                                                               | Como contornar                                                                            |
| --------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| O HTML não carrega nada de fora nem roda JavaScript | Proteção contra SSRF (o servidor não acessa URLs a pedido do cliente) | Mandar CSS inline e imagens/fontes embutidas em `data:` URI                               |
| Fontes extras ocupam ~31 MB na imagem               | Emoji e CJK são arquivos grandes                                      | Desligar com `EXTRA_FONTS=false` se não usar esses caracteres ([fonts/](fonts/README.md)) |
| HTML de no máximo 5 MB (padrão 1 MB, ajustável)     | A Lambda aceita no máximo 6 MB por chamada                            | Upload direto para o S3 com link assinado (não implementado)                              |
| O cliente consulta o status até o PDF ficar pronto  | Fluxo assíncrono simples                                              | Aviso por webhook quando terminar (não implementado)                                      |
| Primeiro PDF depois de um tempo parado é mais lento | Partida a frio da Lambda com o Chromium                               | Concorrência provisionada no worker (tem custo fixo)                                      |
| 10 PDFs ao mesmo tempo e 5–10 req/s por rota        | Controle de custo e proteção contra abuso                             | Parâmetro `PdfMaxConcurrency` e `RouteSettings`; pedir aumento de cota da conta AWS       |
| Uma região ativa                                    | Custo                                                                 | Recuperação pelos backups na `DrRegion` (ver [contingência](docs/contingencia.md))        |
| Uptime, backups e réplica do segredo só em prod     | Evitar custo fixo em dev                                              | Condição `IsProd` no `template.yaml`                                                      |

Os limites de tempo e tamanho de cada PDF estão em [Limites do PDF](#limites-do-pdf-configuráveis) e os de cada campo
em [docs/api.md](docs/api.md).

## Agentes de IA

- **Servidor MCP:** agentes (Claude, Cursor, Copilot...) usam a API como ferramentas: `html_to_pdf` (pede, espera a
  fila e devolve o link) e `generate_qrcode`. Exemplo para o Claude Code (`.mcp.json`):

  ```json
  {
    "mcpServers": {
      "html-pdf-qr": {
        "command": "node",
        "args": ["dist/mcp-server.js"],
        "env": { "API_URL": "https://...", "API_CLIENT_ID": "agente", "API_CLIENT_SECRET": "<senha>" }
      }
    }
  }
  ```

- **Revisão de PRs por IA:** um agente com ferramentas só de leitura comenta em cada PR os riscos de segurança (OWASP),
  os testes que faltam e as mudanças de infraestrutura.
- **Regras para agentes:** [AGENTS.md](AGENTS.md).

## Rodar localmente

```bash
npm install
npx husky                     # ativa os hooks do Git
cp .env.example .env
npm run hash-secret           # gera a senha de um cliente e o hash para o API_CLIENTS
# preencha JWT_SIGNING_KEY, API_CLIENTS e CHROMIUM_PATH (caminho do seu Chrome) no .env
npm run dev                   # http://localhost:3000 (documentação em http://localhost:3000/docs)
```

Localmente a fila e a tabela ficam em memória e o PDF é gerado logo depois do pedido; os arquivos vão para a pasta
`.data/`. Com Docker (mesma imagem da Lambda do PDF): `docker compose up --build`.

```bash
npm test                 # testes
npm run test:coverage    # com cobertura mínima
npm run test:mutation    # testes de mutação (Stryker)
npm run test:e2e         # regressão contra uma API rodando (E2E_BASE_URL, E2E_CLIENT_ID, E2E_CLIENT_SECRET)
npm run docs:api         # regera docs/api.md
npm run check            # lint, formatação, tipos, testes e build
```

## CI/CD

| Workflow              | Quando                       | O que faz                                                                                                                              |
| --------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **CI**                | push e PR (`dev`, `master`)  | Lint, formatação, tipos, secretlint, testes com cobertura, build, docs atualizadas, cfn-lint, `sam validate`, hadolint, imagem + Trivy |
| **Segurança**         | push, PR e semanal           | CodeQL, Semgrep, gitleaks, npm audit, OSV-Scanner, Trivy na infraestrutura                                                             |
| **DAST**              | PR para a `master`           | API em container + regressão E2E, OWASP ZAP autenticado e Schemathesis                                                                 |
| **Testes de mutação** | PR para a `master` e semanal | Stryker com nota mínima 70%                                                                                                            |
| **Carga e caos**      | semanal e manual             | k6: carga, estresse ou caos                                                                                                            |
| **Revisão por IA**    | PR                           | Comentário com riscos de segurança e testes faltando                                                                                   |
| **Deploy na AWS**     | push na `dev` e na `master`  | CI → build → `sam deploy` (canário em prod, com aprovação) → `/health` → regressão E2E                                                 |

CI, Segurança e DAST rodam sozinhos. Os outros estão **desligados**: só rodam com a variável `ACTIONS_ENABLED=true`
(o deploy também precisa de `DEPLOY_ENABLED=true`, e a revisão por IA de `AI_REVIEW_ENABLED=true`). Passo a passo:
**[plano de deploy](docs/deploy.md)**.

**Proteção das branches:** `master` e `dev` não podem ser apagadas nem receber force push. A regra está em
[`.github/rulesets/`](.github/rulesets/) e é aplicada em Settings → Rules → Rulesets → New ruleset → Import a ruleset
(o GitHub não lê essa pasta sozinho; ela documenta e permite recriar a regra).

## Tecnologias

| Área                       | Tecnologias                                                                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Código                     | Node.js 26, TypeScript (estrito), zod mini, jose (JWT), Puppeteer + @sparticuz/chromium, qrcode, AWS SDK v3 modular, esbuild                                                                   |
| AWS                        | Lambda (zip ARM e imagem Docker), API Gateway HTTP, SQS + DLQ, DynamoDB, S3, Secrets Manager, CloudWatch (logs, painel, alarmes, Synthetics), X-Ray, SNS, CodeDeploy, AWS Backup, IAM com OIDC |
| Infraestrutura como código | AWS SAM (CloudFormation), Docker, docker compose                                                                                                                                               |
| Documentação               | OpenAPI 3.1 gerado dos schemas, Swagger UI, `docs/api.md` gerado                                                                                                                               |
| Testes                     | Vitest, Stryker, Schemathesis, k6                                                                                                                                                              |
| Segurança                  | OWASP ZAP, CodeQL, Semgrep, gitleaks, secretlint, Trivy, OSV-Scanner, npm audit, hadolint, cfn-lint, Dependabot                                                                                |
| Qualidade                  | ESLint (+ plugin de segurança), Prettier, husky, lint-staged, commitlint                                                                                                                       |
| IA                         | Servidor MCP (Model Context Protocol), Claude Code na revisão de PRs, AGENTS.md                                                                                                                |

## Estrutura

```
src/
  handlers/       uma Lambda por arquivo (health, docs, token, authorizer, pdf, pdf-status, pdf-worker, qrcode)
  lib/            autenticação, respostas HTTP, logs, validação (zod mini) e engenharia do caos
  services/       PDF (pedido, fila, geração), pedidos (DynamoDB), QR Code e arquivos (S3 ou local)
  mcp/ e mcp-server.ts   cliente da API e servidor MCP para agentes de IA
  local-server.ts servidor local que imita o API Gateway e a fila
  openapi.ts      mapa da API gerado dos schemas
test/             unitários e integração; test/e2e/ regressão contra a API rodando
perf/             testes de carga, estresse e caos (k6)
docs/             rotas (gerado), plano de deploy e plano de contingência
scripts/          build (esbuild), documentação das rotas, fontes extras e hash de senhas
fonts/            fontes da Lambda do PDF (as extras são baixadas no build da imagem)
template.yaml     infraestrutura (AWS SAM)
samconfig.toml    ambientes dev e prod
Dockerfile        imagem da Lambda do PDF
```
