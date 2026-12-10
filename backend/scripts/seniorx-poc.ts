// Prova de conceito da integração com a Senior X Platform (Recrutamento e Seleção). SÓ LEITURA: nada em banco, nada em tela.
// Plano: C:\Users\Vitor Caxoeira\.claude\plans\ (Fase 1) e nota do vault "caxhub-integracao-senior-x-recrutamento".
//
// Rodar: node_modules/.bin/ts-node --transpile-only scripts/seniorx-poc.ts [--saida <pasta>]   (nunca npx — trava no Windows)
//       com --pdi: sonda o PDI (Gestão de desempenho) na API interna do HCM, hcm-api.senior.com.br/frontend-api, SÓ LEITURA
//       (POST do filtro da tela "Manutenção dos PDIs" e GETs). Plano do módulo de Treinamento, Fase 0b.
//
// DOIS MODOS de login (um único login por execução, SEM retentativa: falhas em série bloqueiam o usuário):
//  - USUÁRIO  (SENIORX_USERNAME + SENIORX_PASSWORD): login de um usuário de RH com colaborador vinculado. É o único que enxerga a lista
//    de vagas, etapas e candidatos (a API confere o activeEmployeeId com o usuário autenticado). O MFA do usuário precisa estar desligado.
//  - CHAVE    (SENIORX_TENANT + SENIORX_ACCESS_KEY + SENIORX_SECRET): chave de aplicação. Só agregados, indicadores e requisições de pessoal.
// SENIORX_CLIENT_ID (app aprovado em api.xplatform.com.br) faz o login passar pelo gateway api.senior.com.br. Consultas vão sempre pela
// ponte direta da plataforma (SENIORX_BASE_URL), porque as APIs de vagas são privadas e não estão no app do portal.
//
// Privacidade: nunca imprime token nem senha. Dado de candidato aparece só como ESTRUTURA (chaves e tamanhos); com --saida <pasta> as
// respostas completas vão para arquivos (use o scratchpad, nunca o repositório: tem dado pessoal).
import "dotenv/config";
import axios, { AxiosError } from "axios";
import fs from "fs";
import path from "path";

const CLIENT_ID = (process.env.SENIORX_CLIENT_ID || "").trim();
const USERNAME = (process.env.SENIORX_USERNAME || "").trim();
const PASSWORD = process.env.SENIORX_PASSWORD || "";
// --chave força o modo chave mesmo com usuário no .env (para comparar os dois modos).
const MODO_USUARIO = Boolean(USERNAME && PASSWORD) && !process.argv.includes("--chave");
const BASE = (process.env.SENIORX_BASE_URL || "https://platform.senior.com.br/t/senior.com.br/bridge/1.0/rest").replace(/\/+$/, "");
const GATEWAY = "https://api.senior.com.br";
const idxSaida = process.argv.indexOf("--saida");
const PASTA_SAIDA = idxSaida >= 0 ? process.argv[idxSaida + 1] : "";

function exigir(nome: string): string {
  const v = (process.env[nome] || "").trim();
  if (!v) throw new Error(`Falta ${nome} no .env`);
  return v;
}

/** Estrutura de um JSON sem os valores: chaves, tipos e tamanhos de listas (evita imprimir dado pessoal). */
function estrutura(v: unknown, nivel = 0): unknown {
  if (Array.isArray(v)) return v.length ? [`${v.length} item(ns)`, estrutura(v[0], nivel + 1)] : [];
  if (v && typeof v === "object") {
    if (nivel >= 6) return "{...}";
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, estrutura(x, nivel + 1)]));
  }
  return v === null ? "null" : typeof v;
}

function salvar(nome: string, dados: unknown) {
  if (!PASTA_SAIDA) return;
  fs.mkdirSync(PASTA_SAIDA, { recursive: true });
  fs.writeFileSync(path.join(PASTA_SAIDA, `${nome}.json`), JSON.stringify(dados, null, 2), "utf8");
}

function falha(e: unknown): string {
  const ae = e as AxiosError<any>;
  if (ae.response) {
    const corpo = typeof ae.response.data === "string" ? ae.response.data.slice(0, 300) : JSON.stringify(ae.response.data).slice(0, 300);
    return `HTTP ${ae.response.status} ${corpo}`;
  }
  return ae.message || String(e);
}

