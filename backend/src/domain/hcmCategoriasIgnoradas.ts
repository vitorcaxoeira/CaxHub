import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";

// Categorias eSocial (R034FUN.CateSo) marcadas em Pessoas › Configurações: o colaborador de uma delas fica fora de TODOS os dashboards
// do HCM (telas de Pessoas, horas do ponto na bonificação e nas Análises Kyria, custo-hora pela folha). A regra mora só aqui: quem lê
// colaborador ou fato de pessoa do HCM usa um destes fragmentos (hcmCategoriasIgnoradas.test.ts cobra). Colaborador sem categoria
// (nula) nunca é ignorado, e sem categoria marcada nada muda.

/** Condição sobre uma linha de hcm_colaboradores de apelido `alias`. */
export function categoriaNaoIgnoradaSql(alias: string): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM rh_categorias_esocial_ignoradas ri WHERE ri.cateso = ${a}.cateso)`;
}

/** O colaborador desta chave é de categoria ignorada? Os parâmetros aceitam valor ou coluna (Prisma.sql). */
export function colaboradorIgnoradoSql(numemp: unknown, tipcol: unknown, numcad: unknown): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM hcm_colaboradores hi JOIN rh_categorias_esocial_ignoradas ri ON ri.cateso = hi.cateso
    WHERE hi.numemp = ${numemp} AND hi.tipcol = ${tipcol} AND hi.numcad = ${numcad})`;
}

/** Mesma regra a partir da chave do colaborador, para consultas sobre fatos (ponto, banco de horas, contabilização) ou vínculos. */
export function colaboradorNaoIgnoradoSql(numemp: unknown, tipcol: unknown, numcad: unknown): Prisma.Sql {
  return Prisma.sql`NOT ${colaboradorIgnoradoSql(numemp, tipcol, numcad)}`;
}

export async function colaboradorIgnorado(c: { numemp: number; tipcol: number; numcad: number }): Promise<boolean> {
  const [linha] = await prisma.$queryRaw<{ ignorado: boolean }[]>(Prisma.sql`SELECT ${colaboradorIgnoradoSql(c.numemp, c.tipcol, c.numcad)} AS ignorado`);
  return linha.ignorado;
}

/** Quantas categorias estão marcadas (o aviso das telas de Pessoas). */
export function contarCategoriasIgnoradas(): Promise<number> {
  return prisma.rhCategoriaEsocialIgnorada.count();
}
