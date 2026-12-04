import { Prisma } from "@prisma/client";
import { percentualDe } from "./bonificacao";
import { colaboradorNaoIgnoradoSql } from "./hcmCategoriasIgnoradas";

// Horas do mês de um atendente, usada pelas telas Horas Kyria x Trabalhadas e Análise de Tempos e pelo indicador "% do ponto apontado":
//   extras                = CRÉDITOS do banco de horas no mês: lançamentos (HCM, R011LAN) DATADOS no mês, com sinal "+" e situação de crédito
//                           (tipsit 16), no valor lançado no banco (já com o adicional: crédito 100% vale em dobro). Regra da RH (Priscila
//                           Brehmer, 03/12/2026): atraso, saída e falta NÃO descontam (as horas do ponto já são as realmente trabalhadas).
//   saldo do banco no mês = créditos − débitos, sem o saldo anterior: só informativo, mostrado na tela
//   total do mês          = horas trabalhadas do ponto + extras
//   ocioso                = total do mês − horas apontadas no Kyria
//   %                     = horas do Kyria ÷ total do mês
// Colaborador de categoria eSocial ignorada (domain/hcmCategoriasIgnoradas.ts) não tem linha nenhuma aqui: vale como sem vínculo HCM.
// Lançamento apagado no Senior só fica de fora depois de marcado como removido (detecção de excluídos do job do HCM em "Marcar").
// O saldo foi conferido com o relatório "Banco de Horas Analítico" do colaborador 62 em 10/2026: -02:53 (final 02:28 - inicial 05:21).

// Filtros de cada fonte, usados pelo relatório, pela apuração e pelo modal de comprovação (domain/bonificacaoComprovante.ts): o que é somado
// na tela e o que o modal lista vêm do mesmo lugar. Os parâmetros aceitam valor ou coluna (Prisma.sql).

/** Linhas do ponto que são horas trabalhadas no mês. Apelidos esperados: `sp` (hcm_situacao_ponto) e `st` (hcm_situacoes). */
export function filtroPontoTrabalhadoSql(numemp: unknown, tipcol: unknown, numcad: unknown, ini: string, fim: string): Prisma.Sql {
  return Prisma.sql`sp.numemp = ${numemp} AND sp.tipcol = ${tipcol} AND sp.numcad = ${numcad}
    AND st.conabs = 2 AND sp.removido_em_senior IS NULL AND sp.datapu >= ${ini}::date AND sp.datapu < ${fim}::date
    AND ${colaboradorNaoIgnoradoSql(Prisma.sql`sp.numemp`, Prisma.sql`sp.tipcol`, Prisma.sql`sp.numcad`)}`;
}

/** Lançamentos do banco de horas datados no mês. Apelido esperado: `bh` (hcm_lancamentos_bh). */
export function filtroBancoDoMesSql(numemp: unknown, tipcol: unknown, numcad: unknown, ini: string, fim: string): Prisma.Sql {
  return Prisma.sql`bh.numemp = ${numemp} AND bh.tipcol = ${tipcol} AND bh.numcad = ${numcad} AND bh.removido_em_senior IS NULL
    AND bh.datlan >= ${ini}::date AND bh.datlan < ${fim}::date
    AND ${colaboradorNaoIgnoradoSql(Prisma.sql`bh.numemp`, Prisma.sql`bh.tipcol`, Prisma.sql`bh.numcad`)}`;
}

/** Apontamentos do Kyria com duração, iniciados no mês (dias de Brasília). Apelido esperado: `en` (kyria_time_entries). */
export function filtroKyriaNoMesSql(ini: string, fim: string): Prisma.Sql {
  return Prisma.sql`en.minutes IS NOT NULL
    AND (en.started_at AT TIME ZONE 'America/Sao_Paulo') >= ${ini}::date AND (en.started_at AT TIME ZONE 'America/Sao_Paulo') < ${fim}::date`;
}

/** Subconsulta (coluna `area`) com a(s) etiqueta(s) do grupo de chave "area" do chamado; duas viram "A + B" (a hora não conta duas vezes). */
export function areaDoChamadoSql(ticketId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT string_agg(l.name, ' + ' ORDER BY l.name) AS area
    FROM kyria_ticket_labels tl
    JOIN kyria_labels l ON l.id = tl.label_id
    JOIN kyria_label_groups g ON g.id = l.group_id AND g.key = 'area'
    WHERE tl.ticket_id = ${ticketId}`;
}

/** Tipo de situação do HCM das horas a crédito (extras e crédito de banco de horas). */
export const TIPSIT_CREDITO = 16;

/** O lançamento do banco conta como horas do banco? Crédito (sinal "+") de uma situação de crédito. Apelido esperado: `bh`. */
export function creditoDoBancoSql(): Prisma.Sql {
  return Prisma.sql`(btrim(bh.sinlan) = '+' AND EXISTS (SELECT 1 FROM hcm_situacoes sc WHERE sc.codsit = bh.codsit AND sc.tipsit = ${TIPSIT_CREDITO}))`;
}

/** Banco de horas do mês, em minutos: `minutos` = saldo com sinal (informativo) e `creditos` = o que entra como extra. Nulos sem lançamento. */
export function bancoDoMesSql(numemp: unknown, tipcol: unknown, numcad: unknown, ini: string, fim: string): Prisma.Sql {
  return Prisma.sql`
    SELECT sum(CASE btrim(bh.sinlan) WHEN '+' THEN bh.qtdhor WHEN '-' THEN -bh.qtdhor ELSE 0 END)::float8 AS minutos,
           sum(CASE WHEN ${creditoDoBancoSql()} THEN bh.qtdhor ELSE 0 END)::float8 AS creditos
    FROM hcm_lancamentos_bh bh
    WHERE ${filtroBancoDoMesSql(numemp, tipcol, numcad, ini, fim)}`;
}

export interface HorasDoMes {
  minutosExtras: number;
  minutosTotal: number;
  /** Negativo quando o Kyria tem mais horas que o total do mês. */
  minutosOcioso: number;
  percentual: number | null;
}

export function horasDoMes({ trabalhadas, creditosBanco, kyria }: { trabalhadas: number; creditosBanco: number | null; kyria: number }): HorasDoMes {
  const minutosExtras = creditosBanco ?? 0;
  const minutosTotal = trabalhadas + minutosExtras;
  return {
    minutosExtras,
    minutosTotal,
    minutosOcioso: Math.round((minutosTotal - kyria) * 100) / 100,
    percentual: percentualDe(kyria, minutosTotal),
  };
}