/** Um único login (usuário ou chave). Devolve o access_token; nunca imprime o token. */
async function login(): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (CLIENT_ID) headers.client_id = CLIENT_ID;
  let url: string;
  let body: Record<string, string>;
  if (MODO_USUARIO) {
    url = CLIENT_ID ? `${GATEWAY}/platform/authentication/actions/login` : `${BASE}/platform/authentication/actions/login`;
    body = { username: USERNAME, password: PASSWORD };
  } else {
    url = process.env.SENIORX_AUTH_URL || (CLIENT_ID ? `${GATEWAY}/platform/authentication/anonymous/loginWithKey` : `${BASE}/platform/authentication/actions/loginWithKey`);
    body = { accessKey: exigir("SENIORX_ACCESS_KEY"), secret: exigir("SENIORX_SECRET"), tenantName: exigir("SENIORX_TENANT") };
  }
  console.log(`\n[login] modo ${MODO_USUARIO ? "USUÁRIO" : "CHAVE"} | POST ${url}`);
  const r = await axios.post(url, body, { headers, timeout: 30000 });
  const dados = r.data;
  console.log("[login] HTTP", r.status, "| chaves da resposta:", Object.keys(dados || {}));
  if (dados?.mfaInfo) throw new Error("Este usuário tem MFA ligado (resposta mfaInfo). A integração precisa de um usuário SEM MFA.");
  const interno = typeof dados?.jsonToken === "string" ? JSON.parse(dados.jsonToken) : dados?.jsonToken ?? dados;
  console.log("[login] chaves do token (sem valores):", Object.keys(interno || {}));
  const token = interno?.access_token ?? interno?.accessToken ?? interno?.token;
  if (!token) throw new Error("Não achei o token na resposta do login (veja as chaves acima).");
  for (const k of ["expires_in", "expiresIn"]) if (interno?.[k] !== undefined) console.log(`[login] ${k} =`, interno[k]);
  console.log("[login] refresh_token presente:", Boolean(interno?.refresh_token ?? interno?.refreshToken));
  return String(token);
}

type Resultado = { ok: boolean; dados?: any };
let ACTIVE_EMPLOYEE_ID = (process.env.SENIORX_ACTIVE_EMPLOYEE_ID || "").trim();

async function chamar(token: string, metodo: "GET" | "POST", rotulo: string, rota: string, params: Record<string, any>, mostrarValores: boolean): Promise<Resultado> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" };
  const p = ACTIVE_EMPLOYEE_ID && metodo === "GET" ? { ...params, activeEmployeeId: ACTIVE_EMPLOYEE_ID } : params;
  try {
    const r = metodo === "GET" ? await axios.get(`${BASE}/${rota}`, { headers, params: p, timeout: 60000 }) : await axios.post(`${BASE}/${rota}`, p, { headers, params: ACTIVE_EMPLOYEE_ID ? { activeEmployeeId: ACTIVE_EMPLOYEE_ID } : undefined, timeout: 60000 });
    console.log(`\n[${rotulo}] OK ${r.status} ${metodo} ${rota}`);
    console.log(JSON.stringify(mostrarValores ? r.data : estrutura(r.data), null, 2));
    salvar(rotulo, r.data);
    return { ok: true, dados: r.data };
  } catch (e) {
    console.log(`\n[${rotulo}] FALHOU ${metodo} ${rota}: ${falha(e)}`);
    return { ok: false };
  }
}

const post = (t: string, rotulo: string, rota: string, corpo: Record<string, any> = {}, valores = false) => chamar(t, "POST", rotulo, rota, corpo, valores);
const get = (t: string, rotulo: string, rota: string, params: Record<string, any> = {}, valores = false) => chamar(t, "GET", rotulo, rota, params, valores);

/** Acha a lista de itens numa resposta de listagem. */
function itens(d: any): any[] {
  if (Array.isArray(d)) return d;
  for (const k of ["data", "content", "items", "vacancies", "requisitions", "candidates"]) {
    if (Array.isArray(d?.[k])) return d[k];
    if (Array.isArray(d?.[k]?.content)) return d[k].content;
  }
  // Resposta com uma única lista em chave desconhecida (ex.: busca de colaborador do HCM): usa ela.
  const listas = d && typeof d === "object" ? Object.values(d).filter(Array.isArray) : [];
  return listas.length === 1 ? (listas[0] as any[]) : [];
}

