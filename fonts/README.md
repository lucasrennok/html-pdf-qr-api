# Fontes da Lambda do PDF

O Chromium da Lambda vem só com a **Open Sans** (latim com acentos, grego, cirílico e hebraico). Tudo o que estiver
nesta pasta vai para `/var/task/fonts` na imagem, onde o Chromium procura fontes automaticamente. O HTML não precisa
embutir nada: o Chrome usa cada fonte só quando o texto tem um caractere que a Open Sans não tem.

## Fontes extras (opcional, ligado por padrão)

Com `EXTRA_FONTS=true` (padrão), o build da imagem roda `scripts/fetch-fonts.mjs`, que baixa para `fonts/extra/`
(fora do git) fontes Noto com versão fixa e hash conferido:

| Fonte                | Para quê                        | Tamanho |
| -------------------- | ------------------------------- | ------- |
| Noto Color Emoji     | emoji 😀                        | 10 MB   |
| Noto Sans CJK        | chinês, japonês e coreano       | 19 MB   |
| Noto Sans Arabic     | árabe                           | 0,5 MB  |
| Noto Sans Devanagari | hindi e outras línguas da Índia | 0,5 MB  |
| Noto Sans Thai       | tailandês                       | 0,1 MB  |
| Noto Sans Math       | símbolos matemáticos e técnicos | 1 MB    |

São cerca de 31 MB a mais na imagem (não muda o tamanho do HTML nem o custo por PDF). Para uma imagem menor, sem esses
caracteres:

- **AWS:** em `template.yaml`, no `Metadata` da `PdfWorkerFunction`, troque `EXTRA_FONTS: 'true'` por `'false'`.
- **Docker local:** `docker compose build --build-arg EXTRA_FONTS=false`.

## Suas próprias fontes (opcional)

Coloque arquivos `.ttf`, `.otf` ou `.ttc` nesta pasta (fora de `extra/`) e use o nome da família no CSS
(`font-family: 'Minha Fonte'`). Confira a licença da fonte antes de publicar.

Também dá para embutir uma fonte só num documento, com `@font-face` e `data:` no próprio HTML. Funciona sem mudar a
imagem, mas aumenta o tamanho do HTML (limite em `MAX_HTML_KB`).
