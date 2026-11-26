# htmlStrToPdfBase64

Converte uma **string de HTML** em um **PDF** e devolve o conteúdo em
**base64** — útil para gerar PDFs sob demanda e mandar por API, email ou salvar
em banco sem lidar com arquivos no disco.

A renderização usa o **Puppeteer** (Chromium headless), então o PDF sai com o
mesmo visual de um navegador moderno (CSS, web fonts, flex/grid etc.). A versão
antiga usava `html-pdf`, que depende do PhantomJS (descontinuado).

## :package: Instalação

Requer **Node.js 18+**.

```sh
npm install
```

> O `npm install` baixa uma versão do Chromium usada pelo Puppeteer (~alguns
> MB). Em servidores Linux pode ser preciso instalar bibliotecas do sistema;
> veja a [documentação do Puppeteer](https://pptr.dev/troubleshooting).

## :rocket: Como usar

### Linha de comando

```sh
# HTML de exemplo -> imprime o base64 na tela
node index.js

# Converter um arquivo .html
node index.js entrada.html

# Converter e também salvar o PDF decodificado
node index.js entrada.html saida.pdf
```

### Como módulo

```js
const { htmlToPdfBase64 } = require("./index");

const html = "<html><body><h1>Olá!</h1></body></html>";

const base64 = await htmlToPdfBase64(html, {
  format: "A4",
  printBackground: true,
  margin: { top: "1in", right: "1in", bottom: "1in", left: "1in" },
});

console.log(base64); // string base64 do PDF
```

## :gear: Opções

O segundo parâmetro de `htmlToPdfBase64` é repassado para
[`page.pdf()`](https://pptr.dev/api/puppeteer.pdfoptions) do Puppeteer. As mais
úteis: `format` (`A4`, `Letter`...), `landscape`, `printBackground`, `margin`,
`scale` e `displayHeaderFooter`.

## :bulb: Dica

Para transformar o base64 de volta em arquivo:

```js
const fs = require("fs");
fs.writeFileSync("saida.pdf", Buffer.from(base64, "base64"));
```
