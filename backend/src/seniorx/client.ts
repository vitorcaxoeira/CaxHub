import axios, { AxiosRequestConfig } from "axios";

// ---------------------------------------------------------------------------
// Cliente REST da Senior X Platform (Recrutamento e Seleção) — terceira origem de dados do CaxHub, ao lado do Senior ERP/HCM (SOAP, src/soap/)
// e do Kyria (REST, src/kyria/). Sondado em 09/12/2026 contra o tenant da Soeltech (ver nota "caxhub-integracao-senior-x-recrutamento" do vault):
//
//  - Dois modos de login, porque a API privada de vagas confere o `activeEmployeeId` com o USUÁRIO do token:
//      "usuario": usuário de RH com colaborador vinculado e sem MFA (SENIORX_USERNAME/SENIORX_PASSWORD) — único que lista vagas e detalhe.
//      "chave":   chave de aplicação (SENIORX_TENANT/ACCESS_KEY/SECRET) — só agregados, indicadores e requisições de pessoal.
//    O login passa pelo gateway api.senior.com.br com `client_id` (app aprovado em api.xplatform.com.br); as consultas vão pela ponte direta da
//    plataforma (`.../bridge/1.0/rest`), porque as APIs de vagas são privadas e o app do portal não as enxerga (401 "Client Id invalid").
//  - O token vale 7 dias (604800 s) e vem com refresh_token.
//  - O `tenantName` do login por chave é `soeltech` (sem .com.br).
//  - FALHA DE LOGIN TRAVA O USUÁRIO ("excessivas tentativas", ~5 em sequência) e a resposta passa a vir sem avaliar a credencial. Por isso, depois de
//    uma falha de login, ESTE CLIENTE NÃO TENTA DE NOVO por 10 minutos (cron + disparo manual não podem martelar a conta de uma pessoa).
// ---------------------------------------------------------------------------

export type ModoSeniorX = "usuario" | "chave";

const BASE_PADRAO = "https://platform.senior.com.br/t/senior.com.br/bridge/1.0/rest";
/** API interna do app HCM (PDI da Gestão de Desempenho), mesmo token da plataforma. Sem documentação; ver ROTAS_HCM_PERMITIDAS. */
const HCM_API_PADRAO = "https://hcm-api.senior.com.br/frontend-api";
const GATEWAY_PADRAO = "https://api.senior.com.br";
/** Depois de uma falha de login, quanto tempo sem tentar de novo (evita bloquear a conta). */
export const BLOQUEIO_LOGIN_MS = 10 * 60 * 1000;
/** Renova o token quando faltar menos que isto para vencer. */
const MARGEM_RENOVACAO_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 60000;
const TENTATIVAS_TRANSITORIAS = 3;
export const TAMANHO_PAGINA_VAGAS = 20;
const LIMITE_PAGINAS = 50;

type Env = Record<string, string | undefined>;

export interface SeniorXConfig {
  baseUrl: string;
  hcmApiUrl: string;
  gatewayUrl: string;
  clientId: string;
  usuario: { username: string; password: string } | null;
  chave: { tenant: string; accessKey: string; secret: string } | null;
}

export function seniorxConfig(env: Env = process.env): SeniorXConfig {
  const t = (n: string) => (env[n] ?? "").trim();
  const username = t("SENIORX_USERNAME");
  const password = env.SENIORX_PASSWORD ?? "";
  const tenant = t("SENIORX_TENANT");
  const accessKey = t("SENIORX_ACCESS_KEY");
  const secret = t("SENIORX_SECRET");
  return {
    baseUrl: (t("SENIORX_BASE_URL") || BASE_PADRAO).replace(/\/+$/, ""),
    hcmApiUrl: (t("SENIORX_HCM_API_URL") || HCM_API_PADRAO).replace(/\/+$/, ""),
    gatewayUrl: (t("SENIORX_GATEWAY_URL") || GATEWAY_PADRAO).replace(/\/+$/, ""),
    clientId: t("SENIORX_CLIENT_ID"),
    usuario: username && password ? { username, password } : null,
    chave: tenant && accessKey && secret ? { tenant, accessKey, secret } : null,
  };
}

export function seniorxUsuarioConfigurado(env: Env = process.env): boolean {
  return seniorxConfig(env).usuario !== null;
}
export function seniorxChaveConfigurada(env: Env = process.env): boolean {
  return seniorxConfig(env).chave !== null;
}
/** Há ao menos um modo de login configurado (decide se o cron é agendado). */
export function seniorxConfigurado(env: Env = process.env): boolean {
  return seniorxUsuarioConfigurado(env) || seniorxChaveConfigurada(env);
}

