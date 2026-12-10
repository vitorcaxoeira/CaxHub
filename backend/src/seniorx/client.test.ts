import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOQUEIO_LOGIN_MS, TAMANHO_PAGINA_VAGAS, criarClienteSeniorX, resumoDaConexao, seniorxConfig, type HttpSeniorX } from "./client";

const ENV = {
  SENIORX_USERNAME: "rh.integracao@soeltech.com.br",
  SENIORX_PASSWORD: "senha-secreta-de-teste",
  SENIORX_TENANT: "soeltech",
  SENIORX_ACCESS_KEY: "11111111-1111-1111-1111-111111111111",
  SENIORX_SECRET: "22222222-2222-2222-2222-222222222222",
  SENIORX_CLIENT_ID: "33333333-3333-3333-3333-333333333333",
};

interface Chamada {
  method?: string;
  url: string;
  params?: any;
  data?: any;
  headers?: Record<string, string>;
}

function erroHttp(status: number, data: unknown = {}, headers: Record<string, string> = {}) {
  return Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data, headers } });
}

const tokenJson = (acesso: string, expiraS = 604800, refresh = "refresh-" + acesso) => ({ jsonToken: JSON.stringify({ access_token: acesso, refresh_token: refresh, expires_in: expiraS }) });

/** HTTP de mentira: cada resposta é uma função (chamada) => dado, ou lança. Registra tudo o que foi pedido. */
function criarHttp(responder: (c: Chamada, n: number) => unknown) {
  const chamadas: Chamada[] = [];
  const http: HttpSeniorX = {
    async request(config) {
      chamadas.push(config as Chamada);
      const dado = responder(config as Chamada, chamadas.length);
      return { status: 200, data: dado };
    },
  };
  return { http, chamadas };
}

const ehLogin = (c: Chamada) => /authentication\/(actions\/login|anonymous\/loginWithKey)$/.test(c.url);
const ehRefresh = (c: Chamada) => /actions\/refreshToken$/.test(c.url);

function cliente(responder: (c: Chamada, n: number) => unknown, relogio = { t: 1_000_000 }) {
  const { http, chamadas } = criarHttp(responder);
  const esperas: number[] = [];
  const c = criarClienteSeniorX({ http, env: ENV, agora: () => relogio.t, esperar: async (ms) => void esperas.push(ms) });
  return { c, chamadas, esperas, relogio };
}

test("o login do usuário vai pelo gateway com client_id; a consulta vai pela ponte sem client_id e com Bearer", async () => {
  const { c, chamadas } = cliente((req) => (ehLogin(req) ? tokenJson("A") : { contracts: [{ employeeId: "EMP1" }] }));
  await c.listarVagasPagina("SUSPENDED", 0).catch(() => undefined);
  const login = chamadas.find(ehLogin)!;
  assert.equal(login.url, "https://api.senior.com.br/platform/authentication/actions/login");
  assert.equal(login.headers?.client_id, ENV.SENIORX_CLIENT_ID);
  assert.deepEqual(login.data, { username: ENV.SENIORX_USERNAME, password: ENV.SENIORX_PASSWORD });
  const consulta = chamadas.find((x) => /getPersonActiveEmployees/.test(x.url))!;
  assert.match(consulta.url, /^https:\/\/platform\.senior\.com\.br\/t\/senior\.com\.br\/bridge\/1\.0\/rest\/hcm\/vacancymanagement\/queries\//);
  assert.equal(consulta.headers?.Authorization, "Bearer A");
  assert.equal(consulta.headers?.client_id, undefined);
});

test("o login por chave usa loginWithKey com tenantName", async () => {
  const { c, chamadas } = cliente((req) => (ehLogin(req) ? tokenJson("K") : { vacancies: 3 }));
  await c.totaisDeVagasAbertas();
  const login = chamadas.find(ehLogin)!;
  assert.equal(login.url, "https://api.senior.com.br/platform/authentication/anonymous/loginWithKey");
  assert.deepEqual(login.data, { accessKey: ENV.SENIORX_ACCESS_KEY, secret: ENV.SENIORX_SECRET, tenantName: "soeltech" });
});

test("o token é reaproveitado: duas consultas, um login", async () => {
  const { c, chamadas } = cliente((req) => (ehLogin(req) ? tokenJson("A") : { vacancies: 1 }));
  await c.totaisDeVagasAbertas();
  await c.totaisDeVagasAbertas();
  assert.equal(chamadas.filter(ehLogin).length, 1);
});

test("consultas em paralelo compartilham um único login", async () => {
  const { c, chamadas } = cliente((req) => (ehLogin(req) ? tokenJson("A") : { vacancies: 1 }));
  await Promise.all([c.totaisDeVagasAbertas(), c.resumoDeCurriculos(), c.contagemDeVagas()]);
  assert.equal(chamadas.filter(ehLogin).length, 1);
});

test("perto de vencer, renova pelo refresh_token sem refazer o login", async () => {
  const relogio = { t: 1_000_000 };
  const { c, chamadas } = cliente((req) => (ehLogin(req) ? tokenJson("A", 600) : ehRefresh(req) ? tokenJson("B") : { vacancies: 1 }), relogio);
  await c.totaisDeVagasAbertas();
  relogio.t += 400_000; // faltam 200 s: abaixo da margem de 5 min
  await c.totaisDeVagasAbertas();
  assert.equal(chamadas.filter(ehLogin).length, 1);
  assert.equal(chamadas.filter(ehRefresh).length, 1);
  assert.equal(chamadas[chamadas.length - 1].headers?.Authorization, "Bearer B");
});

test("se o refresh falhar, cai no login completo", async () => {
  const relogio = { t: 1_000_000 };
  let logins = 0;
  const { c, chamadas } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("L" + ++logins, 600);
    if (ehRefresh(req)) throw erroHttp(401, { message: "refresh inválido" });
    return { vacancies: 1 };
  }, relogio);
  await c.totaisDeVagasAbertas();
  relogio.t += 400_000;
  await c.totaisDeVagasAbertas();
  assert.equal(chamadas.filter(ehLogin).length, 2);
  assert.equal(chamadas[chamadas.length - 1].headers?.Authorization, "Bearer L2");
});

