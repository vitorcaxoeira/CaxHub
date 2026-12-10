import { normalizarNome, Sugestao, sugerirColaboradorHcm } from "../vinculoConsultor";

// Aluno da Universidade Corporativa (nome completo, como vem no relatório) → colaborador do HCM. Função PURA, com teste.
// Primeiro a regra comum do CaxHub (sugerirColaboradorHcm: nome igual = alta; nome de 2+ palavras contido = média; ambíguo = nada).
// Desempate próprio do treinamento: a mesma pessoa costuma ter DUAS matrículas no HCM (a antiga, demitida, e a atual, como terceiro/PJ):
// em 10/12/2026 eram 6 dos 33 alunos (André Will, Graciele Rodrigues, Pedro Scheidt, Priscila Brehmer, Stefani Harbs, Vanessa Schutz).
// Se, entre os candidatos de mesmo nome (ou nome contido), só UM não está demitido, ele é a matrícula atual. Dois ativos = ambíguo.

export const SITAFA_DEMITIDO = 7;

export interface ColaboradorCandidato {
  numemp: number;
  tipcol: number;
  numcad: number;
  nomfun: string | null;
  sitafa: number | null;
}

function mesmoOuContido(nome: string, nomfun: string | null): boolean {
  const n = normalizarNome(nome);
  const f = normalizarNome(nomfun);
  if (!n || !f) return false;
  if (n === f) return true;
  const palavras = n.split(" ");
  const doFuncionario = new Set(f.split(" "));
  return palavras.length >= 2 && palavras.every((p) => doFuncionario.has(p));
}

export function sugerirColaboradorDoAluno<T extends ColaboradorCandidato>(nome: string, candidatos: T[]): Sugestao<T> | null {
  const comum = sugerirColaboradorHcm({ nomcom: nome }, candidatos);
  if (comum) return comum;
  const parecidos = candidatos.filter((c) => mesmoOuContido(nome, c.nomfun));
  if (parecidos.length < 2) return null;
  const ativos = parecidos.filter((c) => c.sitafa !== SITAFA_DEMITIDO);
  return ativos.length === 1 ? { item: ativos[0], confianca: "media", motivo: "mesmo nome, única matrícula não demitida" } : null;
}

/** "numemp:tipcol:numcad" ↔ partes. */
export const chaveColaborador = (c: { numemp: number; tipcol: number; numcad: number }) => `${c.numemp}:${c.tipcol}:${c.numcad}`;

export function lerChaveColaborador(v: unknown): { numemp: number; tipcol: number; numcad: number } | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{1,4}):(\d{1,2}):(\d{1,9})$/.exec(v.trim());
  return m ? { numemp: Number(m[1]), tipcol: Number(m[2]), numcad: Number(m[3]) } : null;
}
