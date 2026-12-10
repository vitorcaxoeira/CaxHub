// Mapeamento puro do PDI da Senior X (API interna do HCM, só leitura) para o espelho seniorx_pdi_objetivos / seniorx_pdi_acoes.
// Formatos vistos na sondagem de 11/12/2026 (scripts/seniorx-poc.ts --pdi):
//  - filtro da manutenção: { id, employeeName, fromName, situation, description } (sem id do colaborador);
//  - busca de colaborador: [{ id, name, registration: "numemp/tipcol/numcad", registerNumber, workSituation: { situation } }];
//  - objetivo (valids-manager / pending): { id, description, endDate "AAAA-MM-DD", successCriteria, competency, percentageOfAchievement,
//    state, from: { personName }, lastUpdatedDate "AAAA-MM-DDTHH:MM:SS.ffffff" (hora local, sem fuso), actions: [...] };
//  - ação: { id, description, endDate, state, percentageOfAchievement, from, lastUpdatedDate }.

export type SituacaoPdi = "NOT_STARTED" | "IN_PROGRESS" | "DONE" | "CANCELLED";
export const SITUACOES_PDI: SituacaoPdi[] = ["NOT_STARTED", "IN_PROGRESS", "DONE", "CANCELLED"];
export const SITUACAO_PDI_ROTULO: Record<SituacaoPdi, string> = {
  NOT_STARTED: "Não iniciada",
  IN_PROGRESS: "Em andamento",
  DONE: "Concluída",
  CANCELLED: "Cancelada",
};

export interface ChaveHcm {
  numemp: number;
  tipcol: number;
  numcad: number;
}

/** "1/1/52" -> { numemp: 1, tipcol: 1, numcad: 52 }; qualquer outra coisa, null. */
export function lerRegistration(v: unknown): ChaveHcm | null {
  const m = typeof v === "string" ? /^\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(v) : null;
  return m ? { numemp: Number(m[1]), tipcol: Number(m[2]), numcad: Number(m[3]) } : null;
}

export const normalizarNomePdi = (s: unknown) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export interface ColaboradorSenior {
  employeeId: string;
  nome: string;
  chave: ChaveHcm | null;
}

/**
 * Quem, entre os resultados da busca por nome, é a pessoa do filtro: nome idêntico (sem acento/caixa). Homônimos voltam todos: cada um
 * tem os próprios objetivos, e o objetivo do filtro é casado pelo id depois. Sem nome idêntico, nada (a busca é por "contém").
 */
export function colaboradoresDoNome(nome: string, resultados: unknown[]): ColaboradorSenior[] {
  const alvo = normalizarNomePdi(nome);
  const vistos = new Set<string>();
  const saida: ColaboradorSenior[] = [];
  for (const r of resultados as any[]) {
    const id = typeof r?.id === "string" ? r.id : null;
    if (!id || vistos.has(id) || normalizarNomePdi(r?.name) !== alvo) continue;
    vistos.add(id);
    saida.push({ employeeId: id, nome: String(r.name), chave: lerRegistration(r?.registration) });
  }
  return saida;
}

