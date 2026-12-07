import { Prisma } from "@prisma/client";
import { Request } from "express";
import { categoriaNaoIgnoradaSql } from "../hcmCategoriasIgnoradas";

// Filtro único das telas de RH. Os mesmos parâmetros valem para todas (a tela guarda e reenvia):
//   de / ate     período (AAAA-MM-DD). Padrão: os 12 meses fechados até hoje.
//   empresa      numemp
//   filial       codfil
//   tipcol       lista (1 Empregado, 2 Terceiro, 3 Parceiro), separada por vírgula
//   situacao     lista de situações do cadastro (R034FUN.SitAfa: 1 Trabalhando, 7 Demitido...), separada por vírgula; sem ela não filtra
//   ccu          centro de custo (codccu)
//   local        numloc
//   cargo        "estcar:codcar"
// Os atributos do colaborador (centro de custo, local, cargo, filial) são os ATUAIS do cadastro.
// O histórico existe (hcm_historico_*), mas fatiar o passado pelo histórico muda o número de acordo
// com a data, e a tela precisa mostrar o mesmo total em qualquer recorte.

export interface FiltroRh {
  de: string;
  ate: string;
  empresa?: number;
  filial?: number;
  tipcol?: number[];
  /** true quando `tipcol` veio do padrão da tela (ex.: só empregados), não de uma escolha do usuário. */
  tipcolImplicito?: boolean;
  /** Situação ATUAL do colaborador no cadastro (hcm_colaboradores.sitafa). Sem a lista, todas as situações entram. */
  situacao?: number[];
  ccu?: string;
  local?: number;
  cargo?: { estcar: number; codcar: string };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function isoValido(v: unknown): v is string {
  if (typeof v !== "string" || !ISO.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function inteiro(v: unknown): number | undefined {
  if (typeof v !== "string" || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isInteger(n) ? n : undefined;
}

export function hojeIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function somarMeses(iso: string, meses: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + meses);
  return d.toISOString().slice(0, 10);
}

export function primeiroDiaDoMes(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/** Lê o filtro da query string. Valor inválido é ignorado (cai no padrão), nunca vira SQL.
 * `tipcolPadrao`: recorte de tipo de colaborador que a tela aplica quando o usuário não escolheu um
 * (ponto, absenteísmo e férias medem empregados: terceiros e parceiros não seguem a jornada CLT). */
export function lerFiltro(req: Request, tipcolPadrao?: number[]): FiltroRh {
  const q = req.query;
  const hoje = hojeIso();
  const ate = isoValido(q.ate) ? q.ate : hoje;
  // Padrão: 12 meses terminando no mês de `ate` (do dia 1 de 11 meses antes até `ate`).
  const de = isoValido(q.de) ? q.de : primeiroDiaDoMes(somarMeses(ate, -11));
  const f: FiltroRh = { de: de <= ate ? de : ate, ate };
  const empresa = inteiro(q.empresa);
  if (empresa !== undefined) f.empresa = empresa;
  const filial = inteiro(q.filial);
  if (filial !== undefined) f.filial = filial;
  if (typeof q.tipcol === "string" && q.tipcol.trim()) {
    const lista = q.tipcol.split(",").map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 9);
    if (lista.length) f.tipcol = lista;
  }
  if (typeof q.situacao === "string" && q.situacao.trim()) {
    const lista = q.situacao.split(",").map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 999);
    if (lista.length) f.situacao = lista;
  }
  if (!f.tipcol && tipcolPadrao) {
    f.tipcol = tipcolPadrao;
    f.tipcolImplicito = true;
  }
  if (typeof q.ccu === "string" && /^[A-Za-z0-9._-]{1,18}$/.test(q.ccu)) f.ccu = q.ccu;
  const local = inteiro(q.local);
  if (local !== undefined) f.local = local;
  if (typeof q.cargo === "string") {
    const m = /^(\d{1,5}):([A-Za-z0-9._-]{1,12})$/.exec(q.cargo);
    if (m) f.cargo = { estcar: Number(m[1]), codcar: m[2] };
  }
  return f;
}

export interface PessoaPonto {
  numemp: number;
  tipcol: number;
  numcad: number;
}

/** "numemp:tipcol:numcad" do detalhe nominal. Um parâmetro só, com nome próprio: a requisição leva junto o filtro da tela, que também tem
 * `tipcol`, e dois parâmetros com o mesmo nome chegavam como lista. */
export function lerPessoa(v: unknown): PessoaPonto | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{1,9}):(\d{1,2}):(\d{1,9})$/.exec(v);
  return m ? { numemp: Number(m[1]), tipcol: Number(m[2]), numcad: Number(m[3]) } : null;
}

/** "AAAA-MM" de um detalhe mensal. Só vale mês que está dentro do período do filtro. */
export function lerMes(v: unknown, f: FiltroRh): string | null {
  if (typeof v !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return null;
  return v >= f.de.slice(0, 7) && v <= f.ate.slice(0, 7) ? v : null;
}

/** Condições (AND) sobre a tabela de colaboradores de alias `c`. Sempre retorna um fragmento
 * válido: no mínimo, deixa de fora quem já foi removido no Senior (a varredura da sincronização só
 * marca a linha; TODA consulta do RH sobre tabela de fatos `hcm_*` precisa ignorar as marcadas) e
 * quem é de categoria eSocial ignorada (domain/hcmCategoriasIgnoradas.ts).
 * O período fica por conta de cada tela. */
export function condicoesColaborador(f: FiltroRh, alias = "c"): Prisma.Sql {
  const a = Prisma.raw(alias);
  const partes: Prisma.Sql[] = [Prisma.sql`${a}.removido_em_senior IS NULL`, categoriaNaoIgnoradaSql(alias)];
  if (f.empresa !== undefined) partes.push(Prisma.sql`${a}.numemp = ${f.empresa}`);
  if (f.filial !== undefined) partes.push(Prisma.sql`${a}.codfil = ${f.filial}`);
  if (f.tipcol) partes.push(Prisma.sql`${a}.tipcol IN (${Prisma.join(f.tipcol)})`);
  if (f.situacao) partes.push(Prisma.sql`${a}.sitafa IN (${Prisma.join(f.situacao)})`);
  if (f.ccu !== undefined) partes.push(Prisma.sql`${a}.codccu = ${f.ccu}`);
  if (f.local !== undefined) partes.push(Prisma.sql`${a}.numloc = ${f.local}`);
  if (f.cargo) partes.push(Prisma.sql`${a}.estcar = ${f.cargo.estcar} AND ${a}.codcar = ${f.cargo.codcar}`);
  return Prisma.join(partes, " AND ");
}

/** Quem vê nome e valor individual. Hoje só chegam às rotas de RH o admin e o gestor do DHO
 * (routes/rh/index.ts), e os dois veem tudo. A supressão de grupos pequenos (comum.ts, GRUPO_MINIMO) continua no cálculo das telas para o dia em
 * que existir um papel que veja só o agregado: bastaria esta função devolver false para ele. */
export function veIndividual(_req: Request): boolean {
  return true;
}

/** Menor grupo que um papel só-agregado poderia ver: abaixo disso o número identificaria a pessoa (ex.: o
 * salário médio de um cargo com 1 ocupante é o salário dele). Quem vê o individual não tem supressão. */
export const GRUPO_MINIMO = 3;
