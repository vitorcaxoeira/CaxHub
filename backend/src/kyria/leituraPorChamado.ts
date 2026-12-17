import { prisma } from "../db/prisma";
import { comLeitura } from "./registroLeitura";
import { mesesDoFiltro } from "./customerHoursSync";
import type { LeituraKyria } from "./registroLeitura";

// O que é comum aos jobs que leem UMA chamada por chamado (campos e histórico, 16/12/2026): quais chamados ler, o intervalo entre chamadas, a
// parada por falhas seguidas e o registro no syncLog.

/**
 * Os chamados abertos direto no Kyria começam em 30/07/2026 (conferido em 16/12/2026: o 1º com `ticket_created`). Antes de julho/26 todos vieram
 * migrados, sem campos personalizados e sem histórico útil, então nem são lidos.
 */
export const NATIVOS_DESDE = "2026-07-01";
const JANELA_DIAS = 35;
// A API aceita 60 requisições por minuto por chave: uma a cada 1,1 s deixa folga e evita viver no 429.
const INTERVALO_MS = 1100;
// Falha de um chamado (apagado no Kyria, instabilidade pontual) não derruba a carga; muitas seguidas = API fora, aí para.
const MAX_FALHAS_SEGUIDAS = 10;

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type FiltrosPeriodo = { from?: string; to?: string };

/**
 * Sem filtro: os chamados em aberto, os atualizados ou com apontamento nos últimos 35 dias. Com o período do "Sinc. Filtros": os ABERTOS nos
 * meses do período (é a carga inicial). Só de NATIVOS_DESDE em diante, mais recentes primeiro. Editar um campo nem sempre muda o `updatedAt`
 * do chamado (conferido em 16/12/2026), por isso a janela relê sem comparar datas.
 */
export async function chamadosDaJanela(filtros?: FiltrosPeriodo): Promise<{ id: string; updatedAt: Date; closedAt: Date | null; historicoLidoEm: Date | null }[]> {
  if (filtros?.from || filtros?.to) {
    const meses = mesesDoFiltro(filtros);
    const de = meses[0].from;
    const ate = meses[meses.length - 1].to;
    return prisma.$queryRaw`
      SELECT id, updated_at AS "updatedAt", closed_at AS "closedAt", historico_lido_em AS "historicoLidoEm" FROM kyria_tickets
      WHERE opened_at >= ${NATIVOS_DESDE}::date
        AND (opened_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN ${de}::date AND ${ate}::date
      ORDER BY opened_at DESC`;
  }
  return prisma.$queryRaw`
    SELECT t.id, t.updated_at AS "updatedAt", t.closed_at AS "closedAt", t.historico_lido_em AS "historicoLidoEm" FROM kyria_tickets t
    WHERE t.opened_at >= ${NATIVOS_DESDE}::date
      AND (t.closed_at IS NULL
        OR t.updated_at >= now() - make_interval(days => ${JANELA_DIAS}::int)
        OR EXISTS (SELECT 1 FROM kyria_time_entries e WHERE e.ticket_id = t.id AND e.started_at >= now() - make_interval(days => ${JANELA_DIAS}::int)))
    ORDER BY t.opened_at DESC`;
}

/** Percorre os chamados chamando `ler` para cada um, no ritmo da API, e grava o resultado no syncLog. */
export async function percorrerChamados(o: {
  jobName: string;
  recurso: string;
  query: string;
  unidade: string;
  ids: () => Promise<string[]>;
  ler: (ticketId: string, leitura: LeituraKyria) => Promise<number>;
}): Promise<void> {
  const inicio = new Date();
  try {
    const ids = await o.ids();
    let lidos = 0;
    let gravados = 0;
    let falhas = 0;
    let ultimaFalha = "";
    await comLeitura({ jobName: o.jobName, recurso: o.recurso, paginado: false }, async (leitura) => {
      let seguidas = 0;
      for (const ticketId of ids) {
        const t0 = Date.now();
        try {
          gravados += await o.ler(ticketId, leitura);
          lidos++;
          seguidas = 0;
        } catch (erro) {
          falhas++;
          seguidas++;
          ultimaFalha = erro instanceof Error ? erro.message : String(erro);
          if (seguidas >= MAX_FALHAS_SEGUIDAS) throw new Error(`${seguidas} chamados seguidos falharam, leitura interrompida (${lidos} de ${ids.length} lidos). Última falha: ${ultimaFalha}`);
        }
        await esperar(Math.max(0, INTERVALO_MS - (Date.now() - t0)));
      }
    });
    await prisma.syncLog.create({
      data: {
        jobName: o.jobName,
        query: o.query,
        // Nada lido com falha = erro; falha pontual aparece na mensagem.
        status: falhas > 0 && lidos === 0 ? "error" : "success",
        message:
          `${lidos} de ${ids.length} chamados, ${gravados} ${o.unidade} em ${((Date.now() - inicio.getTime()) / 1000).toFixed(1)}s` +
          (falhas > 0 ? ` — ${falhas} chamado(s) com falha (última: ${ultimaFalha})` : ""),
        duracaoMs: Date.now() - inicio.getTime(),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prisma.syncLog.create({ data: { jobName: o.jobName, query: o.query, status: "error", message, duracaoMs: Date.now() - inicio.getTime() } });
    console.error(`[${o.jobName}] falhou:`, message);
  }
}
