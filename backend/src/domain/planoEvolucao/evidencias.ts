// Plano de Evolução Profissional e Eficiência — evidências da apuração (itens 3.2, 6.1, 6.3 e 11.2). Funções PURAS.
// "Requisito sem evidência é requisito não cumprido" (11.2): Certificações só vale "Cumprido" com o certificado anexado; Case, com o documento do case E a
// aprovação do gestor; a nota de Competências, com o documento da avaliação. Certificado e case são evidências do CONSULTOR e têm prazo: o corte de
// evidências (D+150, prorrogado quando há interrupção formal acima de 30 dias). Depois dele não se envia nem se exclui. A aprovação do case e a
// avaliação de competências são do gestor e seguem possíveis na janela de apuração.

export const CATEGORIAS_ANEXO = ["certificado", "case", "aprovacao_case", "competencias"] as const;
export type CategoriaAnexo = (typeof CATEGORIAS_ANEXO)[number];

export const ROTULO_CATEGORIA: Record<CategoriaAnexo, string> = {
  certificado: "Certificado Senior",
  case: "Case Técnico (documento e apresentação)",
  aprovacao_case: "Aprovação do case pelo gestor",
  competencias: "Avaliação de Competências",
};

/** O que o próprio consultor pode anexar pelo Meu plano. A aprovação do case e a avaliação de competências são do gestor. */
export const CATEGORIAS_DO_CONSULTOR: readonly CategoriaAnexo[] = ["certificado", "case"];
/** Trancadas pelo corte de evidências (D+150): as evidências que o consultor entrega. */
export const CATEGORIAS_COM_PRAZO: readonly CategoriaAnexo[] = ["certificado", "case"];

export const MAX_ANEXOS_POR_CATEGORIA = 10;
export const TAMANHO_MAX_ANEXO_MB = 20;

export const categoriaValida = (v: unknown): v is CategoriaAnexo => typeof v === "string" && (CATEGORIAS_ANEXO as readonly string[]).includes(v);

export type ContagemAnexos = Record<CategoriaAnexo, number>;
export const contagemVazia = (): ContagemAnexos => ({ certificado: 0, case: 0, aprovacao_case: 0, competencias: 0 });
export function contarPorCategoria(anexos: { categoria: string }[]): ContagemAnexos {
  const c = contagemVazia();
  for (const a of anexos) if (categoriaValida(a.categoria)) c[a.categoria]++;
  return c;
}

/** O que falta anexar para os lançamentos feitos valerem. Lista vazia = tudo com evidência. */
export function evidenciasFaltantes(l: { certificacoesCumpriu: boolean | null; caseCumpriu: boolean | null; competenciasPct: number | null }, contagem: ContagemAnexos): string[] {
  const falta: string[] = [];
  if (l.certificacoesCumpriu === true && contagem.certificado === 0) falta.push("Certificações Técnicas: anexe o certificado oficial Senior antes de marcar como cumprido (sem evidência, o requisito não é cumprido).");
  if (l.caseCumpriu === true && (contagem.case === 0 || contagem.aprovacao_case === 0)) {
    const que = contagem.case === 0 && contagem.aprovacao_case === 0 ? "o documento do case e o registro de aprovação do gestor" : contagem.case === 0 ? "o documento do case" : "o registro de aprovação do gestor";
    falta.push(`Case Técnico: anexe ${que} antes de marcar como cumprido.`);
  }
  if (l.competenciasPct != null && contagem.competencias === 0) falta.push("Avaliação de Competências: anexe o documento da avaliação antes de lançar a nota.");
  return falta;
}

export interface PedidoDeAnexo {
  categoria: CategoriaAnexo;
  quem: "gestor" | "consultor";
  /** Status do ciclo (rascunho = ainda não publicado). */
  statusCiclo: string;
  /** Status da apuração do participante; null = ainda não iniciada. */
  statusApuracao: string | null;
  hoje: string;
  /** Corte de evidências deste consultor (já prorrogado, se for o caso). */
  corteEfetivo: string;
}

const dataBr = (iso: string) => iso.split("-").reverse().join("/");

/** Mensagem de recusa para enviar OU excluir um anexo agora; null = pode. A mesma regra vale para as duas ações. */
export function recusaDeAnexo(p: PedidoDeAnexo): string | null {
  if (p.statusCiclo === "rascunho") return "O ciclo ainda não foi publicado.";
  if (p.statusApuracao != null && p.statusApuracao !== "rascunho") return "A apuração já foi fechada: os anexos estão travados. Se a contestação for procedente, ela é reaberta.";
  if (p.quem === "consultor" && !CATEGORIAS_DO_CONSULTOR.includes(p.categoria)) return "Você anexa o certificado e o case. A aprovação do case e a Avaliação de Competências são do gestor.";
  if (CATEGORIAS_COM_PRAZO.includes(p.categoria) && p.hoje > p.corteEfetivo) {
    return `O prazo de evidências terminou em ${dataBr(p.corteEfetivo)} (D+150): depois dele não se enviam nem se excluem certificados e cases.`;
  }
  return null;
}
