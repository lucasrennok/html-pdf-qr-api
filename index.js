"use strict";

const fs = require("fs/promises");
const puppeteer = require("puppeteer");

/**
 * Converte uma string de HTML em um PDF e devolve o conteúdo em base64.
 *
 * @param {string} htmlContent  HTML a ser renderizado.
 * @param {object} [pdfOptions] Opções do PDF (repassadas para page.pdf()).
 * @returns {Promise<string>}   O PDF codificado em base64.
 */
async function htmlToPdfBase64(htmlContent, pdfOptions = {}) {
  if (typeof htmlContent !== "string" || htmlContent.trim() === "") {
    throw new Error("htmlContent deve ser uma string de HTML não vazia.");
  }

  const options = {
    format: "A4",
    printBackground: true,
    margin: { top: "1in", right: "1in", bottom: "1in", left: "1in" },
    ...pdfOptions,
  };

  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage();
    // waitUntil networkidle0 garante que imagens/estilos externos carreguem.
    await page.setContent(htmlContent, { waitUntil: "networkidle0" });
    const pdfBuffer = await page.pdf(options);
    return Buffer.from(pdfBuffer).toString("base64");
  } finally {
    await browser.close();
  }
}

module.exports = { htmlToPdfBase64 };

// --------------------------------------------------------------------------
// Execução direta: `node index.js [arquivo.html] [saida.pdf]`
//   - sem argumentos: usa um HTML de exemplo
//   - 1º argumento: caminho de um arquivo .html para converter
//   - 2º argumento: se informado, salva o PDF decodificado nesse caminho
// --------------------------------------------------------------------------
async function main() {
  const [inputPath, outputPath] = process.argv.slice(2);

  const htmlContent = inputPath
    ? await fs.readFile(inputPath, "utf-8")
    : "<html><body><h1>Hello, world!</h1></body></html>";

  const base64String = await htmlToPdfBase64(htmlContent);
  console.log(base64String);

  if (outputPath) {
    await fs.writeFile(outputPath, Buffer.from(base64String, "base64"));
    console.error(`PDF salvo em: ${outputPath}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Erro ao gerar o PDF:", error.message);
    process.exitCode = 1;
  });
}