async function main() {
  const token = await login();
  const vm = "hcm/vacancymanagement/queries";
  const rc = "hcm/recruitment/queries";
  const hoje = new Date().toISOString().slice(0, 10);

  // Modo usuário: descobre o colaborador do usuário autenticado (o .env pode ter o id de outra pessoa).
  if (MODO_USUARIO) {
    ACTIVE_EMPLOYEE_ID = "";
    const pessoa = await get(token, "getPersonActiveEmployees", `${vm}/getPersonActiveEmployees`, {});
    // Resposta real: { contracts: [{ employeeId, employeeUUID, jobPositionName, registerNumber, ... }] }
    const lista: any[] = Array.isArray(pessoa.dados?.contracts) ? pessoa.dados.contracts : itens(pessoa.dados);
    const achado = lista.map((x: any) => x?.employeeId ?? x?.id).find((x: any) => typeof x === "string" && x);
    if (achado) {
      ACTIVE_EMPLOYEE_ID = achado;
      console.log(`\n[colaborador] id do colaborador do usuário descoberto (não impresso); contratos ativos: ${lista.length}.`);
    } else {
      console.log("\n[colaborador] não achei o id do colaborador do usuário: as listas vão falhar (usuário sem colaborador vinculado?).");
    }
  }

  // 1) Agregados do Analytics (sem dado pessoal: mostra os valores para comparar com a tela da Senior).
  await get(token, "openVacanciesTotals", `${vm}/openVacanciesTotals`, { context: "HR" }, true);
  await get(token, "candidatesSummary", `${vm}/candidatesSummary`, {}, true);
  await get(token, "vacanciesByRecruiter", `${vm}/vacanciesByRecruiter`, { context: "HR" });
  await get(token, "countListVacancies", `${vm}/countListVacancies`, { context: "HR", q: "" }, true);
  await get(token, "quantityOfVacanciesByMonth", `${vm}/quantityOfVacanciesByMonth`, { referenceDate: hoje, context: "HR" }, true);
  await get(token, "mediumHiringTime", `${vm}/mediumHiringTime`, { referenceDate: hoje, context: "HR" }, true);
  await get(token, "listSettingsStageModels", `${vm}/listSettingsStageModels`, {});
  await get(token, "listStaffRequisitions", `${rc}/listStaffRequisitions`, { currentDate: hoje, size: 1000 });

  // 2) Lista de vagas (exige colaborador do usuário). Situações válidas: IN_PROGRESS, SUSPENDED, CANCELED, FINALIZED.
  const todas: any[] = [];
  for (const situation of ["IN_PROGRESS", "SUSPENDED", "FINALIZED", "CANCELED"]) {
    const r = await get(token, `listVacancies-${situation}`, `${vm}/listVacancies`, { context: "HR", size: 10, page: 0, sort: -1, situation, order: "CREATED" });
    if (r.ok) todas.push(...itens(r.dados));
  }
  // Escolhe a vaga com mais inscritos (números, sem dado pessoal) para testar detalhe, etapas e candidatos.
  const escolhida = [...todas].sort((a, b) => (b.subscribes ?? 0) - (a.subscribes ?? 0))[0];
  if (!escolhida) {
    console.log("\n[vaga] Nenhuma vaga retornada nas listas: não dá para testar detalhe, etapas e candidatos.");
    return;
  }
  const idVaga = escolhida.id;
  console.log(`\n[vaga] testando com a vaga de mais inscritos (id não impresso): inscritos=${escolhida.subscribes} triados=${escolhida.selecteds} situação=${escolhida.typeSituation} fromRecruitment=${escolhida.fromRecruitment}`);

  // 3) Detalhe: o getVacancy deu 403 sem context; tenta com context=HR (visão RH).
  await get(token, "getVacancy-HR", `${vm}/getVacancy`, { vacancyId: idVaga, context: "HR" });
  await get(token, "getVacancyWithSla-HR", `${vm}/getVacancyWithSla`, { vacancyId: idVaga, context: "HR" });
  await get(token, "findVacancyById", `${rc}/findVacancyById`, { vacancyId: idVaga });
  await get(token, "getVacancyInterruptions", `${vm}/getVacancyInterruptions`, { vacancyId: idVaga });

  // 4) Etapas e candidatos da vaga, pelos dois serviços.
  await get(token, "vacancyStages", `${rc}/vacancyStages`, { vacancyId: idVaga });
  await get(token, "vacancySubscribedDetails", `${rc}/vacancySubscribedDetails`, { vacancyId: idVaga, page: 0, size: 20 }, false);
  await get(token, "approvedCandidates", `${vm}/approvedCandidates`, { vacancyId: idVaga });
  await get(token, "searchSelectedCandidates", `${rc}/searchSelectedCandidates`, { vacancyId: idVaga });
  await get(token, "listCandidatesAndRecruitmentProcessesIdsByStageAndVacancy", `${vm}/listCandidatesAndRecruitmentProcessesIdsByStageAndVacancy`, { vacancy: idVaga });
  // Kanban por etapa: precisa de uma etapa do modelo padrão (id vem de listSettingsStageModels, não é dado pessoal).
  const modelos = await get(token, "stageModelsParaKanban", `${vm}/listSettingsStageModels`, {});
  const etapa = itens(modelos.dados)[0]?.settingsStages?.[0]?.id;
  if (etapa) {
    await post(token, "listCandidatesBySettingsStageAndVacancy", `${vm}/listCandidatesBySettingsStageAndVacancy`, { vacancy: idVaga, settingsStage: etapa, page: 0, size: 20 });
  }

  console.log("\nFim. Leia: (a) se o detalhe, as etapas e os candidatos responderam; (b) as chaves de cada resposta; (c) se há matrícula HCM em solicitante/recrutador/candidato interno.");
}

