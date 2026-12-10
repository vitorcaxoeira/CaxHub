import cron from "node-cron";
import { prisma } from "../db/prisma";
import { seniorx } from "./client";
import { mapearFotoDiaria, mapearIndicadorMes, mapearTrimestre } from "./mapeamento";
import { executarJob } from "./execucao";

export const JOB_NAME = "seniorx-indicadores-sync";
export const CRON_EXPR = "58 6 * * *";

type Cliente = Pick<typeof seniorx, "vagasPorMes" | "tempoMedioDeContratacao" | "totaisDeVagasAbertas" | "resumoDeCurriculos" | "contagemDeVagas">;
type Db = Pick<typeof prisma, "seniorxIndicadorMes" | "seniorxTempoContratacao" | "seniorxFotoDiaria" | "$transaction">;

/** Data de hoje no fuso do Brasil (YYYY-MM-DD): a foto diária é "do dia" para quem usa o painel, não do dia UTC. */
export function hojeNoBrasil(agora: Date): string {
  return agora.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

/**
 * Indicadores do Analytics (modo chave): vagas por mês, tempo médio de contratação por trimestre e a foto diária dos totais. A Senior recalcula os
 * meses e trimestres a cada chamada (upsert por mês/trimestre); a foto diária guarda o histórico que ela não guarda (1 linha por dia).
 */
export async function executarIndicadores(cliente: Cliente = seniorx, db: Db = prisma, agora: () => Date = () => new Date()): Promise<string> {
  const t0 = Date.now();
  const meses = (await cliente.vagasPorMes()).map(mapearIndicadorMes).filter((x): x is NonNullable<typeof x> => x !== null);
  const trimestres = (await cliente.tempoMedioDeContratacao()).map(mapearTrimestre).filter((x): x is NonNullable<typeof x> => x !== null);
  const [abertas, curriculos, contagem] = [await cliente.totaisDeVagasAbertas(), await cliente.resumoDeCurriculos(), await cliente.contagemDeVagas()];
  const foto = mapearFotoDiaria(hojeNoBrasil(agora()), abertas, curriculos, contagem);

  await db.$transaction([
    ...meses.map((m) => db.seniorxIndicadorMes.upsert({ where: { ano_mes: { ano: m.ano, mes: m.mes } }, create: m, update: m })),
    ...trimestres.map((q) => db.seniorxTempoContratacao.upsert({ where: { inicio: q.inicio }, create: q, update: q })),
    db.seniorxFotoDiaria.upsert({ where: { data: foto.data }, create: foto, update: foto }),
  ]);
  return `${meses.length} meses, ${trimestres.length} trimestres e a foto de ${hojeNoBrasil(agora())} em ${((Date.now() - t0) / 1000).toFixed(1)}s`;
}

export async function runSeniorxIndicadoresSync(): Promise<void> {
  await executarJob(JOB_NAME, "quantityOfVacanciesByMonth + mediumHiringTime + totais", () => executarIndicadores());
}

export function scheduleSeniorxIndicadoresSync(): void {
  cron.schedule(CRON_EXPR, runSeniorxIndicadoresSync);
}
