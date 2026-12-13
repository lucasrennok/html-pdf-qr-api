# Plano de deploy

## Ambientes

|                  | dev                                                            | prod                                                                           |
| ---------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Branch           | `dev`                                                          | `master`                                                                       |
| Stack            | `html-pdf-qr-api-dev`                                          | `html-pdf-qr-api-prod`                                                         |
| Publicação       | automática a cada push                                         | automática a cada merge, com **aprovação manual** no ambiente `prod` do GitHub |
| Estratégia       | tudo de uma vez (`AllAtOnce`)                                  | **canário**: 10% do tráfego por 5 minutos, depois 100%                         |
| Volta automática | —                                                              | se o alarme de 5xx da API ou de erros das Lambdas disparar durante o canário   |
| Caos             | pode ser ligado (`ChaosEnabled=true`)                          | sempre desligado (trava no código)                                             |
| Backups          | versionamento do S3 e restauração do DynamoDB a qualquer ponto | + AWS Backup diário (bucket e tabela), 35 dias, cópia em outra região          |
| Logs             | nível `debug`, 7 dias                                          | nível `info`, 30 dias                                                          |

Cada ambiente tem a própria API, Lambdas, fila, tabela, bucket, segredo, alarmes e painel. Nada é compartilhado.

## Fluxo de uma mudança

1. Branch a partir da `dev`, commits em Conventional Commits (o commitlint confere).
2. Antes do commit: ESLint, Prettier e secretlint (husky + lint-staged). Antes do push: tipos e testes.
3. PR para a `dev`: **CI** (lint, tipos, testes, build, documentação das rotas atualizada, template, imagem + Trivy),
   **Segurança** (CodeQL, Semgrep, gitleaks, npm audit, OSV, Trivy IaC) e **Revisão por IA**.
4. Merge na `dev`: **Deploy** em dev → teste do `/health` → **regressão E2E completa** contra dev.
5. PR da `dev` para a `master`: tudo do passo 3 + **DAST** (ZAP, Schemathesis e regressão E2E contra o container) e
   **testes de mutação**.
6. Merge na `master`: CI → aprovação manual → `sam deploy` em prod com **canário** → `/health` → regressão E2E
   **só de leitura** (não cria arquivos em prod).

## Como o build funciona

1. `npm run build` (esbuild) gera um arquivo minificado por Lambda leve em `dist/lambdas/<nome>/index.mjs`, só com o
   código que cada uma usa, e o da Lambda do PDF em `dist/worker/`.
2. `sam build` empacota os zips (a partir de `dist/lambdas`) e monta a imagem Docker da Lambda do PDF (`Dockerfile`).
3. `sam deploy` envia os zips para o S3, a imagem para o ECR e atualiza o stack.

Do próprio computador: `npm run build && sam build && sam deploy --config-env dev`.

## Pré-requisitos (uma vez)

1. **IAM / OIDC:** provedor OIDC `token.actions.githubusercontent.com` e um papel por ambiente, com confiança restrita a
   `repo:lucasrennok/htmlStrToPdfBase64:environment:dev` (e `:prod`). Permissões: CloudFormation, Lambda, API Gateway,
   S3, ECR, SQS, DynamoDB, IAM (só para os papéis do stack), Secrets Manager, CloudWatch, SNS, CodeDeploy e AWS Backup.
2. **GitHub → Environments:** `dev` e `prod` (em `prod`, exigir revisor). Em cada um:
   - variáveis `AWS_ROLE_ARN` e `AWS_REGION`;
   - segredos `E2E_CLIENT_ID` e `E2E_CLIENT_SECRET` (cliente usado na regressão pós-deploy).
3. **GitHub → Variables (repositório):** `ACTIONS_ENABLED=true`, `DEPLOY_ENABLED=true` e, se quiser a revisão por IA,
   `AI_REVIEW_ENABLED=true` + segredo `ANTHROPIC_API_KEY`.
4. **Clientes da API:** depois do primeiro deploy, gere a senha e o hash com `npm run hash-secret` e adicione no
   segredo `html-pdf-qr-api/<ambiente>/auth` (campo `clients`).
5. **Alarmes por e-mail:** `sam deploy --config-env prod --parameter-overrides "Stage=prod AlarmEmail=voce@exemplo.com"`
   (confirme a inscrição no e-mail que a AWS mandar). Em prod também é criado o canário de uptime
   (`hpq-prod-uptime`), que chama o `/health` a cada 5 minutos e avisa pelo mesmo e-mail se a API cair.
   e confirme a assinatura recebida.

## Parâmetros de escala (sem mudar código)

| Parâmetro                 | Padrão                                | Quando mexer                                                                       |
| ------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------- |
| `PdfMaxConcurrency`       | 10                                    | alarme `pdf-fila-atrasada` disparando: aumente (os pedidos a mais esperam na fila) |
| `PdfWorkerTimeout`        | 120 s                                 | PDFs muito grandes ou complexos: até 900 s (15 minutos)                            |
| `MaxHtmlKilobytes`        | 1024 (1 MB)                           | tamanho máximo do HTML; máximo 5120 (5 MB), limite da Lambda                       |
| `PdfRenderTimeoutSeconds` | 90 s                                  | tempo máximo do Chrome por PDF; deixe `PdfWorkerTimeout` 30 s acima                |
| `PdfMaxMegabytes`         | 50 MB                                 | tamanho máximo de cada PDF (acima disso: `PDF_TOO_LARGE`)                          |
| `PdfWorkerMemory`         | 2048 MB                               | aumente junto com `PdfMaxMegabytes` para PDFs muito grandes                        |
| `FileRetentionDays`       | 7                                     | quanto tempo os PDFs, QR Codes e pedidos ficam guardados                           |
| `TokenTtlSeconds`         | 900                                   | menor = mais seguro, mais chamadas de token                                        |
| Limites do API Gateway    | 10 req/s (token: 2; pedido de PDF: 5) | `RouteSettings` no `template.yaml`                                                 |

## Voltar uma versão (rollback)

- **Automático:** durante o canário, qualquer alarme desfaz o deploy (CodeDeploy).
- **Manual, rápido:** reverter o commit na `master` (`git revert`) e deixar o CD publicar.
- **Manual, imediato:** no console do Lambda, apontar o alias `live` para a versão anterior (cada deploy publica uma
  versão numerada).
