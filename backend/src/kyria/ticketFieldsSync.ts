import cron from "node-cron";
import { prisma } from "../db/prisma";
import { jobAtivo } from "./jobAtivo";
import { listAllTicketFields } from "./client";
import { comLeitura } from "./registroLeitura";

export const JOB_NAME = "kyria-ticket-fields-sync";
// Depois das etiquetas (5:20). Sem dependência de outras tabelas; só não concentra chamadas no mesmo minuto.
export const CRON_EXPR = "22 5 * * *";

// Espelho de GET /ticket-fields (catálogo dos campos do chamado, 16/12/2026). Poucas dezenas de linhas, sempre completo: upsert por id.
export async function runKyriaTicketFieldsSync(): Promise<void> {
  if (!(await jobAtivo(JOB_NAME))) return;
  const inicio = new Date();
  const query = "GET /ticket-fields";
  try {
    const campos = await comLeitura({ jobName: JOB_NAME, recurso: "/ticket-fields" }, (leitura) => listAllTicketFields({ leitura }));
    await prisma.$transaction(
      campos.map((c) => {
        const dados = { teamId: c.teamId, key: c.key, name: c.name, fieldType: c.fieldType, optionsJson: c.optionsJson, status: c.status, sortOrder: c.sortOrder };
        return prisma.kyriaTicketField.upsert({ where: { id: c.id }, create: { id: c.id, ...dados }, update: dados });
      })
    );
    await prisma.syncLog.create({
      data: { jobName: JOB_NAME, query, status: "success", message: `${campos.length} campos em ${((Date.now() - inicio.getTime()) / 1000).toFixed(1)}s`, duracaoMs: Date.now() - inicio.getTime() },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prisma.syncLog.create({ data: { jobName: JOB_NAME, query, status: "error", message, duracaoMs: Date.now() - inicio.getTime() } });
    console.error(`[${JOB_NAME}] falhou:`, message);
  }
}

export function scheduleKyriaTicketFieldsSync(): void {
  cron.schedule(CRON_EXPR, () => void runKyriaTicketFieldsSync());
}
