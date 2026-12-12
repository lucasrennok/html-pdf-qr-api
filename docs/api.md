# Rotas da API

> Gerado automaticamente por `npm run docs:api` a partir dos schemas das rotas. Não edite à mão.
> Versão interativa: `GET /docs` (Swagger UI) e o mapa completo em `GET /openapi.json`.

Gera PDFs a partir de HTML (em segundo plano) e QR Codes. Os arquivos ficam no S3 e saem por links temporários.

**Como usar:** 1) `POST /auth/token` com o id e a senha do cliente; 2) clique em **Authorize** e cole o
`accessToken`; 3) chame as rotas. O token vale 15 minutos.

**PDF:** `POST /pdf` responde na hora com um `jobId`; consulte `GET /pdf/{jobId}` até `status = done` e baixe
pelo `url`.

## GET `/health`

Situação da API.

**Autenticação:** pública

**Respostas:**

| Status | Descrição |
| ------ | --------- |
| 200    | OK        |

**Resposta de sucesso:**

| Campo    | Tipo   | Obrigatório | Padrão | Regras      | Descrição |
| -------- | ------ | ----------- | ------ | ----------- | --------- |
| `status` | string | sim         |        | sempre `ok` |           |
| `stage`  | string | sim         |        |             |           |

## POST `/auth/token`

Gera um token de acesso (expira em minutos).

**Autenticação:** pública

**Corpo (JSON):**

| Campo          | Tipo   | Obrigatório | Padrão | Regras                                  | Descrição        |
| -------------- | ------ | ----------- | ------ | --------------------------------------- | ---------------- |
| `clientId`     | string | sim         |        | mín. 3 caracteres; máx. 64 caracteres   | Id do cliente    |
| `clientSecret` | string | sim         |        | mín. 16 caracteres; máx. 256 caracteres | Senha do cliente |

**Respostas:**

| Status | Descrição                                            |
| ------ | ---------------------------------------------------- |
| 200    | Token emitido                                        |
| 400    | Dados inválidos                                      |
| 401    | Sem token ou credenciais inválidas                   |
| 413    | Corpo grande demais                                  |
| 415    | Envie application/json                               |
| 429    | Limite de requisições atingido                       |
| 503    | Serviço temporariamente indisponível (tente de novo) |

**Resposta de sucesso:**

| Campo         | Tipo    | Obrigatório | Padrão | Regras          | Descrição            |
| ------------- | ------- | ----------- | ------ | --------------- | -------------------- |
| `accessToken` | string  | sim         |        |                 |                      |
| `tokenType`   | string  | sim         |        | sempre `Bearer` |                      |
| `expiresIn`   | integer | sim         |        |                 | Segundos até expirar |
| `scope`       | string  | sim         |        |                 |                      |

## POST `/pdf`

Pede um PDF a partir de HTML (gerado em segundo plano). Responde 202 com o jobId. O HTML não carrega recursos externos nem executa JavaScript.

**Autenticação:** token (`Authorization: Bearer <accessToken>`)

**Corpo (JSON):**

| Campo             | Tipo    | Obrigatório | Padrão     | Regras                    | Descrição                                                               |
| ----------------- | ------- | ----------- | ---------- | ------------------------- | ----------------------------------------------------------------------- |
| `html`            | string  | sim         |            | mín. 1 caracteres         | HTML a converter. Recursos externos não são carregados (use data: URI). |
| `format`          | string  | não         | `"A4"`     | `A4`, `Letter`, `Legal`   |                                                                         |
| `landscape`       | boolean | não         | `false`    |                           |                                                                         |
| `printBackground` | boolean | não         | `true`     |                           |                                                                         |
| `margin`          | string  | não         | `"normal"` | `none`, `small`, `normal` |                                                                         |

**Respostas:**

| Status | Descrição                                            |
| ------ | ---------------------------------------------------- |
| 202    | Pedido registrado                                    |
| 400    | Dados inválidos                                      |
| 401    | Sem token ou credenciais inválidas                   |
| 403    | Token inválido, expirado ou sem permissão            |
| 413    | Corpo grande demais                                  |
| 415    | Envie application/json                               |
| 429    | Limite de requisições atingido                       |
| 503    | Serviço temporariamente indisponível (tente de novo) |