// ─── PDI (--pdi) ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A tela de PDI da Senior X é o app HCM antigo num frame; os dados vêm de hcm-api.senior.com.br/frontend-api com o MESMO token da
// plataforma. Rotas achadas na rede da tela e no código público do app (10/12/2026). Só leitura: as rotas de escrita (update-maintenance-
// of-pdi, reopen, sendtoapproval, approve, done) NÃO são chamadas.
const HCM_API = (process.env.SENIORX_HCM_API_URL || "https://hcm-api.senior.com.br/frontend-api").replace(/\/+$/, "");
const PM = "performance-management/individual-development-goal";

async function chamarHcm(token: string, metodo: "GET" | "POST", rotulo: string, rota: string, corpo?: unknown, mostrarValores = false): Promise<Resultado> {
  // GET sem Content-Type: com ele e sem corpo, o gateway do HCM responde 400 "missing Content-Length" (o app da Senior não manda no GET).
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (metodo === "POST") headers["Content-Type"] = "application/json";
  // No console a rota sai sem ids (32 hex) e sem o texto da busca (?q=nome).
  const rotaLog = rota.replace(/[0-9A-F]{32}/gi, "<id>").replace(/([?&]q=)[^&]*/, "$1<nome>");
  try {
    const r = metodo === "GET" ? await axios.get(`${HCM_API}/${rota}`, { headers, timeout: 60000 }) : await axios.post(`${HCM_API}/${rota}`, corpo ?? {}, { headers, timeout: 60000 });
    console.log(`\n[${rotulo}] OK ${r.status} ${metodo} ${rotaLog}`);
    console.log(JSON.stringify(mostrarValores ? r.data : estrutura(r.data), null, 2));
    salvar(rotulo, r.data);
    return { ok: true, dados: r.data };
  } catch (e) {
    console.log(`\n[${rotulo}] FALHOU ${metodo} ${rotaLog}: ${falha(e)}`);
    return { ok: false };
  }
}

/** Primeiro valor de texto que pareça id de colaborador (32 hex) dentro de um objeto, procurando por chaves prováveis. */
function idDeColaborador(o: any): string | null {
  for (const caminho of [["evaluated", "id"], ["evaluated", "employeeId"], ["employee", "id"], ["employeeId"], ["to", "id"], ["to", "employeeId"], ["receiver", "id"]]) {
    let v: any = o;
    for (const k of caminho) v = v?.[k];
    if (typeof v === "string" && /^[0-9A-F]{32}$/i.test(v)) return v;
  }
  return null;
}

