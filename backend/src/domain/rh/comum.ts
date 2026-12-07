import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { FiltroRh, GRUPO_MINIMO, somarMeses } from "./filtros";

// Peças compartilhadas pelas consultas de RH. Tudo aqui lê do espelho local (hcm_*): nenhuma tela
// do RH consulta o Senior ao vivo.

export function consulta<T>(sql: Prisma.Sql): Promise<T[]> {
  return prisma.$queryRaw<T[]>(sql);
}

/** Colaborador `alias` estava ativo em `data` (AAAA-MM-DD): já admitido e, se desligado, desligado
 * depois. Afastado (férias, licença, auxílio) conta como ativo, como no quadro do Senior. */
export function ativoEm(alias: string, data: string): Prisma.Sql {
  const a = Prisma.raw(alias);
  return Prisma.sql`(${a}.datadm <= ${data}::date AND (${a}.sitafa <> 7 OR ${a}.datafa > ${data}::date))`;
}

/** Série de inícios de mês entre `de` e `ate`, como tabela `m(mes date)`. */
export function mesesDoPeriodo(f: FiltroRh): Prisma.Sql {
  return Prisma.sql`generate_series(date_trunc('month', ${f.de}::date), date_trunc('month', ${f.ate}::date), interval '1 month') AS ms(mes)`;
}

/** Último dia do mês `mes`, limitado ao fim do período (o mês corrente fecha em `ate`). */
export function fimDoMes(coluna: string, f: FiltroRh): Prisma.Sql {
  return Prisma.sql`LEAST((${Prisma.raw(coluna)}::date + interval '1 month' - interval '1 day')::date, ${f.ate}::date)`;
}

/** Início do mês, limitado ao começo do período (o primeiro mês pode abrir no meio). */
export function inicioDoMes(coluna: string, f: FiltroRh): Prisma.Sql {
  return Prisma.sql`GREATEST(${Prisma.raw(coluna)}::date, ${f.de}::date)`;
}

export interface Grupo {
  rotulo: string;
  qtd: number;
  [campo: string]: string | number | null;
}

/** Supressão de grupos pequenos para quem não vê o individual (papel só-agregado): grupos com menos de
 * GRUPO_MINIMO pessoas viram uma linha "Demais" só com a quantidade; os valores deles somem. */
export function suprimir<T extends Grupo>(linhas: T[], individual: boolean, campoValores: string[] = []): Grupo[] {
  if (individual) return linhas;
  const grandes = linhas.filter((l) => l.qtd >= GRUPO_MINIMO);
  const pequenos = linhas.filter((l) => l.qtd < GRUPO_MINIMO);
  const soma = pequenos.reduce((acc, l) => acc + l.qtd, 0);
  const resultado: Grupo[] = [...grandes];
  if (soma >= GRUPO_MINIMO) {
    const demais: Grupo = { rotulo: `Demais (grupos com menos de ${GRUPO_MINIMO})`, qtd: soma };
    for (const c of campoValores) demais[c] = null;
    resultado.push(demais);
  }
  return resultado;
}

/** Nome do colaborador para exibição: o papel rh vê o nome; os outros, nada. */
export function nomeVisivel(nome: string | null, individual: boolean): string | null {
  return individual ? nome : null;
}

export const num = (v: unknown): number => (v == null ? 0 : Number(v));

export function pct(parte: number, total: number, casas = 1): number | null {
  if (!total) return null;
  return Math.round((parte / total) * 100 * 10 ** casas) / 10 ** casas;
}

/** Minutos -> horas decimais com precisão de minuto (4 casas: 0,0001 h = 0,36 s). O HH:MM da tela é feito arredondando horas × 60; com 1 casa
 * (6 minutos) um 7h35 chegaria como 7,6 e apareceria como 07:36. */
export function horas(minutos: number | null): number {
  return Math.round(((minutos ?? 0) / 60) * 10000) / 10000;
}

/** Horas decimais (7,5833) -> "07:35". A mesma regra do fmtHoras do frontend (components/rh/formato.ts): minutos inteiros, no mínimo 2 dígitos de
 * hora, sem separador de milhar, sinal na frente. Para os textos das contas dos modais. */
