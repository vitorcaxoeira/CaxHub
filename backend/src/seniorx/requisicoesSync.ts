import cron from "node-cron";
import { prisma } from "../db/prisma";
import { seniorx } from "./client";
import { mapearRequisicao } from "./mapeamento";
import { emBlocos, executarJob } from "./execucao";

export const JOB_NAME = "seniorx-requisicoes-sync";
export const CRON_EXPR = "55 6 * * *";

type Cliente = Pick<typeof seniorx, "listarRequisicoes">;
type Db = Pick<typeof prisma, "seniorxRequisicao" | "$transaction">;

/** Requisições de pessoal (modo chave: não depende de colaborador). Upsert por id; nada é apagado. */
export async function executarRequisicoes(cliente: Cliente = seniorx, db: Db = prisma, agora: () => Date = () => new Date()): Promise<string> {
  const inicio = agora();
  const t0 = Date.now();
  const linhas = (await cliente.listarRequisicoes()).filter((x) => x?.id).map((x) => mapearRequisicao(x, inicio));
  for (const bloco of emBlocos(linhas, 100)) {
    await db.$transaction(
      bloco.map((l) => {
        const { id, ...resto } = l;
        return db.seniorxRequisicao.upsert({ where: { id }, create: l, update: resto });
      })
    );
  }
  return `${linhas.length} requisições em ${((Date.now() - t0) / 1000).toFixed(1)}s`;
}

export async function runSeniorxRequisicoesSync(): Promise<void> {
  await executarJob(JOB_NAME, "listStaffRequisitions", () => executarRequisicoes());
}

export function scheduleSeniorxRequisicoesSync(): void {
  cron.schedule(CRON_EXPR, runSeniorxRequisicoesSync);
}
