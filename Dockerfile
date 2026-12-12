# Imagem da Lambda do PDF (a única com o Chromium). As outras Lambdas são zip leves.
# Base oficial da AWS para Node.js 22, com o runtime da Lambda embutido.
# Fixada pela versão; o Dependabot propõe as atualizações (.github/dependabot.yml).
# nosemgrep: dockerfile-source-not-pinned
FROM public.ecr.aws/lambda/nodejs:22 AS build
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
# Gera os bundles e deixa em node_modules só o que roda na imagem (Chromium e Puppeteer).
RUN npm run build && npm prune --omit=dev --ignore-scripts

# nosemgrep: dockerfile-source-not-pinned
FROM public.ecr.aws/lambda/nodejs:22
ENV NODE_ENV=production
COPY --from=build /build/node_modules ${LAMBDA_TASK_ROOT}/node_modules
COPY --from=build /build/dist/worker/ ${LAMBDA_TASK_ROOT}/
# Servidor local (usado só pelo docker compose e pelos testes de segurança no CI).
COPY --from=build /build/dist/local-server.js ${LAMBDA_TASK_ROOT}/local-server.js
# Usuário sem privilégios (a Lambda já roda assim; vale também para o container local).
USER 1001
CMD ["index.main"]