export function hhmm(h: number | null | undefined): string {
  if (h == null) return "—";
  const total = Math.round(Math.abs(h) * 60);
  const sinal = h < 0 && total > 0 ? "-" : "";
  return `${sinal}${String(Math.trunc(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export const MESES_ABREV = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "2026-03" -> "mar/26" */
export function rotuloMes(aaaaMm: string): string {
  const [a, m] = aaaaMm.split("-");
  return `${MESES_ABREV[Number(m) - 1]}/${a.slice(2)}`;
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem dos indicadores (04/12/2026): cada tela de Pessoas tem GET /rh/<tela>/detalhe, que devolve as linhas por trás do
// número clicado, com a mesma consulta da tela, e a conta aplicada. Quem não vê o individual recebe as linhas agrupadas, sem nomes.
// ---------------------------------------------------------------------------------------------

/** Qual número foi clicado: o indicador e, quando ele exige, o grupo (rótulo da barra ou da fatia, como a tela mostra) e o mês. */
export interface PedidoDeDetalhe {
  indicador: string;
  grupo?: string;
  mes?: string;
}

/** Pedido que a tela não sabe abrir (falta o grupo ou o mês que o indicador exige). A rota responde 400. */
export class PedidoInvalido extends Error {}

/** Um passo da conta mostrada no modal ("Headcount" = "ativos em 31/10/2026 = 51"). */
export interface PassoDaConta {
  rotulo: string;
  conta: string;
}

/** Como o modal formata o número recalculado. */
export type FormatoDoValor = "int" | "dec" | "anos" | "moeda" | "horas" | "pct" | "pct2" | "dias";

export interface OrigemDoIndicador<T> {
  /** Qual conjunto de colunas o modal usa (cada tela tem os seus). */
  tipoLinha: string;
  formato: FormatoDoValor;
  titulo: string;
  subtitulo: string;
  /** O número da tela, recalculado a partir das mesmas linhas. */
  valor: number | null;
  conta: PassoDaConta[];
  nota: string;
  linhas: T[];
}

/** "2026-10-31" -> "31/10/2026", para a conta. */
export function dataBr(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
}

const fmtNum = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
/** Número da conta no formato brasileiro (2 casas no máximo). */
export const numBr = (v: number | null | undefined) => (v == null ? "—" : fmtNum.format(v));

/** Linhas sem nome, matrícula e valor individual: contagem (e somas) por `campo`, com os grupos pequenos suprimidos. */
export function agruparSemNomes<T extends object>(linhas: T[], campo: keyof T & string, somas: (keyof T & string)[] = []): Grupo[] {
  const mapa = new Map<string, Grupo>();
  for (const linha of linhas) {
    const l = linha as Record<string, unknown>;
    const rotulo = l[campo] == null || l[campo] === "" ? "Não informado" : String(l[campo]);
    const g = mapa.get(rotulo) ?? { rotulo, qtd: 0, ...Object.fromEntries(somas.map((s) => [s, 0])) };
    g.qtd += 1;
    for (const s of somas) g[s] = Math.round((num(g[s]) + num(l[s])) * 100) / 100;
    mapa.set(rotulo, g);
  }
  const ordenados = [...mapa.values()].sort((a, b) => b.qtd - a.qtd || a.rotulo.localeCompare(b.rotulo));
  return suprimir(ordenados, false, somas);
}

/** A resposta do detalhe: com o individual, as linhas; sem ele, só o agrupado por `agruparPor`. */
export function respostaDeOrigem<T extends object>(o: OrigemDoIndicador<T>, individual: boolean, agruparPor: keyof T & string, somas: (keyof T & string)[] = []) {
  if (individual) return { ...o, agrupado: null };
  return { ...o, linhas: null, agrupado: agruparSemNomes(o.linhas, agruparPor, somas) };
}

// ---------------------------------------------------------------------------------------------
// Apoio aos detalhes de origem.
// ---------------------------------------------------------------------------------------------

export function exigirGrupo(p: PedidoDeDetalhe): string {
  if (!p.grupo) throw new PedidoInvalido("Informe o grupo");
  return p.grupo;
}

export function exigirMes(p: PedidoDeDetalhe): string {
  if (!p.mes) throw new PedidoInvalido("Informe um mês do período (AAAA-MM)");
  return p.mes;
}

export const periodoBr = (f: { de: string; ate: string }) => `${dataBr(f.de)} a ${dataBr(f.ate)}`;

export const somaDe = <T>(linhas: T[], valor: (l: T) => number) => linhas.reduce((s, l) => s + valor(l), 0);

/** Arredonda como o Postgres arredonda um float convertido para numeric (15 dígitos significativos): 4,105 vira 4,11. */
export function arred(v: number, casas = 2): number {
  const f = 10 ** casas;
  return (Math.sign(v) * Math.round(Number((Math.abs(v) * f).toPrecision(15)))) / f;
}

/** A mediana do `percentile_cont(0.5)` do Postgres, em 2 casas; sem valores, null. */
export function mediana(valores: number[]): number | null {
  if (!valores.length) return null;
  const v = [...valores].sort((a, b) => a - b);
  const meio = (v.length - 1) / 2;
  return arred((v[Math.floor(meio)] + v[Math.ceil(meio)]) / 2);
}

export const media = (valores: number[]): number | null => (valores.length ? arred(somaDe(valores, (v) => v) / valores.length) : null);

/** Quantas pessoas diferentes há nas linhas. */
export const pessoasEm = (linhas: { numemp: number; tipcol: number; numcad: number }[]) => new Set(linhas.map((l) => `${l.numemp}|${l.tipcol}|${l.numcad}`)).size;

/** Nome do centro de custo pelo código, como as telas de Jornada e Férias mostram (o cadastro de centros é lido uma vez). */
export async function rotuladorDeCentro(): Promise<(codccu: string | null) => string> {
  const nomes = new Map(
    (await consulta<{ codccu: string; nomccu: string }>(Prisma.sql`SELECT codccu, btrim(nomccu) AS nomccu FROM hcm_centros_custo`)).map((c) => [c.codccu, c.nomccu])
  );
  return (codccu) => (codccu && nomes.get(codccu)) || codccu?.trim() || "Sem centro de custo";
}

export const ultimoDiaDoMes = (mes: string) => new Date(Date.parse(`${somarMeses(`${mes}-01`, 1)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** O mesmo filtro, com o período cortado no mês `mes` (o primeiro e o último mês podem estar incompletos). */
export function noMes(f: FiltroRh, mes: string): FiltroRh {
  const primeiro = `${mes}-01`;
  const ultimo = ultimoDiaDoMes(mes);
  return { ...f, de: primeiro > f.de ? primeiro : f.de, ate: ultimo < f.ate ? ultimo : f.ate };
}
