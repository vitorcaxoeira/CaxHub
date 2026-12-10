import type { SituacaoVaga } from "./client";

// Mapeamento das respostas da Senior X para as linhas dos models SeniorX* (schema.prisma). Funções PURAS: sem HTTP e sem banco, testáveis com as
// estruturas reais sondadas em 09/12/2026 (listVacancies, getVacancy, getVacancyInterruptions, listStaffRequisitions, quantityOfVacanciesByMonth,
// mediumHiringTime). A Senior omite chave nula, então tudo aqui trata ausência como null.

const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const inteiro = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null);
const inteiroOuZero = (v: unknown): number => inteiro(v) ?? 0;

/** Data ISO da Senior → Date; vazio ou inválido vira null (nunca "Invalid Date" no banco). */
export function paraData(v: unknown): Date | null {
  if (typeof v !== "string" || v.trim() === "") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface EtapaDaVaga {
  id: string;
  nome: string | null;
  ordem: number | null;
  tipo: string | null;
}

export function mapearEtapas(modelo: any): EtapaDaVaga[] | null {
  const etapas = modelo?.settingsStages;
  if (!Array.isArray(etapas)) return null;
  return etapas
    .map((e: any) => ({ id: String(e?.id ?? ""), nome: texto(e?.name), ordem: inteiro(e?.sequence), tipo: texto(e?.typeStage) }))
    .filter((e) => e.id !== "")
    .sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
}

/**
 * Junta a linha da lista (listVacancies) com o detalhe (getVacancy). A situação vem de qual lista a vaga apareceu, não do `typeSituation`
 * (cujo domínio não está na spec lida). Sem detalhe (403/500 em getVacancy), grava só o que a lista traz e marca `semDetalhe`.
 */
export function mapearVaga(lista: any, detalhe: any | null, situacao: SituacaoVaga, visto: Date) {
  const d = detalhe ?? {};
  const emp = d.requesterWorkstation?.employee;
  const substituido = d.employeeToReplace;
  const etapas = mapearEtapas(d.settingsStageModel);
  return {
    id: String(lista.id),
    codigo: inteiroOuZero(lista.code ?? d.code),
    titulo: texto(lista.title) ?? texto(d.title) ?? "(sem título)",
    local: texto(lista.location) ?? texto(d.location),
    situacao,
    motivo: texto(d.typeReason),
    justificativa: texto(d.justification),
    solicitante: texto(lista.requester) ?? texto(emp?.person?.name),
    solicitanteMatricula: inteiro(emp?.registerNumber),
    recrutadorNome: texto(lista.recruiter?.person?.name),
    cargoId: texto(d.jobPosition?.id),
    cargo: texto(d.jobPosition?.name),
    grupoPostoCodigo: texto(d.workstationGroup?.code),
    grupoPosto: texto(d.workstationGroup?.name),
    empresaCodigo: inteiro(d.headOffice?.code),
    empresa: texto(d.headOffice?.name),
    filialCodigo: inteiro(d.branchOffice?.code),
    filial: texto(d.branchOffice?.name),
    departamentoCodigo: texto(d.department?.code),
    departamento: texto(d.department?.name),
    substituidoMatricula: inteiro(substituido?.registerNumber),
    substituidoNome: texto(substituido?.person?.name),
    requisicaoId: texto(d.staffRequisition),
    vagas: inteiroOuZero(d.positions),
    preenchidas: inteiroOuZero(d.filledPositions ?? lista.filledPositions),
    inscritos: inteiroOuZero(lista.subscribes),
    triados: inteiroOuZero(lista.selecteds),
    sla: texto(lista.sla),
    naoLidas: inteiroOuZero(lista.unreadMessages ?? d.unreadMessages),
    diasSuspensa: inteiro(d.suspendedDays),
    pcd: d.pcd === true,
    bancoTalentos: (lista.talentPool ?? d.talentPool) === true,
    vindaDoRecrutamento: lista.fromRecruitment === true,
    abertaEm: paraData(lista.createdDate) ?? paraData(d.createdDate),
    admissaoPrevista: paraData(d.admissionDate),
    concluidaEm: paraData(lista.finalizationDate) ?? paraData(d.finalizationDate),
    modeloEtapasId: texto(d.settingsStageModel?.id),
    etapas,
    semDetalhe: detalhe === null,
    vistoEmSync: visto,
    removidaEmSenior: null as Date | null,
  };
}

export function mapearInterrupcao(vagaId: string, x: any) {
  return {
    id: String(x.id),
    vagaId,
    quando: paraData(x.dateWhen),
    suspensa: x.suspended === true,
    tipo: texto(x.type),
    comentario: texto(x.comment),
  };
}

export function mapearRequisicao(x: any, visto: Date) {
  return {
    id: String(x.id),
    solicitante: texto(x.requester),
    cargoId: texto(x.jobPosition?.id),
    cargo: texto(x.jobPosition?.name),
    cargoCodigo: texto(x.jobPosition?.code),
    motivo: texto(x.reason),
    status: texto(x.status),
    sequenciaVaga: inteiro(x.sequenceStaffrequisitionVacancy),
    criadaPelaGestaoVagas: x.createdByVacancyManagement === true,
    criadaEm: paraData(x.createdAt),
    vistoEmSync: visto,
  };
}

const MESES: Record<string, number> = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

/** "jan/2026" → { ano: 2026, mes: 1 }; rótulo fora do formato → null (a linha é descartada, não gravada com mês inventado). */
export function mesDoRotulo(rotulo: unknown): { ano: number; mes: number } | null {
  if (typeof rotulo !== "string") return null;
  const m = rotulo.trim().toLowerCase().match(/^([a-zç]{3})\/(\d{4})$/);
  if (!m || !MESES[m[1]]) return null;
  return { ano: Number(m[2]), mes: MESES[m[1]] };
}

export function mapearIndicadorMes(x: any) {
  const quando = mesDoRotulo(x?.month);
  if (!quando) return null;
  return { ...quando, abertas: inteiroOuZero(x.opened), fechadas: inteiroOuZero(x.closed), canceladas: inteiroOuZero(x.canceled), saldo: inteiroOuZero(x.balance) };
}

export function mapearTrimestre(x: any) {
  const inicio = paraData(x?.startDate);
  const fim = paraData(x?.endDate);
  if (!inicio || !fim || typeof x?.value !== "number" || !Number.isFinite(x.value)) return null;
  return { inicio, fim, rotulo: texto(x.quarter) ?? "", dias: Math.round(x.value * 100) / 100 };
}

/** Foto do dia: junta os três agregados do Analytics numa linha. `data` é a data local (YYYY-MM-DD) da execução. */
export function mapearFotoDiaria(data: string, abertas: any, curriculos: any, contagem: any) {
  return {
    data: new Date(`${data}T00:00:00.000Z`),
    vagasAbertas: inteiroOuZero(abertas?.vacancies),
    aumentoQuadro: inteiroOuZero(abertas?.staffIncrease),
    substituicao: inteiroOuZero(abertas?.replacement),
    curriculos: inteiroOuZero(curriculos?.resumes),
    curriculosIncompletos: inteiroOuZero(curriculos?.incompleteResumes),
    totalVagas: inteiroOuZero(contagem?.total),
    emAndamento: inteiroOuZero(contagem?.inProgress),
    suspensas: inteiroOuZero(contagem?.suspended),
    canceladas: inteiroOuZero(contagem?.canceled),
    finalizadas: inteiroOuZero(contagem?.finalized),
  };
}