/** Resumo da conexão para a tela de administração: NUNCA devolve senha, segredo ou token. */
export function resumoDaConexao(env: Env = process.env) {
  const c = seniorxConfig(env);
  const mascara = (s: string) => (s.length <= 4 ? "****" : `${s.slice(0, 2)}***${s.slice(-2)}`);
  return {
    baseUrl: c.baseUrl,
    gatewayUrl: c.gatewayUrl,
    clientIdConfigurado: c.clientId !== "",
    usuario: c.usuario ? { configurado: true, login: mascara(c.usuario.username) } : { configurado: false, login: null },
    chave: c.chave ? { configurado: true, tenant: c.chave.tenant } : { configurado: false, tenant: null },
  };
}

interface Resposta {
  status: number;
  data: any;
  headers?: Record<string, unknown>;
}
export interface HttpSeniorX {
  request(config: AxiosRequestConfig): Promise<Resposta>;
}

interface Sessao {
  accessToken: string;
  refreshToken: string | null;
  expiraEm: number;
}

export interface DependenciasSeniorX {
  http?: HttpSeniorX;
  env?: Env | (() => Env);
  agora?: () => number;
  esperar?: (ms: number) => Promise<void>;
}

/** Traduz a falha de uma chamada na mensagem mais informativa: o envelope de erro da Senior é `{ message, errorCode, reason }`. */
export function mensagemDeFalhaSeniorX(erro: unknown, operacao: string): string {
  if (axios.isAxiosError(erro)) {
    const corpo = erro.response?.data as { message?: string; errorCode?: string; error?: string } | undefined;
    const status = erro.response?.status;
    if (corpo?.message) return `Senior X recusou "${operacao}" (HTTP ${status}${corpo.errorCode ? `, ${corpo.errorCode}` : ""}): ${corpo.message}`;
    if (corpo?.error) return `Senior X recusou "${operacao}" (HTTP ${status}): ${corpo.error}`;
    if (erro.response) return `Senior X recusou "${operacao}" (HTTP ${status}) — sem corpo de erro reconhecido`;
  }
  return erro instanceof Error ? erro.message : String(erro);
}

/** Erro com status HTTP, para o chamador decidir (ex.: 403 em getVacancy vira "sem detalhe"). */
export class ErroSeniorX extends Error {
  constructor(message: string, public readonly status: number | null) {
    super(message);
    this.name = "ErroSeniorX";
  }
}

