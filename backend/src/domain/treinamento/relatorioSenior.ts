import crypto from "crypto";
import { normalizarNome } from "../vinculoConsultor";

// Relatório "Certificações na Trilha por Aluno" da Universidade Corporativa Senior (xlsx exportado pelo DHO). Funções PURAS, com teste.
//
// O arquivo não é uma tabela: é um relatório impresso em planilha, com 15 colunas e blocos por aluno:
//   "Certificações na Trilha por Aluno"                     (título, repetido em todas as células mescladas)
//   "Unidade:" | <unidade>
//   "Aluno:"   | <nome completo>
//   "Trilha" | "Validade da Trilha" | "Certificado na Trilha" | ... | "Validade da Tentativa"   (cabeçalho, repetido por aluno)
//   <trilha> | ... | <recurso> | ... | <tentativa 1> ...     (linha de trilha: abre trilha, recurso e tentativa)
//            |     |           |     | <tentativa 2> ...     (continuação: colunas da esquerda vazias)
//            |     | <recurso 2> ... | <tentativa 1> ...     (outro recurso da mesma trilha)
// Por isso a leitura carrega o contexto (aluno → trilha → recurso) linha a linha. Visto no arquivo de 04/12/2026: 33 alunos, 364 trilhas.

export type Celula = string | number | boolean | Date | null | undefined;

export interface Tentativa {
  numero: number | null;
  nota: number | null;
  situacao: string | null;
  realizadaEm: string | null; // AAAA-MM-DD
  validade: string | null;
}

export interface Recurso {
  nome: string;
  tipo: string | null;
  nota: number | null;
  situacao: string | null;
  validade: string | null;
  tentativas: Tentativa[];
}

export interface TrilhaDoAluno {
  trilha: string;
  validadeTrilha: string | null;
  certificado: boolean;
  aproveitamento: number | null;
  forma: string | null;
  recursos: Recurso[];
}

export interface AlunoDoRelatorio {
  nome: string;
  trilhas: TrilhaDoAluno[];
}

export interface RelatorioSenior {
  unidade: string | null;
  alunos: AlunoDoRelatorio[];
  avisos: string[];
}

export class RelatorioInvalido extends Error {}

export const TITULO_RELATORIO = "Certificações na Trilha por Aluno";
export const SITUACAO_APROVADO = "Aprovado";
export const SITUACAO_EQUIVALENCIA = "Liberado por equivalência";
const TENTATIVA_REPROVADA = /^reprovad/i;

/** Texto da célula sem espaços nas pontas; vazio vira null. Datas viram AAAA-MM-DD (o ExcelJS entrega meia-noite UTC). */
export function texto(c: Celula): string | null {
  if (c == null) return null;
  if (c instanceof Date) return c.toISOString().slice(0, 10);
  const s = String(c).trim();
  return s === "" ? null : s;
}

