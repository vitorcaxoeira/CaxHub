import cron from "node-cron";
import { prisma } from "../db/prisma";
import { jobAtivo } from "./jobAtivo";
import { listAllTicketFieldValues, type KyriaTicketFieldValue } from "./client";
import { chamadosDaJanela, percorrerChamados, type FiltrosPeriodo } from "./leituraPorChamado";

export const JOB_NAME = "kyria-ticket-field-values-sync";
// Depois do job de etiquetas de cada chamado (6:30, ~20 min): os três disputam o mesmo limite de 60 requisições por minuto.
export const CRON_EXPR = "0 7 * * *";

const numeroCabe = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && Math.abs(n) < 1e14;

/** Troca os valores do chamado pelos atuais (campo esvaziado no Kyria sai daqui também). */
export async function gravarCamposDoChamado(ticketId: string, valores: KyriaTicketFieldValue[]): Promise<void> {
  await prisma.$transaction([
    prisma.kyriaTicketFieldValue.deleteMany({ where: { ticketId } }),
    prisma.kyriaTicketFieldValue.createMany({
      data: valores.map((v) => ({
        ticketId,
        fieldId: v.fieldId,
        fieldKey: v.fieldKey,
        fieldType: v.fieldType,
        // Número digitado fora do que a coluna comporta (precisão 18,4) não derruba a gravação do chamado: fica só como texto.
        valueText: v.valueText ?? (numeroCabe(v.valueNumber) ? null : String(v.valueNumber)),
        valueNumber: numeroCabe(v.valueNumber) ? v.valueNumber : null,
        valueBoolean: v.valueBoolean,
        updatedAt: v.updatedAt ? new Date(v.updatedAt) : null,
      })),
      skipDuplicates: true,
    }),
  ]);
}

export async function runKyriaTicketFieldValuesSync(filtros?: FiltrosPeriodo): Promise<void> {
  if (!(await jobAtivo(JOB_NAME))) return;
  const periodo = filtros?.from || filtros?.to ? `chamados abertos de ${filtros.from} a ${filtros.to}` : "em aberto e movimentados nos últimos 35 dias";
  await percorrerChamados({
    jobName: JOB_NAME,
    recurso: "/tickets/{ticketId}/field-values",
    query: `GET /tickets/{ticketId}/field-values (${periodo})`,
    unidade: "valores",
    ids: async () => (await chamadosDaJanela(filtros)).map((c) => c.id),
    ler: async (ticketId, leitura) => {
      const valores = await listAllTicketFieldValues(ticketId, { leitura });
      await gravarCamposDoChamado(ticketId, valores);
      return valores.length;
    },
  });
}

export function scheduleKyriaTicketFieldValuesSync(): void {
  cron.schedule(CRON_EXPR, () => void runKyriaTicketFieldValuesSync());
}
