import type { ColunaLocal } from "../../colunas/aplicarLocal";
import type { DefColuna } from "../../colunas/useColunasConfiguraveis";
import { fmtData, fmtDec, fmtHoras, fmtInt, fmtMoedaCentavos, fmtPct } from "../formato";
import { tabelaDeOrigem } from "../ModalOrigemRh";

// Colunas dos detalhes de origem das telas de Pessoas: cada campo declara de uma vez como a coluna aparece (DefColuna) e como filtra e
// ordena (ColunaLocal). Os arquivos por tela só listam os campos do seu tipo de linha.

export interface Campo<T> {
  def: DefColuna<T>;
  coluna: ColunaLocal;
}

type Extra<T> = Partial<DefColuna<T>>;
type Nome<T> = keyof T & string;

const valor = <T>(l: T, nome: Nome<T>) => l[nome] as unknown;
const numero = <T>(l: T, nome: Nome<T>) => l[nome] as unknown as number | null;

export function texto<T>(nome: Nome<T>, titulo: string, largura = 180, extra: Extra<T> = {}): Campo<T> {
  return {
    def: { nome, titulo, largura, texto: (l) => valor(l, nome) as string | null, render: (l) => (valor(l, nome) as string | null) || "—", ...extra },
    coluna: { nome, tipo: "texto" },
  };
}

export function inteiro<T>(nome: Nome<T>, titulo: string, largura = 100, extra: Extra<T> = {}): Campo<T> {
  return {
    def: { nome, titulo, largura, direita: true, classe: "tabular-nums", formatarResumo: (v) => fmtInt(v), render: (l) => fmtInt(numero(l, nome)), ...extra },
    coluna: { nome, tipo: "inteiro" },
  };
}

function comFormato<T>(formatar: (v: number | null) => string, resumo: (v: number) => string) {
  return (nome: Nome<T>, titulo: string, largura = 120, extra: Extra<T> = {}): Campo<T> => ({
    def: { nome, titulo, largura, direita: true, classe: "tabular-nums", formatarResumo: resumo, render: (l) => formatar(numero(l, nome)), ...extra },
    coluna: { nome, tipo: "decimal" },
  });
}

export const moeda = <T>(nome: Nome<T>, titulo: string, largura = 130, extra: Extra<T> = {}) => comFormato<T>(fmtMoedaCentavos, fmtMoedaCentavos)(nome, titulo, largura, extra);
/** Horas em HH:MM; o funil da coluna também filtra em HH:MM (`horas: true` na coluna local). */
export function horas<T>(nome: Nome<T>, titulo: string, largura = 100, extra: Extra<T> = {}): Campo<T> {
  const campo = comFormato<T>(fmtHoras, fmtHoras)(nome, titulo, largura, extra);
  return { ...campo, coluna: { ...campo.coluna, horas: true } };
}
export const dias = <T>(nome: Nome<T>, titulo: string, largura = 110, extra: Extra<T> = {}) => comFormato<T>((v) => fmtDec(v), (v) => fmtDec(v))(nome, titulo, largura, extra);
export const percentual = <T>(nome: Nome<T>, titulo: string, largura = 110, extra: Extra<T> = {}) =>
  comFormato<T>((v) => fmtPct(v), (v) => fmtPct(v))(nome, titulo, largura, { resumos: ["media", "minimo", "maximo"], ...extra });

export function data<T>(nome: Nome<T>, titulo: string, largura = 110, extra: Extra<T> = {}): Campo<T> {
  return {
    def: { nome, titulo, largura, classe: "tabular-nums", render: (l) => fmtData(valor(l, nome) as string | null), ...extra },
    coluna: { nome, tipo: "data", utc: true },
  };
}

export function simNao<T>(nome: Nome<T>, titulo: string, largura = 100, extra: Extra<T> = {}): Campo<T> {
  return {
    def: { nome, titulo, largura, centro: true, render: (l) => (valor(l, nome) ? "Sim" : "—"), ...extra },
    coluna: { nome, tipo: "booleano" },
  };
}

type Pessoa = { numcad: number; nome: string | null };
type ComCentro = { centroCusto: string };
type ComCargo = { cargo: string };

/** Matrícula e nome, as duas primeiras colunas de toda lista nominal. */
export const pessoa = <T extends Pessoa>(): Campo<T>[] => [
  inteiro<T>("numcad" as Nome<T>, "Matrícula", 100, { resumos: ["contagem"], render: (l) => l.numcad }),
  texto<T>("nome" as Nome<T>, "Colaborador", 240, { fixa: true }),
];
export const centroCusto = <T extends ComCentro>() => texto<T>("centroCusto" as Nome<T>, "Centro de custo");
export const cargo = <T extends ComCargo>(extra: Extra<T> = {}) => texto<T>("cargo" as Nome<T>, "Cargo", 200, extra);

/** A tabela de um tipo de linha a partir dos campos. Os vetores são montados uma vez (constantes de módulo, como o kit de colunas pede). */
export function tabela<T>(chave: string, campos: Campo<T>[], paginar = false) {
  return tabelaDeOrigem<T>({ chave, defs: campos.map((c) => c.def), colunas: campos.map((c) => c.coluna), paginar });
}