**Resposta de sucesso:**

| Campo       | Tipo   | Obrigatório | Padrão | Regras          | Descrição                    |
| ----------- | ------ | ----------- | ------ | --------------- | ---------------------------- |
| `jobId`     | string | sim         |        | uuid            |                              |
| `status`    | string | sim         |        | sempre `queued` |                              |
| `statusUrl` | string | sim         |        |                 | Rota para consultar o pedido |

## GET `/pdf/{jobId}`

Situação do pedido de PDF (e o link quando pronto).

**Autenticação:** token (`Authorization: Bearer <accessToken>`)

**Parâmetro** `jobId` (path): uuid

**Respostas:**

| Status | Descrição                                            |
| ------ | ---------------------------------------------------- |
| 200    | Situação do pedido                                   |
| 400    | Dados inválidos                                      |
| 401    | Sem token ou credenciais inválidas                   |
| 403    | Token inválido, expirado ou sem permissão            |
| 404    | Não encontrado                                       |
| 429    | Limite de requisições atingido                       |
| 503    | Serviço temporariamente indisponível (tente de novo) |

**Resposta de sucesso:**

| Campo       | Tipo    | Obrigatório | Padrão | Regras                                   | Descrição                                     |
| ----------- | ------- | ----------- | ------ | ---------------------------------------- | --------------------------------------------- |
| `jobId`     | string  | sim         |        | uuid                                     |                                               |
| `status`    | string  | sim         |        | `queued`, `processing`, `done`, `failed` |                                               |
| `createdAt` | string  | sim         |        |                                          |                                               |
| `updatedAt` | string  | sim         |        |                                          |                                               |
| `url`       | string  | não         |        |                                          | Link temporário do PDF (quando status = done) |
| `expiresIn` | integer | não         |        |                                          |                                               |
| `bytes`     | integer | não         |        |                                          |                                               |
| `errorCode` | string  | não         |        |                                          | Motivo (quando status = failed)               |

## POST `/qrcode`

Gera um QR Code, salva no S3 e devolve um link temporário.

**Autenticação:** token (`Authorization: Bearer <accessToken>`)

**Corpo (JSON):**

| Campo                  | Tipo    | Obrigatório | Padrão      | Regras                                  | Descrição    |
| ---------------------- | ------- | ----------- | ----------- | --------------------------------------- | ------------ |
| `text`                 | string  | sim         |             | mín. 1 caracteres; máx. 2000 caracteres | Texto ou URL |
| `size`                 | integer | não         | `350`       | mín. 128; máx. 1024                     |              |
| `margin`               | integer | não         | `2`         | mín. 0; máx. 10                         |              |
| `errorCorrectionLevel` | string  | não         | `"M"`       | `L`, `M`, `Q`, `H`                      |              |
| `darkColor`            | string  | não         | `"#000000"` | formato `^#[0-9a-fA-F]{6}$`             |              |
| `lightColor`           | string  | não         | `"#ffffff"` | formato `^#[0-9a-fA-F]{6}$`             |              |
| `includeBase64`        | boolean | não         | `false`     |                                         |              |

**Respostas:**

| Status | Descrição                                            |
| ------ | ---------------------------------------------------- |
| 201    | QR Code criado                                       |
| 400    | Dados inválidos                                      |
| 401    | Sem token ou credenciais inválidas                   |
| 403    | Token inválido, expirado ou sem permissão            |
| 413    | Corpo grande demais                                  |
| 415    | Envie application/json                               |
| 429    | Limite de requisições atingido                       |
| 503    | Serviço temporariamente indisponível (tente de novo) |

**Resposta de sucesso:**

| Campo       | Tipo    | Obrigatório | Padrão | Regras | Descrição              |
| ----------- | ------- | ----------- | ------ | ------ | ---------------------- |
| `key`       | string  | sim         |        |        |                        |
| `url`       | string  | sim         |        |        | Link temporário do PNG |
| `expiresIn` | integer | sim         |        |        |                        |
| `pngBase64` | string  | não         |        |        |                        |

## Erros

Todos os erros têm o mesmo formato: `{ "error": "CODIGO", "message": "texto", "requestId": "..." }`.
Erros 503 trazem o cabeçalho `Retry-After` (temporário: tente de novo).