async function sondarPdi() {
  const token = await login();
  console.log(`\n[pdi] API do HCM: ${HCM_API}`);
  // 1) Todos os objetivos da organização (mesmo corpo da tela sem filtros: recebeu + criou marcados, sem demitidos).
  const filtro = await chamarHcm(token, "POST", "pdi-filtro", `${PM}/maintenance-of-pdi-filter`, { searchAsDismissal: false, searchAsEvaluated: true, searchAsEvaluator: true });
  const lista = filtro.ok ? itens(filtro.dados) : [];
  if (!filtro.ok) {
    console.log("\n[pdi] o filtro falhou: com 401/403 o modo de login não tem acesso ao PDI (tente o outro modo). Parei aqui.");
    return;
  }
  // Contagens sem dado pessoal: total, por situação e quantos colaboradores distintos.
  const porSituacao: Record<string, number> = {};
  const colaboradores = new Set<string>();
  for (const o of lista) {
    const sit = String(o?.state ?? o?.situation ?? o?.status ?? "?");
    porSituacao[sit] = (porSituacao[sit] ?? 0) + 1;
    const id = idDeColaborador(o);
    if (id) colaboradores.add(id);
  }
  console.log(`\n[pdi] objetivos: ${lista.length} | por situação: ${JSON.stringify(porSituacao)} | colaboradores distintos achados: ${colaboradores.size}`);
  let alvo = [...colaboradores][0];
  if (!alvo) {
    // O filtro só traz o nome (employeeName). A busca de colaborador da própria tela (autocomplete do filtro) é GET employee/search-sumary?q=<nome>:
    // pega o 1º colaborador com objetivo em andamento e procura o id dele por ali (só estrutura no console, sem nomes).
    const comAndamento = lista.find((o: any) => o?.situation === "IN_PROGRESS" && typeof o?.employeeName === "string") ?? lista.find((o: any) => typeof o?.employeeName === "string");
    const nome: string | undefined = comAndamento?.employeeName;
    console.log(`\n[pdi] o filtro não traz o id do colaborador; nomes distintos no filtro: ${new Set(lista.map((o: any) => o?.employeeName)).size}. Buscando o id pelo nome (search-sumary)...`);
    if (!nome) {
      console.log("[pdi] nenhum objetivo com employeeName. Parei aqui.");
      return;
    }
    const busca = await chamarHcm(token, "GET", "colaborador-busca", `employee/search-sumary?q=${encodeURIComponent(nome)}`);
    const achados = busca.ok ? itens(busca.dados) : [];
    const normal = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
    const mesmoNome = achados.filter((e: any) => [e?.name, e?.fullName, e?.employeeName, e?.person?.name].some((n) => normal(n) === normal(nome)));
    console.log(`[pdi] busca: ${achados.length} resultado(s), ${mesmoNome.length} com o nome idêntico`);
    const escolhido = mesmoNome[0] ?? (achados.length === 1 ? achados[0] : undefined);
    const id = escolhido?.id ?? escolhido?.employeeId;
    if (typeof id !== "string") {
      console.log("[pdi] não achei o id na busca (veja a estrutura de colaborador-busca acima). Parei aqui.");
      return;
    }
    alvo = id;
  }
  // 2) Objetivos e ações de 1 colaborador (pendentes e concluídos) e o resumo dele (para casar com a matrícula do HCM).
  const pend = await chamarHcm(token, "GET", "pdi-colaborador-pending", `${PM}/${alvo}/pending`);
  await chamarHcm(token, "GET", "pdi-colaborador-completed", `${PM}/${alvo}/completed`);
  await chamarHcm(token, "GET", "pdi-colaborador-valids-manager", `${PM}/${alvo}/valids-manager`);
  const resumo = await chamarHcm(token, "GET", "colaborador-summary", `employee/${alvo}/summary`);
  const r = resumo.dados ?? {};
  console.log(`\n[pdi] o resumo traz matrícula? registerNumber=${r?.registerNumber !== undefined} | empresa=${r?.company !== undefined || r?.companyNumber !== undefined} | tipo=${r?.employeeType !== undefined}`);
  // 3) Andamento de 1 ação (acha o primeiro id de ação na resposta de pendentes).
  const objetivos = itens(pend.dados);
  const acao = objetivos.flatMap((o: any) => o?.actions ?? o?.plansOfAction ?? o?.planOfActions ?? o?.developmentActions ?? []).find((a: any) => typeof a?.id === "string");
  if (acao) await chamarHcm(token, "GET", "pdi-acao-andamento", `individual-development-goal-plan-of-action-progress/action/${encodeURIComponent(acao.id)}`);
  else console.log("\n[pdi] não achei ação nos pendentes desse colaborador (pode não ter): veja a estrutura de pdi-colaborador-pending.");
  console.log("\nFim. Leia: (a) se o filtro respondeu e com quantos objetivos; (b) as chaves de objetivo e de ação (prazo, situação, %); (c) se o resumo traz a matrícula.");
}

(process.argv.includes("--pdi") ? sondarPdi() : main()).catch((e) => {
  console.error("\nERRO:", falha(e));
  process.exit(1);
});
