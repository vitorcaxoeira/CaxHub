import cron from "node-cron";
import { prisma } from "../db/prisma";
import { paradaAutomatica } from "../domain/treinamento/pdiSessoes";

// Fecha sozinha a sessão de estudo do PDI (Treinamento › Meu PDI) que:
//  - ficou com o aviso de "a página pode estar fechando" (POST /treinamento/pdi/sessoes/:id/agendar-parada) sem o app voltar em 90 s; ou
//  - atravessou a meia-noite de Brasília (fecha às 23:59:59 do dia em que começou).
// Mesmo desenho das atividades (sync/pararSessoesAoFecharPagina.ts e pararExecucoesAutomaticamente.ts): fecha NO INSTANTE do limite, não na hora
// em que a varredura percebeu, então a frequência do cron só decide quanto o relógio fica na tela. Uma varredura só, a cada 30 s, porque a sessão
// de PDI não tem teto de horas nem expediente para calcular.

const CRON_EXPR = "*/30 * * * * *";

export async function pararSessoesPdi(agora: Date = new Date()): Promise<{ analisadas: number; paradas: number }> {
  const abertas = await prisma.treinamentoPdiSessao.findMany({
    where: { fim: null, excluidaEm: null },
    select: { id: true, inicio: true, fechamentoSolicitadoEm: true },
  });
  let paradas = 0;
  for (const s of abertas) {
    const p = paradaAutomatica(s, agora);
    if (!p) continue;
    try {
      // `fim: null` no where: se a pessoa parou no meio tempo, não sobrescreve.
      const r = await prisma.treinamentoPdiSessao.updateMany({
        where: { id: s.id, fim: null },
        data: { fim: p.fim, motivoParada: p.motivo, fechamentoSolicitadoEm: null },
      });
      paradas += r.count;
    } catch (error) {
      console.error(`[parada-pdi] falha ao parar a sessão ${s.id}:`, error instanceof Error ? error.message : error);
    }
  }
  return { analisadas: abertas.length, paradas };
}

export function agendarParadaSessoesPdi() {
  cron.schedule(CRON_EXPR, () => {
    pararSessoesPdi().catch((error) => console.error("[parada-pdi] erro na varredura:", error instanceof Error ? error.message : error));
  });
}
