# Plano de contingência

## Objetivos

|                                   | Meta                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **RTO** (tempo para voltar ao ar) | 1 hora na mesma região; 4 horas em outra região                                                                |
| **RPO** (perda máxima de dados)   | minutos para os pedidos (DynamoDB com restauração a qualquer ponto); 24 horas para os arquivos (backup diário) |

As Lambdas não guardam estado. Os dados persistentes são os arquivos no S3 (PDFs e QR Codes, temporários), os pedidos
de PDF no DynamoDB (expiram em 7 dias) e o segredo de autenticação.

## O que protege o quê

| Risco                                                          | Proteção                                                                                     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Deploy com defeito                                             | Canário em prod com volta automática por alarme; versões e alias `live` para voltar na hora  |
| Falha na geração do PDF                                        | Fila tenta de novo até 3 vezes; depois, DLQ com alarme (nada se perde)                       |
| Muitos pedidos de PDF de uma vez                               | Ficam na fila e são processados no ritmo de `PdfMaxConcurrency`                              |
| Arquivo apagado ou sobrescrito                                 | Versionamento do S3 (versões antigas por 30 dias)                                            |
| Registro de pedido apagado ou corrompido                       | Restauração do DynamoDB a qualquer ponto dos últimos 35 dias                                 |
| Perda do bucket, da tabela ou da região                        | AWS Backup diário do bucket e da tabela (35 dias) com **cópia em outra região** (`DrRegion`) |
| Perda do segredo                                               | Réplica do segredo na região de contingência                                                 |
| Pico de uso                                                    | Escala automática das Lambdas, limite por rota no API Gateway, fila para os PDFs             |
| Dependência lenta ou fora (S3, SQS, DynamoDB, Secrets Manager) | Novas tentativas com espera adaptativa, cache do segredo, erro 503 com `Retry-After`         |
| Falha no authorizer                                            | Falha fechada: nega o acesso em vez de liberar                                               |
| Abuso ou força bruta                                           | Limite de 2 req/s na rota de token, mesma resposta para cliente inexistente e senha errada   |

## Procedimentos

### 1. Erros 5xx ou latência alta (alarme)

1. Abra o painel `html-pdf-qr-api-<ambiente>` no CloudWatch e veja qual função e qual rota.
2. Nos logs (Logs Insights), filtre por `level = "error"` e pelo `requestId` da resposta com erro.
3. Se começou depois de um deploy: volte o alias `live` para a versão anterior ou reverta o commit.
4. Se é uma dependência da AWS: veja o AWS Health Dashboard; a API já responde 503 com `Retry-After`.

### 1b. API fora do ar (alarme `uptime`)

1. No CloudWatch, abra **Synthetics Canaries** → `hpq-prod-uptime` e veja o erro das últimas execuções
   (status, tempo de resposta e mensagem).
2. Compare com o painel: se as Lambdas não recebem chamadas, o problema está antes delas (API Gateway, região).
3. Siga o procedimento 1 se for erro da aplicação, ou o 4 se a região estiver fora do ar.

### 2. Pedidos de PDF na DLQ (alarme `pdf-dlq`) ou fila atrasada (`pdf-fila-atrasada`)

1. Veja o motivo nos logs: `filter event = "pdf_job_retry" or event = "pdf_job_failed"`.
2. Corrija a causa: para `RENDER_FAILED` em PDFs pesados, aumente `PdfRenderTimeoutSeconds` e `PdfWorkerTimeout`;
   para `PDF_TOO_LARGE`, `PdfMaxMegabytes` (e `PdfWorkerMemory`); para fila atrasada, `PdfMaxConcurrency`.
3. No console do SQS, abra a fila `html-pdf-qr-api-<ambiente>-pdf-dlq` e use **Start DLQ redrive** para devolver as
   mensagens à fila principal. O processamento é idempotente: pedidos já concluídos são ignorados.

### 3. Restaurar dados

- **Arquivo apagado há pouco:** restaure a versão anterior do objeto (versionamento do S3).
- **Pedidos (DynamoDB):** restaure a tabela para um ponto no tempo (gera uma tabela nova) e aponte `JOBS_TABLE` para
  ela.
- **Bucket inteiro:** AWS Backup → Protected resources → bucket → Restore (para um bucket novo), e aponte
  `FILES_BUCKET` para ele.

### 4. Região fora do ar

1. Na região de contingência, o segredo já existe (réplica) e há cópias dos backups.
2. `sam deploy --config-env prod --region <DrRegion>` (o stack sobe igual, em minutos).
3. Restaure os backups mais recentes do bucket e da tabela.
4. Troque o endereço da API nos clientes (ou no DNS, se houver domínio próprio).

### 5. Vazamento de credencial

- **Senha de um cliente:** remova o cliente do segredo e crie outro com `npm run hash-secret`.
- **Chave de assinatura:** gere outra no Secrets Manager (todos os tokens antigos deixam de valer na hora).
- **Credencial no Git:** revogue primeiro, depois limpe o histórico. O gitleaks e o push protection do GitHub barram
  a maioria dos casos antes do push.

## Engenharia do caos (testar o plano)

O plano só vale se for testado. A cada mês (ou antes de uma mudança grande), em **dev**:

1. **Falhas na aplicação:** `sam deploy --config-env dev --parameter-overrides "Stage=dev ChaosEnabled=true ChaosRate=0.2"`.
   20% das chamadas recebem erro 503 ou atraso de 3 s.
2. Rode o workflow **Carga e caos** com o perfil `caos` (ou o k6 local). Critério: 99% das respostas são sucesso ou
   falha **controlada** (503/429 com corpo padronizado), nenhuma 500.
3. **Fila:** derrube a Lambda do PDF por alguns minutos (concorrência 0) e confira que os pedidos esperam na fila e
   são processados quando ela volta.
4. Confira se os alarmes dispararam e chegaram por e-mail, e se o painel e os logs mostram o problema.
5. **Restauração:** restaure um backup do S3 num bucket novo e a tabela para um ponto no tempo.
6. Desligue o caos (`ChaosEnabled=false`) e registre o que aprendeu.

No código, o caos tem uma trava: com `STAGE=prod` ele fica desligado mesmo se configurado.