export function numero(c: Celula): number | null {
  if (c == null || c === "") return null;
  if (typeof c === "number") return Number.isFinite(c) ? c : null;
  const s = String(c).trim().replace(/\./g, "").replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Data da célula em AAAA-MM-DD: Date do Excel, ISO ou DD/MM/AAAA. Outra coisa vira null. */
export function data(c: Celula): string | null {
  if (c == null || c === "") return null;
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? null : c.toISOString().slice(0, 10);
  const s = String(c).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return null;
}

const ehTitulo = (r: Celula[]) => texto(r[0]) === TITULO_RELATORIO;
const ehCabecalho = (r: Celula[]) => texto(r[0]) === "Trilha" && texto(r[1]) === "Validade da Trilha";

/**
 * Lê as linhas (cada uma com as 15 colunas na ordem do relatório) e monta alunos → trilhas → recursos → tentativas.
 * Recusa o arquivo que não tem o título nem nenhum "Aluno:" (não é este relatório).
 */
export function lerRelatorioSenior(linhas: Celula[][]): RelatorioSenior {
  const avisos: string[] = [];
  let unidade: string | null = null;
  let viuTitulo = false;
  const alunos: AlunoDoRelatorio[] = [];
  let aluno: AlunoDoRelatorio | null = null;
  let trilha: TrilhaDoAluno | null = null;
  let recurso: Recurso | null = null;

  linhas.forEach((r, i) => {
    const a = texto(r[0]);
    if (ehTitulo(r)) {
      viuTitulo = true;
      return;
    }
    if (a === "Unidade:") {
      unidade = texto(r[1]);
      return;
    }
    if (a === "Aluno:") {
      const nome = texto(r[1]);
      if (!nome) {
        avisos.push(`Linha ${i + 1}: "Aluno:" sem nome, bloco ignorado.`);
        aluno = null;
      } else {
        aluno = { nome, trilhas: [] };
        alunos.push(aluno);
      }
      trilha = null;
      recurso = null;
      return;
    }
    if (ehCabecalho(r)) return;
    if (r.every((c) => texto(c) === null)) return;
    if (!aluno) return; // antes do primeiro aluno: título e unidade já tratados

    if (a) {
      trilha = {
        trilha: a,
        validadeTrilha: data(r[1]),
        certificado: texto(r[2])?.toLowerCase() === "sim",
        aproveitamento: numero(r[3]),
        forma: texto(r[4]),
        recursos: [],
      };
      aluno.trilhas.push(trilha);
      recurso = null;
    }
    if (!trilha) {
      avisos.push(`Linha ${i + 1}: dado de prova sem trilha antes, ignorado.`);
      return;
    }
    const nomeRecurso = texto(r[5]);
    if (nomeRecurso) {
      recurso = { nome: nomeRecurso, tipo: texto(r[6]), nota: numero(r[7]), situacao: texto(r[8]), validade: data(r[9]), tentativas: [] };
      trilha.recursos.push(recurso);
    }
    const temTentativa = [10, 11, 12, 13, 14].some((k) => texto(r[k]) !== null);
    if (temTentativa) {
      if (!recurso) {
        avisos.push(`Linha ${i + 1}: tentativa sem prova antes, ignorada.`);
        return;
      }
      recurso.tentativas.push({ numero: numero(r[10]), nota: numero(r[11]), situacao: texto(r[12]), realizadaEm: data(r[13]), validade: data(r[14]) });
    }
  });

  if (!viuTitulo && alunos.length === 0) {
    throw new RelatorioInvalido(`O arquivo não parece o relatório "${TITULO_RELATORIO}" da Universidade Corporativa Senior.`);
  }
  if (alunos.length === 0) throw new RelatorioInvalido("O relatório não tem nenhum aluno.");

  const repetidos = contarRepetidos(alunos.map((x) => normalizarNome(x.nome)));
  if (repetidos.length) avisos.push(`Aluno repetido no relatório (blocos juntados): ${repetidos.join(", ")}.`);
  return { unidade, alunos: juntarRepetidos(alunos), avisos };
}

function contarRepetidos(chaves: string[]): string[] {
  const vistos = new Set<string>();
  const rep = new Set<string>();
  for (const c of chaves) (vistos.has(c) ? rep : vistos).add(c);
  return [...rep];
}

/** O mesmo aluno em dois blocos (relatório com quebra de página) vira um só, na ordem em que apareceu. */
function juntarRepetidos(alunos: AlunoDoRelatorio[]): AlunoDoRelatorio[] {
  const porChave = new Map<string, AlunoDoRelatorio>();
  for (const a of alunos) {
    const k = normalizarNome(a.nome);
    const ja = porChave.get(k);
    if (ja) ja.trilhas.push(...a.trilhas);
    else porChave.set(k, { nome: a.nome, trilhas: [...a.trilhas] });
  }
  return [...porChave.values()];
}

/** Maior validade entre as tentativas aprovadas e a validade do próprio recurso (quando a Senior preenche). */
export function validadeDaTrilha(t: TrilhaDoAluno): string | null {
  const datas: string[] = [];
  for (const r of t.recursos) {
    if (r.validade) datas.push(r.validade);
    for (const x of r.tentativas) if (x.situacao === SITUACAO_APROVADO && x.validade) datas.push(x.validade);
  }
  if (t.validadeTrilha) datas.push(t.validadeTrilha);
  return datas.length ? datas.sort()[datas.length - 1] : null;
}

export const porEquivalencia = (t: TrilhaDoAluno) => t.recursos.some((r) => r.situacao === SITUACAO_EQUIVALENCIA);

export function ultimaTentativa(t: TrilhaDoAluno): string | null {
  const datas = t.recursos.flatMap((r) => r.tentativas.map((x) => x.realizadaEm).filter((d): d is string => !!d));
  return datas.length ? datas.sort()[datas.length - 1] : null;
}

/** Assinatura do conteúdo da trilha do aluno: igual = nada mudou desde a última importação. */
export function assinaturaDaTrilha(t: TrilhaDoAluno): string {
  return crypto.createHash("sha256").update(JSON.stringify(t)).digest("hex");
}

// ─── Situação da certificação (para tela, painel e alerta) ─────────────────────────────────────────────────────────────────────

export type SituacaoCertificacao = "vigente" | "vencendo" | "vencida" | "equivalencia" | "reprovada" | "nao_concluida";

export const SITUACAO_CERTIFICACAO_ROTULO: Record<SituacaoCertificacao, string> = {
  vigente: "Vigente",
  vencendo: "Vence em breve",
  vencida: "Vencida",
  equivalencia: "Por equivalência",
  reprovada: "Reprovada",
  nao_concluida: "Não concluída",
};

/** Dias de antecedência para "vence em breve" (e o primeiro aviso no sino). */
export const DIAS_VENCE_EM_BREVE = 60;

export function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86400000);
}