test("falha de login trava novas tentativas por 10 minutos (não bloqueia a conta de uma pessoa)", async () => {
  const relogio = { t: 1_000_000 };
  const { c, chamadas } = cliente((req) => {
    if (ehLogin(req)) throw erroHttp(401, { message: "Usuário e/ou senha inválido.", errorCode: "401" });
    return {};
  }, relogio);
  await assert.rejects(() => c.totaisDeVagasAbertas(), /Usuário e\/ou senha inválido/);
  const aposPrimeira = chamadas.length;

  // 9 min depois: nenhuma chamada HTTP nova, e a mensagem diz por que.
  relogio.t += BLOQUEIO_LOGIN_MS - 60_000;
  await assert.rejects(() => c.totaisDeVagasAbertas(), /suspenso/);
  assert.equal(chamadas.length, aposPrimeira);

  // Passados os 10 min, tenta de novo.
  relogio.t += 120_000;
  await assert.rejects(() => c.totaisDeVagasAbertas(), /Usuário e\/ou senha inválido/);
  assert.equal(chamadas.filter(ehLogin).length, 2);
});

test("a trava é por modo: falha do usuário não impede a chave", async () => {
  const { c } = cliente((req) => {
    if (ehLogin(req) && /actions\/login$/.test(req.url)) throw erroHttp(401, { message: "ruim" });
    return ehLogin(req) ? tokenJson("K") : { vacancies: 2 };
  });
  await assert.rejects(() => c.listarVagasPagina("FINALIZED", 0));
  assert.deepEqual(await c.totaisDeVagasAbertas(), { vacancies: 2 });
});

test("usuário com MFA ligado vira erro claro", async () => {
  const { c } = cliente((req) => (ehLogin(req) ? { mfaInfo: { temporaryToken: "x" } } : {}));
  await assert.rejects(() => c.listarVagasPagina("FINALIZED", 0), /MFA/);
});

test("401 numa consulta refaz o login uma vez e repete; o segundo 401 vira erro", async () => {
  let logins = 0;
  let consultas = 0;
  const { c } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("T" + ++logins);
    consultas++;
    if (consultas === 1) throw erroHttp(401, { message: "token expirado" });
    return { vacancies: 7 };
  });
  assert.deepEqual(await c.totaisDeVagasAbertas(), { vacancies: 7 });
  assert.equal(logins, 2);

  const dois = cliente((req) => {
    if (ehLogin(req)) return tokenJson("T");
    throw erroHttp(401, { message: "sempre 401" });
  });
  await assert.rejects(() => dois.c.totaisDeVagasAbertas(), /sempre 401/);
  assert.equal(dois.chamadas.filter(ehLogin).length, 2);
});

test("429 espera o Retry-After e tenta de novo", async () => {
  let n = 0;
  const { c, esperas } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("A");
    if (++n === 1) throw erroHttp(429, {}, { "retry-after": "7" });
    return { vacancies: 1 };
  });
  assert.deepEqual(await c.totaisDeVagasAbertas(), { vacancies: 1 });
  assert.deepEqual(esperas, [7000]);
});

