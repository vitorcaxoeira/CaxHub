import { prisma } from "../db/prisma";
import { jobAtivo } from "./jobAtivo";

/**
 * Casca comum dos jobs da Senior X: confere o liga/desliga, mede o tempo e grava uma linha no SyncLog (sucesso ou erro) — o painel de
 * administração lê o último log por jobName. `corpo` devolve a mensagem de sucesso. Falha nunca derruba o processo: vira log + console.error.
 */
export async function executarJob(jobName: string, query: string, corpo: () => Promise<string>): Promise<void> {
  if (!(await jobAtivo(jobName))) return;
  const inicio = Date.now();
  try {
    const message = await corpo();
    await prisma.syncLog.create({ data: { jobName, query, status: "success", message, duracaoMs: Date.now() - inicio } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prisma.syncLog
      .create({ data: { jobName, query, status: "error", message, duracaoMs: Date.now() - inicio } })
      .catch((e) => console.error(`[${jobName}] não consegui gravar o log:`, e));
    console.error(`[${jobName}] falhou:`, message);
  }
}

/** Divide uma lista em blocos (transações de tamanho limitado). */
export function emBlocos<T>(itens: T[], tamanho: number): T[][] {
  const blocos: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) blocos.push(itens.slice(i, i + tamanho));
  return blocos;
}
