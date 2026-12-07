import { prisma } from "../db/prisma";
import { RAT_ITEM_VALIDO } from "./eficienciaDados";
import { SITPRO_GANHAS } from "./propostasDominio";
import { ItemEncerrado } from "./planoEvolucao/eficienciaGlobal";

// Encerramento de ITEM da proposta pelo quadro Kanban (decisão do Vitor, 07/12/2026). O item do Senior não tem data de encerramento,
// então ela é DERIVADA, sem coluna gravada: o item está encerrado quando TODAS as alocações ativas dele estão numa coluna final do quadro
// (`QuadroColuna.ehFinal`), e `encerradoEm` é o dia da última entrada numa coluna final entre elas (fuso de São Paulo). Mover um cartão
// de volta reabre o item. Item sem nenhuma alocação ativa não conta como encerrado.

const FUSO = "America/Sao_Paulo";

export interface PeriodoEncerramento {
  /** "AAAA-MM-DD" */
  inicio: string;
  fim: string;
  /** depexe do ITEM da proposta que formam a área. */
  departamentosArea: number[];
}

interface LinhaItem {
  codemp: number;
  codpro: number;
  seqite: number;
  orcado: number;
  executado: number;
  encerrado_em: string;
  data_prevista_fim: string | null;
}

/**
 * Itens da área (propostas ganhas, não removidas do Senior) encerrados DENTRO do período, com o orçado, o executado até o fim do período,
 * a data prevista de fim do item e os consultores com alocação ativa nele.
 */
export async function carregarItensEncerrados(periodo: PeriodoEncerramento): Promise<ItemEncerrado[]> {
  if (periodo.departamentosArea.length === 0) return [];
  const ganhas = [...SITPRO_GANHAS];
  const linhas = await prisma.$queryRaw<LinhaItem[]>`
    WITH aloc AS (
      SELECT ac.codemp, ac.codpro, ac.seqite, COALESCE(qc."ehFinal", false) AS final,
             (SELECT MAX(h."movidoEm") FROM atividade_historico_movimentacao h
                JOIN quadro_colunas c2 ON c2.id = h."colunaNovaId"
               WHERE h."atividadeId" = ac.id AND c2."ehFinal") AS fechou
      FROM atividades_consultor ac
      LEFT JOIN quadro_colunas qc ON qc.id = ac."colunaId"
      WHERE ac.sitreg = 'A' AND ac.removido_em_senior IS NULL
    ),
    itens AS (
      SELECT codemp, codpro, seqite, bool_and(final) AS todas, MAX(fechou) AS fechou
      FROM aloc GROUP BY codemp, codpro, seqite
    )
    SELECT pi.codemp, pi.codpro, pi.seqite,
           COALESCE(pi.qtdhor, 0)::int AS orcado,
           COALESCE(ex.minutos, 0)::int AS executado,
           (((i.fechou AT TIME ZONE 'UTC') AT TIME ZONE ${FUSO})::date)::text AS encerrado_em,
           pl."dataPrevistaFim"::text AS data_prevista_fim
    FROM itens i
    JOIN propostas_itens pi ON pi.codemp = i.codemp AND pi.codpro = i.codpro AND pi.seqite = i.seqite
    JOIN propostas p ON p.codemp = pi.codemp AND p.codpro = pi.codpro
    LEFT JOIN proposta_item_planejamento pl ON pl.codemp = pi.codemp AND pl.codpro = pi.codpro AND pl.seqite = pi.seqite
    LEFT JOIN LATERAL (
      SELECT SUM(ri.horfim - ri.horini)::int AS minutos
      FROM rat_itens ri JOIN rats r ON r.id = ri."ratId"
      WHERE ri.codemp = pi.codemp AND ri.codpro = pi.codpro AND ri.seqite = pi.seqite
        AND ${RAT_ITEM_VALIDO} AND ri.datati <= ${periodo.fim}::date
    ) ex ON true
    WHERE i.todas AND i.fechou IS NOT NULL
      AND pi.removido_em_senior IS NULL AND p.removido_em_senior IS NULL
      AND p.sitpro = ANY(${ganhas}::int[]) AND pi.depexe = ANY(${periodo.departamentosArea}::int[])
      AND ((i.fechou AT TIME ZONE 'UTC') AT TIME ZONE ${FUSO})::date BETWEEN ${periodo.inicio}::date AND ${periodo.fim}::date
    ORDER BY pi.codemp, pi.codpro, pi.seqite
  `;
  if (linhas.length === 0) return [];

  // Quem tem alocação ativa em cada item (para o cronograma de cada consultor).
  const chaves = linhas.map((l) => `${l.codemp}-${l.codpro}-${l.seqite}`);
  const aloc = await prisma.$queryRaw<{ codemp: number; codpro: number; seqite: number; codfor: number }[]>`
    SELECT DISTINCT ac.codemp, ac.codpro, ac.seqite, ac.codfor
    FROM atividades_consultor ac
    WHERE ac.sitreg = 'A' AND ac.removido_em_senior IS NULL
      AND (ac.codemp || '-' || ac.codpro || '-' || ac.seqite) = ANY(${chaves}::text[])
  `;
  const porItem = new Map<string, number[]>();
  for (const a of aloc) {
    const k = `${a.codemp}-${a.codpro}-${a.seqite}`;
    porItem.set(k, [...(porItem.get(k) ?? []), a.codfor]);
  }
  return linhas.map((l) => ({
    codemp: l.codemp,
    codpro: l.codpro,
    seqite: l.seqite,
    orcadoMin: l.orcado,
    executadoMin: l.executado,
    encerradoEm: l.encerrado_em,
    dataPrevistaFim: l.data_prevista_fim,
    codfors: porItem.get(`${l.codemp}-${l.codpro}-${l.seqite}`) ?? [],
  }));
}

/**
 * Mover o cartão `atividadeId` para uma coluna final encerraria o item? (as OUTRAS alocações ativas dele já estão em coluna final).
 * Usado para exigir a data prevista de fim do item ao encerrar.
 */
export async function moverEncerraItem(atividadeId: number): Promise<{ encerra: boolean; codemp: number; codpro: number; seqite: number; depexe: number | null } | null> {
  const a = await prisma.atividadeConsultor.findUnique({ where: { id: atividadeId }, select: { codemp: true, codpro: true, seqite: true } });
  if (!a) return null;
  const [item, outras] = await Promise.all([
    prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp: a.codemp, codpro: a.codpro, seqite: a.seqite } }, select: { depexe: true } }),
    prisma.atividadeConsultor.findMany({
      where: { codemp: a.codemp, codpro: a.codpro, seqite: a.seqite, sitreg: "A", removidoEmSenior: null, id: { not: atividadeId } },
      select: { coluna: { select: { ehFinal: true } } },
    }),
  ]);
  return { encerra: outras.every((o) => o.coluna?.ehFinal === true), codemp: a.codemp, codpro: a.codpro, seqite: a.seqite, depexe: item?.depexe ?? null };
}

/** O item da área tem data prevista de fim cadastrada (PropostaItemPlanejamento)? */
export async function itemTemDataPrevistaFim(codemp: number, codpro: number, seqite: number): Promise<boolean> {
  const p = await prisma.propostaItemPlanejamento.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } }, select: { dataPrevistaFim: true } });
  return p?.dataPrevistaFim != null;
}
