import cron from "node-cron";
import { prisma } from "../db/prisma";
import { jobAtivo } from "./jobAtivo";
import { listAllTicketHistory, type KyriaTicketHistoryEntry } from "./client";
import { chamadosDaJanela, percorrerChamados, type FiltrosPeriodo } from "./leituraPorChamado";
import { eventoEntraNoHistorico } from "../domain/chamadosKyria";

export const JOB_NAME = "kyria-ticket-history-sync";
// Depois dos campos de cada chamado (7:00).
export const CRON_EXPR = "0 8 * * *";

/** Troca o histórico do chamado pelo atual, só com os eventos que os indicadores usam (ver eventoEntraNoHistorico). */
export async function gravarHistoricoDoChamado(ticketId: string, eventos: KyriaTicketHistoryEntry[]): Promise<number> {
  const uteis = eventos.filter((e) => eventoEntraNoHistorico(e.eventType));
  await prisma.$transaction([
    prisma.kyriaTicketHistory.deleteMany({ where: { ticketId } }),
    prisma.kyriaTicketHistory.createMany({
      data: uteis.map((e) => ({ id: e.id, ticketId, eventType: e.eventType, fieldName: e.fieldName, oldValue: e.oldValue, newValue: e.newValue, createdAt: new Date(e.createdAt) })),
      skipDuplicates: true,
    }),
    // SQL direto: a marca não pode mexer no `sincronizado_em` do chamado (que é do sync de chamados).
    prisma.$executeRaw`UPDATE kyria_tickets SET historico_lido_em = now() WHERE id = ${ticketId}`,
  ]);
  return uteis.length;
}

/**
 * Sem filtro, pula o chamado já fechado cujo histórico foi lido depois da última atualização (mudança de status atualiza o chamado). Com o
 * período do "Sinc. Filtros", lê todos.
 */
async function chamadosParaLer(filtros?: FiltrosPeriodo): Promise<string[]> {
  const candidatos = await chamadosDaJanela(filtros);
  if (filtros?.from || filtros?.to) return candidatos.map((c) => c.id);
  return candidatos.filter((c) => !c.closedAt || (c.historicoLidoEm?.getTime() ?? 0) <= c.updatedAt.getTime()).map((c) => c.id);
}

export async function runKyriaTicketHistorySync(filtros?: FiltrosPeriodo): Promise<void> {
  if (!(await jobAtivo(JOB_NAME))) return;
  const periodo = filtros?.from || filtros?.to ? `chamados abertos de ${filtros.from} a ${filtros.to}` : "em aberto e movimentados nos últimos 35 dias";
  await percorrerChamados({
    jobName: JOB_NAME,
    recurso: "/tickets/{ticketId}/history",
    query: `GET /tickets/{ticketId}/history (${periodo})`,
    unidade: "eventos",
    ids: () => chamadosParaLer(filtros),
    ler: async (ticketId, leitura) => gravarHistoricoDoChamado(ticketId, await listAllTicketHistory(ticketId, { leitura })),
  });
}

export function scheduleKyriaTicketHistorySync(): void {
  cron.schedule(CRON_EXPR, () => void runKyriaTicketHistorySync());
}