test("erro 403 da API vira ErroSeniorX com status e mensagem da Senior", async () => {
  const { c } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("A");
    throw erroHttp(403, { message: "Você não tem permissão para realizar essa ação.", errorCode: "403" });
  });
  await assert.rejects(
    () => c.totaisDeVagasAbertas(),
    (e: any) => e.status === 403 && /Você não tem permissão/.test(e.message) && /openVacanciesTotals/.test(e.message)
  );
});

test("o colaborador do usuário é descoberto uma vez e vai como activeEmployeeId nas listas e no detalhe", async () => {
  const { c, chamadas } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("A");
    if (/getPersonActiveEmployees/.test(req.url)) return { contracts: [{ employeeId: "EMP-DO-RH", employeeUUID: "u" }] };
    if (/listVacancies/.test(req.url)) return { data: [], total: 0 };
    return { id: "v1" };
  });
  await c.listarVagasPagina("SUSPENDED", 0);
  await c.detalheDaVaga("v1");
  assert.equal(chamadas.filter((x) => /getPersonActiveEmployees/.test(x.url)).length, 1);
  const lista = chamadas.find((x) => /listVacancies/.test(x.url))!;
  assert.deepEqual(lista.params, { context: "HR", size: TAMANHO_PAGINA_VAGAS, page: 0, sort: -1, situation: "SUSPENDED", order: "CREATED", activeEmployeeId: "EMP-DO-RH" });
  const detalhe = chamadas.find((x) => /getVacancy$/.test(x.url))!;
  assert.deepEqual(detalhe.params, { vacancyId: "v1", context: "HR", activeEmployeeId: "EMP-DO-RH" });
});

test("usuário sem colaborador vinculado dá erro claro", async () => {
  const { c } = cliente((req) => (ehLogin(req) ? tokenJson("A") : { contracts: [] }));
  await assert.rejects(() => c.listarVagasPagina("FINALIZED", 0), /colaborador vinculado/);
});

test("listarTodasVagas pagina até uma página incompleta e junta tudo", async () => {
  const paginas = [Array.from({ length: TAMANHO_PAGINA_VAGAS }, (_, i) => ({ id: "a" + i })), Array.from({ length: TAMANHO_PAGINA_VAGAS }, (_, i) => ({ id: "b" + i })), [{ id: "c0" }, { id: "c1" }]];
  const { c } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("A");
    if (/getPersonActiveEmployees/.test(req.url)) return { contracts: [{ employeeId: "E" }] };
    return { data: paginas[req.params.page] ?? [], total: 42 };
  });
  const todas = await c.listarTodasVagas("CANCELED");
  assert.equal(todas.length, TAMANHO_PAGINA_VAGAS * 2 + 2);
});

test("lista vazia (IN_PROGRESS devolve {}) vira lista vazia, sem erro", async () => {
  const { c } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("A");
    if (/getPersonActiveEmployees/.test(req.url)) return { contracts: [{ employeeId: "E" }] };
    return {};
  });
  assert.deepEqual(await c.listarTodasVagas("IN_PROGRESS"), []);
});

test("listarRequisicoes pagina enquanto isMoreItemsAvailable", async () => {
  const { c } = cliente((req) => {
    if (ehLogin(req)) return tokenJson("A");
    return req.params.page === 0 ? { requisitions: [{ id: "r1" }, { id: "r2" }], isMoreItemsAvailable: true } : { requisitions: [{ id: "r3" }], isMoreItemsAvailable: false };
  });
  assert.deepEqual((await c.listarRequisicoes()).map((r) => r.id), ["r1", "r2", "r3"]);
});

test("a configuração: cada modo só vale com todas as suas variáveis", () => {
  assert.equal(seniorxConfig({}).usuario, null);
  assert.equal(seniorxConfig({ SENIORX_USERNAME: "a" }).usuario, null);
  assert.equal(seniorxConfig({ SENIORX_TENANT: "t", SENIORX_ACCESS_KEY: "k" }).chave, null);
  assert.ok(seniorxConfig(ENV).usuario && seniorxConfig(ENV).chave);
});

test("o resumo da conexão para a tela nunca contém senha, segredo ou chave", () => {
  const texto = JSON.stringify(resumoDaConexao(ENV));
  for (const segredo of [ENV.SENIORX_PASSWORD, ENV.SENIORX_SECRET, ENV.SENIORX_ACCESS_KEY, ENV.SENIORX_CLIENT_ID, ENV.SENIORX_USERNAME]) {
    assert.ok(!texto.includes(segredo), `vazou: ${segredo}`);
  }
});
