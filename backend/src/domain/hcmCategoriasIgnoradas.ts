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

/** Domínio do HCM com os nomes das categorias. */
export const DOMINIO_CATEGORIA = "LCateSo";

export interface ContagemCategoria {
  cateso: number | null;
  colaboradores: number;
  ativos: number;
  consultores: number;
}

/** O que há no espelho por categoria, contando TODOS (inclusive os ignorados): é o que a tela de configuração mostra antes de marcar. */
export function contagemPorCategoria(): Promise<ContagemCategoria[]> {
  return prisma.$queryRaw<ContagemCategoria[]>`
    SELECT c.cateso, count(*)::int AS colaboradores,
           count(*) FILTER (WHERE c.sitafa IS DISTINCT FROM 7)::int AS ativos,
           count(co.codusu)::int AS consultores
    FROM hcm_colaboradores c
    LEFT JOIN consultor_vinculos v ON v.hcm_numemp = c.numemp AND v.hcm_tipcol = c.tipcol AND v.hcm_numcad = c.numcad
    LEFT JOIN consultores co ON co.codemp = v.codemp AND co.codusu = v.codusu AND co.removido_em_senior IS NULL
    WHERE c.removido_em_senior IS NULL
    GROUP BY c.cateso`;
}

export interface CategoriaEsocial {
  cateso: number;
  /** Nome no dicionário do HCM; nulo quando o código está na base (ou marcado) e o domínio não o tem. */
  descricao: string | null;
  colaboradores: number;
  ativos: number;
  consultores: number;
  ignorada: boolean;
}

/** Junta as opções do dicionário, o que há na base e o que está marcado: nenhum dos três esconde um código dos outros. */
export function montarCategorias(dominio: { keynam: string; valkey: string }[], contagens: ContagemCategoria[], marcadas: number[]) {
  const nomes = new Map(dominio.map((o) => [Number(o.keynam), String(o.valkey).trim()]));
  const porCodigo = new Map(contagens.filter((c) => c.cateso != null).map((c) => [c.cateso as number, c]));
  const ignoradas = new Set(marcadas);
  const codigos = [...new Set([...nomes.keys(), ...porCodigo.keys(), ...ignoradas])].filter((n) => Number.isInteger(n)).sort((a, b) => a - b);
  const categorias: CategoriaEsocial[] = codigos.map((cateso) => {
    const c = porCodigo.get(cateso);
    return {
      cateso,
      descricao: nomes.get(cateso) ?? null,
      colaboradores: c?.colaboradores ?? 0,
      ativos: c?.ativos ?? 0,
      consultores: c?.consultores ?? 0,
      ignorada: ignoradas.has(cateso),
    };
  });
  return { categorias, semCategoria: contagens.find((c) => c.cateso == null)?.colaboradores ?? 0 };
}

/** Lista de códigos vinda da tela; qualquer item inválido recusa o pedido inteiro. */
export function lerCategorias(v: unknown): number[] | null {
  if (!Array.isArray(v) || !v.every((n) => Number.isInteger(n) && n >= 0 && n <= 99999)) return null;
  return [...new Set(v as number[])];
}

export async function listarCategoriasIgnoradas(): Promise<number[]> {
  return (await prisma.rhCategoriaEsocialIgnorada.findMany({ select: { cateso: true } })).map((c) => c.cateso);
}

/** Grava o conjunto marcado; quem já estava mantém quem marcou e quando. */
export async function salvarCategoriasIgnoradas(categorias: number[], userId: number): Promise<void> {
  await prisma.$transaction([
    prisma.rhCategoriaEsocialIgnorada.deleteMany({ where: { cateso: { notIn: categorias } } }),
    prisma.rhCategoriaEsocialIgnorada.createMany({ data: categorias.map((cateso) => ({ cateso, criadoPor: userId })), skipDuplicates: true }),
  ]);
}

/** Quantas categorias estão marcadas (o aviso das telas de Pessoas). */
export function contarCategoriasIgnoradas(): Promise<number> {
  return prisma.rhCategoriaEsocialIgnorada.count();
}
