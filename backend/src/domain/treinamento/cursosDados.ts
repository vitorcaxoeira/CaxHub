import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { valorHoraSugerido } from "./cursos";

// Leituras de banco dos treinamentos (fase 2): a sugestão de valor/hora de um colaborador e as consultas-base usadas pela tela
// Treinamento › Treinamentos e pelo painel Pessoas › Treinamento. As contas são as de cursos.ts; aqui elas aparecem em SQL porque a lista do
// kit filtra e ordena por coluna no banco.

type Chave = { numemp: number; tipcol: number; numcad: number };

/**
 * Valor/hora sugerido para o colaborador na data de referência (AAAA-MM-DD):
 *  1) consultor vinculado (consultor_vinculos) com custo-hora calculado (consultor_custo_hora): o do mês, ou o último antes; sem nenhum
 *     antes, o primeiro depois (o job só guarda os meses recentes);
 *  2) senão, salário do HCM: mensalista ÷ horas do mês (parâmetro de custo `horas_mes`, 220 sem ele), horista direto.
 */
export async function sugerirValorHora(k: Chave, referencia: string): Promise<{ valor: number; origem: string } | null> {
  const ref = `${referencia.slice(0, 7)}-01`;
  const [custo] = await prisma.$queryRaw<{ valor: number; competencia: string; origem: string }[]>(Prisma.sql`
    SELECT h.custo_hora::float8 AS valor, to_char(h.competencia, 'YYYY-MM-DD') AS competencia, h.origem
    FROM consultor_vinculos v
    JOIN consultor_custo_hora h ON h.codemp = v.codemp AND h.codusu = v.codusu
    WHERE v.hcm_numemp = ${k.numemp} AND v.hcm_tipcol = ${k.tipcol} AND v.hcm_numcad = ${k.numcad}
    ORDER BY (h.competencia <= ${ref}::date) DESC, abs(h.competencia - ${ref}::date), h.competencia DESC
    LIMIT 1`);
  const [col, parametro] = await Promise.all([
    prisma.hcmColaborador.findFirst({ where: { numemp: k.numemp, tipcol: k.tipcol, numcad: k.numcad }, select: { valsal: true, tipsal: true } }),
    prisma.custoParametro.findUnique({ where: { chave: "horas_mes" } }).catch(() => null),
  ]);
  const horasMes = parametro ? Number(parametro.valor) : null;
  return valorHoraSugerido({
    custoConsultor: custo ?? null,
    salario: col?.valsal != null ? { valor: Number(col.valsal), tipsal: col.tipsal ?? null } : null,
    horasMes: Number.isFinite(horasMes) ? horasMes : null,
  });
}

/** Valor/hora usado (ajustado por cima do sugerido) e custo das horas de um participante `p`, em SQL. */
export const VALOR_HORA_SQL = Prisma.sql`COALESCE(p.valor_hora_ajustado, p.valor_hora_sugerido)`;
export const CUSTO_HORAS_SQL = Prisma.sql`COALESCE(round(p.horas * ${VALOR_HORA_SQL}, 2), 0)`;

/** Uma linha por curso, com as contas da planilha (lista do kit e detalhe). `filtros` sobre `cu`. */
export function cursosSql(filtros: Prisma.Sql = Prisma.sql`TRUE`): Prisma.Sql {
  return Prisma.sql`
    SELECT cu.id, cu.nome, CASE cu.modalidade WHEN 'presencial' THEN 'Presencial' ELSE 'Online' END AS modalidade, cu.ano,
           cu.inicio, cu.fim, cu.carga_horaria::float8 AS "cargaHoraria",
           count(p.id)::int AS participantes,
           COALESCE(sum(p.horas), 0)::float8 AS horas,
           COALESCE(sum(${CUSTO_HORAS_SQL}), 0)::float8 AS "custoHoras",
           (cu.valor_inscricao + cu.valor_viagem)::float8 AS "valorCurso",
           (COALESCE(sum(${CUSTO_HORAS_SQL}), 0) + cu.valor_inscricao + cu.valor_viagem)::float8 AS investimento,
           count(p.id) FILTER (WHERE p.horas IS NULL OR ${VALOR_HORA_SQL} IS NULL)::int AS pendentes,
           cu.nota_fiscal AS "notaFiscal", cu.origem
    FROM treinamento_cursos cu
    LEFT JOIN treinamento_participantes p ON p.curso_id = cu.id
    WHERE ${filtros}
    GROUP BY cu.id`;
}

/** Período do filtro sobre o curso: pela data de início; sem data, pelo ano (a planilha 2026 não tinha datas). */
export const cursoNoPeriodo = (de: string, ate: string) =>
  Prisma.sql`(CASE WHEN cu.inicio IS NOT NULL THEN cu.inicio BETWEEN ${de}::date AND ${ate}::date
    ELSE cu.ano BETWEEN ${Number(de.slice(0, 4))} AND ${Number(ate.slice(0, 4))} END)`;
