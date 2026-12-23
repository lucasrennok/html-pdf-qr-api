# Imagem da Lambda do PDF (a única com o Chromium). As outras Lambdas são zip leves.
# Base oficial da AWS para Node.js 26, com o runtime da Lambda embutido.
# Fixada pela versão; o Dependabot propõe as atualizações (.github/dependabot.yml).
# nosemgrep: dockerfile-source-not-pinned
FROM public.ecr.aws/lambda/nodejs:26 AS build
# Fontes extras (emoji, CJK, árabe, hindi, tailandês, símbolos). false = imagem ~31 MB menor.
ARG EXTRA_FONTS=true
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
# Gera os bundles e deixa em node_modules só o que roda na imagem (Chromium e Puppeteer).
RUN npm run build && npm prune --omit=dev --ignore-scripts
# Fontes: as da pasta fonts/ (suas) e, se ligado, as extras baixadas com hash conferido.
COPY fonts ./fonts
RUN if [ "$EXTRA_FONTS" = "true" ]; then node scripts/fetch-fonts.mjs; else rm -rf fonts/extra; fi

# nosemgrep: dockerfile-source-not-pinned
FROM public.ecr.aws/lambda/nodejs:26
ENV NODE_ENV=production
# Avisa o @sparticuz/chromium que a base é Amazon Linux 2023: sem isso, fora da Lambda gerenciada,
# ele não extrai as bibliotecas de que o Chromium precisa e o PDF nunca fica pronto.
ENV AWS_LAMBDA_JS_RUNTIME=nodejs26.x
# Correções de segurança do sistema que ainda não chegaram na imagem base. O npm sai
# porque a imagem final só executa os bundles (e ele traz dependências próprias).
# hadolint ignore=DL3039
RUN dnf upgrade -y --releasever=latest \
  && dnf clean all \
  && rm -rf /var/lang/lib/node_modules/npm /var/lang/bin/npm /var/lang/bin/npx
COPY --from=build /build/node_modules ${LAMBDA_TASK_ROOT}/node_modules
COPY --from=build /build/dist/worker/ ${LAMBDA_TASK_ROOT}/
# O Chromium da Lambda procura fontes em /var/task/fonts (= ${LAMBDA_TASK_ROOT}/fonts).
COPY --from=build /build/fonts/ ${LAMBDA_TASK_ROOT}/fonts/
# Servidor local (usado só pelo docker compose e pelos testes de segurança no CI).
COPY --from=build /build/dist/local-server.js ${LAMBDA_TASK_ROOT}/local-server.js
# Usuário sem privilégios (a Lambda já roda assim; vale também para o container local).
USER 1001
CMD ["index.main"]