/**
 * Situação de uma trilha do aluno em `hoje` (AAAA-MM-DD):
 * - certificada: por equivalência (sem validade) / vencida / vence em até 60 dias / vigente; certificada sem validade = vigente;
 * - não certificada: vencida se já teve aprovação com validade passada (a Senior tira o "Sim" quando vence), reprovada se a última
 *   tentativa foi reprovação, senão não concluída (nunca tentou, não iniciou, pendente).
 */
export function situacaoDaCertificacao(
  c: { certificado: boolean; equivalencia: boolean; validade: string | null; ultimaSituacao: string | null },
  hoje: string
): SituacaoCertificacao {
  if (c.certificado) {
    if (c.equivalencia && !c.validade) return "equivalencia";
    if (!c.validade) return "vigente";
    if (c.validade < hoje) return "vencida";
    return diasEntre(hoje, c.validade) <= DIAS_VENCE_EM_BREVE ? "vencendo" : "vigente";
  }
  if (c.validade && c.validade < hoje) return "vencida";
  if (c.ultimaSituacao && TENTATIVA_REPROVADA.test(c.ultimaSituacao)) return "reprovada";
  return "nao_concluida";
}

/** Situação da tentativa mais recente da trilha (pela data; empate fica com a que vem por último no relatório). */
export function ultimaSituacao(t: TrilhaDoAluno): string | null {
  let melhor: { em: string; sit: string | null } | null = null;
  for (const r of t.recursos)
    for (const x of r.tentativas) {
      const em = x.realizadaEm ?? "";
      if (!melhor || em >= melhor.em) melhor = { em, sit: x.situacao };
    }
  return melhor?.sit ?? null;
}

/** Emissão do relatório pelo nome que a Senior dá ao arquivo: relatorio_..._detalhado-04122026105248.xlsx → 2026-12-04T10:52:48 (Brasília). */
export function emissaoPeloNome(arquivo: string): Date | null {
  const m = /-(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})\.xlsx$/i.exec(arquivo);
  if (!m) return null;
  const [, dd, mm, aaaa, hh, mi, ss] = m;
  const d = new Date(`${aaaa}-${mm}-${dd}T${hh}:${mi}:${ss}-03:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}