const situacao = (v: unknown): SituacaoPdi => (SITUACOES_PDI.includes(v as SituacaoPdi) ? (v as SituacaoPdi) : "NOT_STARTED");
const texto = (v: unknown, max?: number): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? (max ? s.slice(0, max) : s) : null;
};
const percentual = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/** "AAAA-MM-DD" (ou com hora) -> Date UTC do dia; inválido, null. */
export function dataDoDia(v: unknown): Date | null {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v) : null;
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Data-hora da Senior sem fuso ("2026-04-22T16:03:08.629686") é hora de Brasília; com fuso, respeita. */
export function dataHoraSenior(v: unknown): Date | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const s = v.trim();
  const comFuso = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  const semMicro = s.replace(/(\.\d{3})\d+/, "$1");
  const d = new Date(comFuso ? semMicro : `${semMicro}-03:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface LinhaObjetivo {
  id: string;
  employeeId: string;
  numemp: number | null;
  tipcol: number | null;
  numcad: number | null;
  colaboradorNome: string | null;
  descricao: string;
  criterioSucesso: string | null;
  competencia: string | null;
  prazo: Date | null;
  situacao: SituacaoPdi;
  percentual: number | null;
  criadoPorNome: string | null;
  atualizadoEmSenior: Date | null;
  vistoEmSync: Date;
}

export interface LinhaAcao {
  id: string;
  objetivoId: string;
  descricao: string;
  prazo: Date | null;
  situacao: SituacaoPdi;
  percentual: number | null;
  criadoPorNome: string | null;
  atualizadoEmSenior: Date | null;
  vistoEmSync: Date;
}

/** Objetivo completo (com ações) de um colaborador já identificado. */
export function mapearObjetivo(o: any, colaborador: ColaboradorSenior, agora: Date): { objetivo: LinhaObjetivo; acoes: LinhaAcao[] } {
  const id = String(o.id);
  const objetivo: LinhaObjetivo = {
    id,
    employeeId: colaborador.employeeId,
    numemp: colaborador.chave?.numemp ?? null,
    tipcol: colaborador.chave?.tipcol ?? null,
    numcad: colaborador.chave?.numcad ?? null,
    colaboradorNome: texto(o?.employeeSummary?.name ?? colaborador.nome, 200),
    descricao: texto(o?.description) ?? "(sem descrição)",
    criterioSucesso: texto(o?.successCriteria),
    competencia: texto(o?.competency, 255),
    prazo: dataDoDia(o?.endDate),
    situacao: situacao(o?.state),
    percentual: percentual(o?.percentageOfAchievement),
    criadoPorNome: texto(o?.from?.personName, 200),
    atualizadoEmSenior: dataHoraSenior(o?.lastUpdatedDate),
    vistoEmSync: agora,
  };
  const acoes = (Array.isArray(o?.actions) ? o.actions : [])
    .filter((a: any) => typeof a?.id === "string" && a.id)
    .map(
      (a: any): LinhaAcao => ({
        id: a.id,
        objetivoId: id,
        descricao: texto(a?.description) ?? "(sem descrição)",
        prazo: dataDoDia(a?.endDate),
        situacao: situacao(a?.state),
        percentual: percentual(a?.percentageOfAchievement),
        criadoPorNome: texto(a?.from?.personName, 200),
        atualizadoEmSenior: dataHoraSenior(a?.lastUpdatedDate),
        vistoEmSync: agora,
      })
    );
  return { objetivo, acoes };
}

/**
 * Objetivo que só veio no filtro da manutenção (ex.: cancelado, que o valids-manager não devolve): entra com o que o filtro traz. As ações dele
 * não são tocadas (as já gravadas ficam como estão).
 */
export function mapearObjetivoDoFiltro(f: any, colaborador: ColaboradorSenior | null, agora: Date): Omit<LinhaObjetivo, "criterioSucesso" | "competencia" | "prazo" | "percentual" | "atualizadoEmSenior"> {
  return {
    id: String(f.id),
    employeeId: colaborador?.employeeId ?? "",
    numemp: colaborador?.chave?.numemp ?? null,
    tipcol: colaborador?.chave?.tipcol ?? null,
    numcad: colaborador?.chave?.numcad ?? null,
    colaboradorNome: texto(f?.employeeName, 200),
    descricao: texto(f?.description) ?? "(sem descrição)",
    situacao: situacao(f?.situation),
    criadoPorNome: texto(f?.fromName, 200),
    vistoEmSync: agora,
  };
}

/** Junta as listas (valids-manager + pending) sem repetir objetivo; a primeira ocorrência vale. */
export function juntarObjetivos(...listas: unknown[][]): any[] {
  const porId = new Map<string, any>();
  for (const lista of listas) for (const o of lista as any[]) if (typeof o?.id === "string" && !porId.has(o.id)) porId.set(o.id, o);
  return [...porId.values()];
}
