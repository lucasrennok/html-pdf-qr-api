// Testes de carga, estresse e resiliência com o k6 (https://k6.io).
//   PERFIL=carga     até 30 usuários simultâneos (uso normal)
//   PERFIL=estresse  sobe até 150 para achar o limite e ver a recuperação
//   PERFIL=caos      carga leve com o caos ligado: confere que as falhas são controladas
// Uso: docker run --rm --network host -v "$PWD/perf:/perf" -e BASE_URL=http://localhost:3000 \
//   -e CLIENT_ID=... -e CLIENT_SECRET=... grafana/k6 run /perf/carga.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const PERFIL = __ENV.PERFIL || 'carga';
const HEADERS = { 'Content-Type': 'application/json' };

// Respostas "controladas": sucesso ou 503/429 com o corpo de erro padronizado.
const controladas = new Rate('respostas_controladas');

const STAGES = {
  carga: [
    { duration: '30s', target: 10 },
    { duration: '1m', target: 30 },
    { duration: '30s', target: 0 },
  ],
  estresse: [
    { duration: '1m', target: 50 },
    { duration: '2m', target: 150 },
    { duration: '1m', target: 0 },
  ],
  caos: [
    { duration: '30s', target: 5 },
    { duration: '1m', target: 10 },
    { duration: '30s', target: 0 },
  ],
};

export const options = {
  scenarios: { api: { executor: 'ramping-vus', stages: STAGES[PERFIL], exec: 'usuario' } },
  thresholds:
    PERFIL === 'caos'
      ? { respostas_controladas: ['rate>0.99'] }
      : {
          'http_req_failed{rota:qrcode}': ['rate<0.01'],
          'http_req_duration{rota:qrcode}': PERFIL === 'estresse' ? ['p(95)<3000'] : ['p(95)<800'],
          // O pedido de PDF só registra e coloca na fila: precisa ser rápido.
          'http_req_duration{rota:pdf}': ['p(95)<1000'],
          checks: ['rate>0.99'],
        },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/auth/token`,
    JSON.stringify({ clientId: __ENV.CLIENT_ID, clientSecret: __ENV.CLIENT_SECRET }),
    { headers: HEADERS },
  );
  check(res, { 'token 200': (r) => r.status === 200 });
  return { token: res.json('accessToken') };
}

function registrar(res) {
  const ok = res.status >= 200 && res.status < 300;
  const falhaControlada = [429, 503].includes(res.status) && typeof res.json('error') === 'string';
  controladas.add(ok || falhaControlada);
  return ok;
}

export function usuario(data) {
  const auth = { headers: { ...HEADERS, Authorization: `Bearer ${data.token}` } };
  const qr = http.post(`${BASE_URL}/qrcode`, JSON.stringify({ text: `https://exemplo.com/${__VU}-${__ITER}` }), {
    ...auth,
    tags: { rota: 'qrcode' },
  });
  if (PERFIL === 'caos') registrar(qr);
  else check(qr, { 'qrcode 201': (r) => r.status === 201 });

  // PDF: o pedido é rápido (202); a geração acontece na fila. 1 pedido a cada 5 iterações,
  // e cada usuário confere a situação dele uma vez (sem esperar terminar).
  if (__ITER % 5 === 0) {
    const pdf = http.post(`${BASE_URL}/pdf`, JSON.stringify({ html: `<h1>Carga ${__VU}</h1>` }), {
      ...auth,
      tags: { rota: 'pdf' },
    });
    if (PERFIL === 'caos') registrar(pdf);
    else check(pdf, { 'pdf 202': (r) => r.status === 202 });
    if (pdf.status === 202) {
      const st = http.get(`${BASE_URL}${pdf.json('statusUrl')}`, { ...auth, tags: { rota: 'pdf_status' } });
      if (PERFIL === 'caos') registrar(st);
      else check(st, { 'status 200': (r) => r.status === 200 });
    }
  }
  // nosemgrep -- tempo de "pensar" do usuário simulado
  sleep(1);
}