export function criarClienteSeniorX(deps: DependenciasSeniorX = {}) {
  const http: HttpSeniorX = deps.http ?? { request: (c) => axios.request(c) };
  const lerEnv = () => (typeof deps.env === "function" ? deps.env() : deps.env ?? process.env);
  const agora = deps.agora ?? (() => Date.now());
  const esperar = deps.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const sessoes: Partial<Record<ModoSeniorX, Sessao>> = {};
  const loginsEmCurso: Partial<Record<ModoSeniorX, Promise<Sessao>>> = {};
  const bloqueio: Partial<Record<ModoSeniorX, { ate: number; motivo: string }>> = {};
  let colaboradorEmCache: string | null = null;

  function extrairSessao(dados: any): Sessao {
    const interno = typeof dados?.jsonToken === "string" ? JSON.parse(dados.jsonToken) : dados?.jsonToken ?? dados;
    const accessToken = interno?.access_token ?? interno?.accessToken ?? interno?.token;
    if (!accessToken) throw new Error("Resposta de login sem access_token");
    const segundos = Number(interno?.expires_in ?? interno?.expiresIn) || 3600;
    return { accessToken: String(accessToken), refreshToken: interno?.refresh_token ?? interno?.refreshToken ?? null, expiraEm: agora() + segundos * 1000 };
  }

  async function login(modo: ModoSeniorX): Promise<Sessao> {
    const b = bloqueio[modo];
    if (b && b.ate > agora()) {
      const min = Math.ceil((b.ate - agora()) / 60000);
      throw new ErroSeniorX(`Login Senior X (${modo}) suspenso por ${min} min depois da falha: ${b.motivo}. Corrija a credencial no .env e aguarde.`, null);
    }
    const cfg = seniorxConfig(lerEnv());
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.clientId) headers.client_id = cfg.clientId;
    let url: string;
    let body: Record<string, string>;
    if (modo === "usuario") {
      if (!cfg.usuario) throw new ErroSeniorX("SENIORX_USERNAME e SENIORX_PASSWORD precisam estar definidos no .env", null);
      url = `${cfg.clientId ? cfg.gatewayUrl : cfg.baseUrl}/platform/authentication/actions/login`;
      body = { username: cfg.usuario.username, password: cfg.usuario.password };
    } else {
      if (!cfg.chave) throw new ErroSeniorX("SENIORX_TENANT, SENIORX_ACCESS_KEY e SENIORX_SECRET precisam estar definidos no .env", null);
      url = cfg.clientId ? `${cfg.gatewayUrl}/platform/authentication/anonymous/loginWithKey` : `${cfg.baseUrl}/platform/authentication/actions/loginWithKey`;
      body = { accessKey: cfg.chave.accessKey, secret: cfg.chave.secret, tenantName: cfg.chave.tenant };
    }
    try {
      const r = await http.request({ method: "POST", url, data: body, headers, timeout: TIMEOUT_MS });
      if (r.data?.mfaInfo) throw new Error("o usuário tem MFA ligado; a integração precisa de um usuário sem MFA");
      const sessao = extrairSessao(r.data);
      sessoes[modo] = sessao;
      delete bloqueio[modo];
      return sessao;
    } catch (erro) {
      const motivo = mensagemDeFalhaSeniorX(erro, `login ${modo}`);
      bloqueio[modo] = { ate: agora() + BLOQUEIO_LOGIN_MS, motivo };
      throw new ErroSeniorX(motivo, axios.isAxiosError(erro) ? erro.response?.status ?? null : null);
    }
  }

  /** Tenta o refresh_token; qualquer falha cai no login completo (o refresh não usa senha, então não arrisca bloquear a conta). */
  async function renovar(modo: ModoSeniorX, atual: Sessao): Promise<Sessao> {
    if (atual.refreshToken) {
      try {
        const cfg = seniorxConfig(lerEnv());
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (cfg.clientId) headers.client_id = cfg.clientId;
        const r = await http.request({
          method: "POST",
          url: `${cfg.clientId ? cfg.gatewayUrl : cfg.baseUrl}/platform/authentication/actions/refreshToken`,
          data: { refreshToken: atual.refreshToken },
          headers,
          timeout: TIMEOUT_MS,
        });
        const sessao = extrairSessao(r.data);
        sessoes[modo] = { ...sessao, refreshToken: sessao.refreshToken ?? atual.refreshToken };
        return sessoes[modo]!;
      } catch {
        // cai no login
      }
    }
    return login(modo);
  }

  async function obterToken(modo: ModoSeniorX): Promise<string> {
    const s = sessoes[modo];
    if (s && s.expiraEm - agora() > MARGEM_RENOVACAO_MS) return s.accessToken;
    // Uma única renovação/login por vez, mesmo com várias chamadas em paralelo.
    let emCurso = loginsEmCurso[modo];
    if (!emCurso) {
      emCurso = (s ? renovar(modo, s) : login(modo)).finally(() => {
        delete loginsEmCurso[modo];
      });
      loginsEmCurso[modo] = emCurso;
    }
    return (await emCurso).accessToken;
  }

  function esquecerSessao(modo: ModoSeniorX) {
    delete sessoes[modo];
  }

  /** Chamada autenticada à ponte (ou, com `hcm`, à API interna do HCM), com 1 relogin em 401 e espera/retentativa em 429 e 5xx transitórios. */
  async function chamar(
    modo: ModoSeniorX,
    metodo: "GET" | "POST",
    rota: string,
    opcoes: { params?: Record<string, unknown>; body?: unknown; operacao: string; hcm?: boolean }
  ): Promise<any> {
    const cfg = seniorxConfig(lerEnv());
    const base = opcoes.hcm ? cfg.hcmApiUrl : cfg.baseUrl;
    let reloginFeito = false;
    for (let tentativa = 1; ; tentativa++) {
      const token = await obterToken(modo);
      try {
        const r = await http.request({
          method: metodo,
          url: `${base}/${rota}`,
          params: opcoes.params,
          data: opcoes.body,
          // GET sem Content-Type: o gateway do HCM responde 400 "missing Content-Length" a um GET que declara corpo JSON sem mandar corpo.
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(metodo === "POST" ? { "Content-Type": "application/json" } : {}) },
          timeout: TIMEOUT_MS,
        });
        return r.data;
      } catch (erro) {
        const status = axios.isAxiosError(erro) ? erro.response?.status : undefined;
        if (status === 401 && !reloginFeito) {
          reloginFeito = true;
          esquecerSessao(modo);
          continue;
        }
        const transitorio = status === 429 || status === 502 || status === 503 || status === 504;
        if (transitorio && tentativa < TENTATIVAS_TRANSITORIAS) {
          const retryAfter = axios.isAxiosError(erro) ? Number(erro.response?.headers?.["retry-after"]) : NaN;
          await esperar((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2 ** tentativa) * 1000);
          continue;
        }
        throw new ErroSeniorX(mensagemDeFalhaSeniorX(erro, opcoes.operacao), status ?? null);
      }
    }
  }

  /** API interna do HCM: SÓ as rotas de leitura desta lista (consentimento do Vitor, 10/12/2026). Rota de escrita nunca passa daqui. */
  async function lerHcm(metodo: "GET" | "POST", rota: string, operacao: string, extras: { params?: Record<string, unknown>; body?: unknown } = {}): Promise<any> {
    if (!ROTAS_HCM_PERMITIDAS.some((p) => p.metodo === metodo && p.rota.test(rota))) throw new ErroSeniorX(`Rota do HCM fora da lista de leitura: ${metodo} ${rota}`, null);
    return chamar("usuario", metodo, rota, { ...extras, operacao, hcm: true });
  }

  const VM = "hcm/vacancymanagement/queries";
  const RC = "hcm/recruitment/queries";
  const hoje = () => new Date(agora()).toISOString().slice(0, 10);

  /** `activeEmployeeId` do usuário autenticado (contracts[0].employeeId de getPersonActiveEmployees). Não usar o id de outra pessoa: a API confere com o token. */
  async function colaboradorDoUsuario(): Promise<string> {
    if (colaboradorEmCache) return colaboradorEmCache;
    const d = await chamar("usuario", "GET", `${VM}/getPersonActiveEmployees`, { operacao: "getPersonActiveEmployees" });
    const id = (Array.isArray(d?.contracts) ? d.contracts : []).map((c: any) => c?.employeeId).find((x: unknown) => typeof x === "string" && x);
    if (!id) throw new ErroSeniorX("O usuário da integração não tem colaborador vinculado na Senior X (getPersonActiveEmployees veio sem contratos)", null);
    colaboradorEmCache = id;
    return id;
  }

  async function comColaborador(params: Record<string, unknown>) {
    return { ...params, activeEmployeeId: await colaboradorDoUsuario() };
  }

  async function listarVagasPagina(situacao: SituacaoVaga, pagina: number, tamanho = TAMANHO_PAGINA_VAGAS): Promise<{ data: any[]; total: number }> {
    const d = await chamar("usuario", "GET", `${VM}/listVacancies`, {
      operacao: `listVacancies ${situacao}`,
      params: await comColaborador({ context: "HR", size: tamanho, page: pagina, sort: -1, situation: situacao, order: "CREATED" }),
    });
    return { data: Array.isArray(d?.data) ? d.data : [], total: Number(d?.total) || 0 };
  }

  return {
    obterToken,
    /** Testa o login de um modo (usado pelo botão "Testar conexão"): lança se falhar, nunca devolve o token. */
    async testarLogin(modo: ModoSeniorX): Promise<{ expiraEmS: number }> {
      await obterToken(modo);
      return { expiraEmS: Math.round(((sessoes[modo]?.expiraEm ?? agora()) - agora()) / 1000) };
    },
    /** Zera sessões, trava e cache (testes e troca de credencial). */
    reiniciar() {
      for (const m of ["usuario", "chave"] as ModoSeniorX[]) {
        delete sessoes[m];
        delete bloqueio[m];
      }
      colaboradorEmCache = null;
    },

    // --- modo usuário (vagas) ---
    listarVagasPagina,
    /** Todas as vagas de uma situação, paginando até o total (ou até uma página incompleta). */
    async listarTodasVagas(situacao: SituacaoVaga): Promise<any[]> {
      const todas: any[] = [];
      for (let pagina = 0; pagina < LIMITE_PAGINAS; pagina++) {
        const { data, total } = await listarVagasPagina(situacao, pagina);
        todas.push(...data);
        if (data.length < TAMANHO_PAGINA_VAGAS || (total > 0 && todas.length >= total)) break;
      }
      return todas;
    },
    async detalheDaVaga(vacancyId: string): Promise<any> {
      return chamar("usuario", "GET", `${VM}/getVacancy`, { operacao: "getVacancy", params: await comColaborador({ vacancyId, context: "HR" }) });
    },
    async interrupcoesDaVaga(vacancyId: string): Promise<any[]> {
      const d = await chamar("usuario", "GET", `${VM}/getVacancyInterruptions`, { operacao: "getVacancyInterruptions", params: await comColaborador({ vacancyId }) });
      return Array.isArray(d?.vacancyInterruptions) ? d.vacancyInterruptions : [];
    },

    // --- modo usuário, API interna do HCM (PDI; só leitura) ---
    /** Todos os objetivos de PDI da organização (só id, nome do colaborador, quem criou, situação e descrição), sem demitidos. */
    async listarObjetivosPdi(): Promise<any[]> {
      const d = await lerHcm("POST", `${PDI}/maintenance-of-pdi-filter`, "PDI: filtro da manutenção", {
        body: { searchAsDismissal: false, searchAsEvaluated: true, searchAsEvaluator: true },
      });
      return Array.isArray(d) ? d : [];
    },
    /** Busca de colaborador do HCM (o autocomplete da própria tela): devolve id, `registration` "numemp/tipcol/numcad", nome... */
    async buscarColaboradorHcm(nome: string): Promise<any[]> {
      const d = await lerHcm("GET", "employee/search-sumary", "HCM: busca de colaborador", { params: { q: nome } });
      return Array.isArray(d) ? d : [];
    },
    /** Objetivos válidos do colaborador com as ações (todas as situações exceto canceladas), numa lista sem paginação. */
    async objetivosPdiDoColaborador(employeeId: string): Promise<any[]> {
      const d = await lerHcm("GET", `${PDI}/${encodeURIComponent(employeeId)}/valids-manager`, "PDI: objetivos do colaborador");
      return Array.isArray(d) ? d : [];
    },
    /** Objetivos pendentes do colaborador (complementa o valids-manager, caso ele não traga algum não iniciado). */
    async objetivosPdiPendentes(employeeId: string): Promise<any[]> {
      const d = await lerHcm("GET", `${PDI}/${encodeURIComponent(employeeId)}/pending`, "PDI: objetivos pendentes");
      return Array.isArray(d) ? d : [];
    },

    // --- modo chave (agregados, indicadores, requisições) ---
    async totaisDeVagasAbertas(): Promise<any> {
      return chamar("chave", "GET", `${VM}/openVacanciesTotals`, { operacao: "openVacanciesTotals", params: { context: "HR" } });
    },
    async resumoDeCurriculos(): Promise<any> {
      return chamar("chave", "GET", `${VM}/candidatesSummary`, { operacao: "candidatesSummary" });
    },
    async contagemDeVagas(): Promise<any> {
      return chamar("chave", "GET", `${VM}/countListVacancies`, { operacao: "countListVacancies", params: { context: "HR", q: "" } });
    },
    async vagasPorMes(): Promise<any[]> {
      const d = await chamar("chave", "GET", `${VM}/quantityOfVacanciesByMonth`, { operacao: "quantityOfVacanciesByMonth", params: { referenceDate: hoje(), context: "HR" } });
      return Array.isArray(d?.vacancies) ? d.vacancies : [];
    },
    async tempoMedioDeContratacao(): Promise<any[]> {
      const d = await chamar("chave", "GET", `${VM}/mediumHiringTime`, { operacao: "mediumHiringTime", params: { referenceDate: hoje(), context: "HR" } });
      return Array.isArray(d?.hiringTime) ? d.hiringTime : [];
    },
    async listarRequisicoes(): Promise<any[]> {
      const todas: any[] = [];
      for (let pagina = 0; pagina < LIMITE_PAGINAS; pagina++) {
        const d = await chamar("chave", "GET", `${RC}/listStaffRequisitions`, { operacao: "listStaffRequisitions", params: { currentDate: hoje(), size: 1000, page: pagina } });
        const itens = Array.isArray(d?.requisitions) ? d.requisitions : [];
        todas.push(...itens);
        if (!d?.isMoreItemsAvailable || itens.length === 0) break;
      }
      return todas;
    },
  };
}

const PDI = "performance-management/individual-development-goal";
const ID = "[0-9A-Fa-f]{32}";
/** As ÚNICAS rotas que o CaxHub chama na API interna do HCM. Escrita (update-maintenance-of-pdi, reopen, sendtoapproval, approve, done) não entra. */
export const ROTAS_HCM_PERMITIDAS: { metodo: "GET" | "POST"; rota: RegExp }[] = [
  { metodo: "POST", rota: new RegExp(`^${PDI}/maintenance-of-pdi-filter$`) },
  { metodo: "GET", rota: /^employee\/search-sumary$/ },
  { metodo: "GET", rota: new RegExp(`^${PDI}/${ID}/(valids-manager|pending)$`) },
];

export type SituacaoVaga = "IN_PROGRESS" | "SUSPENDED" | "FINALIZED" | "CANCELED";
export const SITUACOES_VAGA: SituacaoVaga[] = ["IN_PROGRESS", "SUSPENDED", "FINALIZED", "CANCELED"];

/** Instância única do processo (a sessão e a trava de login precisam ser compartilhadas entre os jobs). */
export const seniorx = criarClienteSeniorX();
