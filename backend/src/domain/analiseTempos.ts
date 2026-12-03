import { Prisma } from "@prisma/client";
import { SITRAT_CANCELADO } from "./ratDominio";

// Análises Kyria › Análise de Tempos (02/12/2026): para cada consultor ligado ao Kyria, o tempo apontado no mês comparado com o tempo no Kyria.
//   CLT: horas apontadas = horas trabalhadas do ponto (HCM) + extras (créditos do banco de horas no mês; débitos não descontam). Mesma conta de
//        domain/bonificacaoHoras.ts (horasDoMes), reaproveitada pelos fragmentos de SQL daquele arquivo.
//   PJ:  horas apontadas = horas realizadas no CaxHub no mês (itens de RAT + sessões encerradas e não confirmadas). Mesma regra de
//        horasRealizadasPorConsultorNoPeriodo (domain/resumoConsultor.ts), em SQL porque a lista filtra e ordena no banco.
// Vínculo: o tipo do colaborador no HCM (hcm_colaboradores.tipcol). 1 = CLT; qualquer outro valor, ou sem vínculo HCM, = PJ. Colaborador de
// categoria eSocial ignorada (domain/hcmCategoriasIgnoradas.ts) vale como sem vínculo HCM.

/** Código do tipo de colaborador que é CLT no HCM. */
export const TIPCOL_CLT = 1;

export type TipoVinculo = "CLT" | "PJ";

export function tipoDeVinculo(tipcol: number | null | undefined): TipoVinculo {
  return tipcol === TIPCOL_CLT ? "CLT" : "PJ";
}

/**
 * Minutos apontados no CaxHub por um consultor PJ no mês (mês de Brasília). Mesmo critério da Home: RAT que não está cancelada nem removida no
 * Senior (horas com início e fim) e sessões encerradas, não confirmadas e não excluídas. `codemp` e `codfor` são expressões SQL (colunas da
 * consulta de fora), não valores.
 */
export function minutosApontadosPjSql(codemp: Prisma.Sql, codfor: Prisma.Sql, ini: string, fim: string): Prisma.Sql {
  return Prisma.sql`(
    COALESCE((
      SELECT SUM(ri.horfim - ri.horini)
      FROM rat_itens ri JOIN rats r ON r.id = ri."ratId"
      WHERE r.codemp = ${codemp} AND r.codfor = ${codfor}
        AND ri.datati >= ${ini}::date AND ri.datati < ${fim}::date
        AND ri.removido_em_senior IS NULL AND r.removido_em_senior IS NULL
        AND r.sitrat <> ${SITRAT_CANCELADO} AND ri.horini IS NOT NULL AND ri.horfim > ri.horini
    ), 0)
    + COALESCE((
      SELECT SUM(ROUND(EXTRACT(EPOCH FROM (s.fim - s.inicio)) / 60))
      FROM atividade_sessoes_execucao s JOIN atividades_consultor a ON a.id = s."atividadeId"
      WHERE a.codemp = ${codemp} AND a.codfor = ${codfor} AND a.sitreg = 'A'
        AND s.confirmada = FALSE AND s.fim IS NOT NULL AND s."excluidaEm" IS NULL
        AND (s.inicio AT TIME ZONE 'America/Sao_Paulo')::date >= ${ini}::date
        AND (s.inicio AT TIME ZONE 'America/Sao_Paulo')::date < ${fim}::date
    ), 0)
  )::float8`;
}
