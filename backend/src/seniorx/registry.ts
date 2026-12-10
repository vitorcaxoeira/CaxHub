// Catálogo dos jobs de sincronização Senior X -> CaxHub, para a tela de administração (Administração > Integração Senior X). Mesmo espírito de
// kyria/registry.ts. A ordem do array é a ordem de execução do "Sincronizar Todas".
import { prisma } from "../db/prisma";
import type { ModoSeniorX } from "./client";
import { JOB_NAME as VAGAS_JOB, CRON_EXPR as VAGAS_CRON, runSeniorxVagasSync } from "./vagasSync";
import { JOB_NAME as REQUISICOES_JOB, CRON_EXPR as REQUISICOES_CRON, runSeniorxRequisicoesSync } from "./requisicoesSync";
import { JOB_NAME as INDICADORES_JOB, CRON_EXPR as INDICADORES_CRON, runSeniorxIndicadoresSync } from "./indicadoresSync";
import { JOB_NAME as PDI_JOB, CRON_EXPR as PDI_CRON, runSeniorxPdiSync } from "./pdiSync";

export interface SeniorxSyncJobDescriptor {
  jobName: string;
  displayName: string;
  cronExpr: string;
  /** Primitivas chamadas (sem a base), só informativo para a tela. */
  path: string;
  /** Qual login o job usa: "usuario" (RH com colaborador) ou "chave" (aplicação). */
  modo: ModoSeniorX;
  /** Tabela LOCAL (Postgres) principal do job. */
  tabelaLocal: string;
  run: () => Promise<void>;
  contarRegistros: () => Promise<number>;
}

export const SENIORX_SYNC_JOBS: SeniorxSyncJobDescriptor[] = [
  {
    jobName: VAGAS_JOB,
    displayName: "Vagas",
    cronExpr: VAGAS_CRON,
    path: "hcm/vacancymanagement: listVacancies, getVacancy, getVacancyInterruptions",
    modo: "usuario",
    tabelaLocal: "seniorx_vagas",
    run: runSeniorxVagasSync,
    contarRegistros: () => prisma.seniorxVaga.count(),
  },
  {
    jobName: REQUISICOES_JOB,
    displayName: "Requisições de pessoal",
    cronExpr: REQUISICOES_CRON,
    path: "hcm/recruitment: listStaffRequisitions",
    modo: "chave",
    tabelaLocal: "seniorx_requisicoes",
    run: runSeniorxRequisicoesSync,
    contarRegistros: () => prisma.seniorxRequisicao.count(),
  },
  {
    jobName: INDICADORES_JOB,
    displayName: "Indicadores do Analytics",
    cronExpr: INDICADORES_CRON,
    path: "hcm/vacancymanagement: quantityOfVacanciesByMonth, mediumHiringTime, openVacanciesTotals, candidatesSummary, countListVacancies",
    modo: "chave",
    tabelaLocal: "seniorx_indicadores_mes",
    run: runSeniorxIndicadoresSync,
    contarRegistros: () => prisma.seniorxIndicadorMes.count(),
  },
  {
    jobName: PDI_JOB,
    displayName: "PDI (Gestão de Desempenho)",
    cronExpr: PDI_CRON,
    path: "hcm-api frontend-api (só leitura): maintenance-of-pdi-filter, employee/search-sumary, valids-manager, pending",
    modo: "usuario",
    tabelaLocal: "seniorx_pdi_objetivos",
    run: runSeniorxPdiSync,
    contarRegistros: () => prisma.seniorxPdiObjetivo.count(),
  },
];

/** Agenda os jobs cujo modo de login está configurado (um job de usuário sem usuário no .env só geraria erro todo dia). */
export function agendarSeniorx(
  deps: { usuarioConfigurado: boolean; chaveConfigurada: boolean; agendadores: Record<string, () => void> }
): string[] {
  const agendados: string[] = [];
  for (const job of SENIORX_SYNC_JOBS) {
    const ok = job.modo === "usuario" ? deps.usuarioConfigurado : deps.chaveConfigurada;
    if (!ok) continue;
    deps.agendadores[job.jobName]?.();
    agendados.push(job.jobName);
  }
  return agendados;
}
