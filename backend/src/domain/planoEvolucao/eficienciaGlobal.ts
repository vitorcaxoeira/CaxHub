// Plano de Evolução Profissional e Eficiência — Índice de Eficiência Global (item 6.5) e Cumprimento de cronogramas (item 6.4).
// Funções PURAS, sem banco. Horas em MINUTOS.
//
// Índice de Eficiência Global = ( Σ Horas Orçadas ÷ Σ Horas Executadas ) × 100, sobre as tarefas ENCERRADAS no ciclo pela área de Consultoria.
// SEM teto de 100%: quem executa menos que o orçado passa de 100 (o regulamento não tem teto). A "tarefa" é o ITEM da proposta e ele
// está encerrado quando todas as alocações dele estão na coluna final do quadro (ver domain/encerramentoItem.ts).
// Item encerrado SEM hora executada fica de fora da conta (decisão do Vitor, 07/12/2026): cartão movido sem apontar não pode inflar o índice.

export interface ItemEncerrado {
  codemp: number;
  codpro: number;
  seqite: number;
  /** Horas vendidas do item (propostas_itens.qtdhor), em minutos. */
  orcadoMin: number;
  /** Tudo o que foi apontado no item (RAT válido) até o fim do ciclo, em minutos. */
  executadoMin: number;
  /** Dia em que o item ficou encerrado ("AAAA-MM-DD"). */
  encerradoEm: string;
  /** Data prevista de fim do item (PropostaItemPlanejamento), se houver. */
  dataPrevistaFim: string | null;
  /** Consultores com alocação ativa no item. */
  codfors: number[];
}

export interface IndiceGlobalCalculado {
  orcadoMin: number;
  executadoMin: number;
  /** Itens que entraram na conta (encerrados e com hora executada). */
  itens: number;
  /** Itens encerrados no ciclo mas sem nenhuma hora executada: ficam fora e são listados na memória. */
  itensSemHora: number;
  /** Σ orçado ÷ Σ executado × 100, ou null sem horas. */
  indice: number | null;
}

export function calcularIndiceGlobal(itens: ItemEncerrado[]): IndiceGlobalCalculado {
  let orcado = 0;
  let executado = 0;
  let contados = 0;
  let semHora = 0;
  for (const i of itens) {
    if (i.executadoMin <= 0) {
      semHora++;
      continue;
    }
    orcado += Math.max(0, i.orcadoMin);
    executado += i.executadoMin;
    contados++;
  }
  return { orcadoMin: orcado, executadoMin: executado, itens: contados, itensSemHora: semHora, indice: executado > 0 ? (orcado / executado) * 100 : null };
}

export interface VereditoGlobal {
  indice: number | null;
  atingiu: boolean | null;
  semBase: boolean;
}

/**
 * Compara com a meta publicada. `amostraMinimaMin` é a amostra OPCIONAL do ciclo (0 = desligada): abaixo dela, ou sem nenhuma hora, o
 * resultado é "sem base". Meta nula (ciclo ainda sem meta) devolve atingiu = null.
 */
export function avaliarGlobal(g: IndiceGlobalCalculado, meta: number | null, amostraMinimaMin: number): VereditoGlobal {
  if (g.indice == null || g.executadoMin <= 0 || g.executadoMin < amostraMinimaMin) return { indice: g.indice, atingiu: null, semBase: true };
  if (meta == null) return { indice: g.indice, atingiu: null, semBase: false };
  return { indice: g.indice, atingiu: g.indice + 1e-9 >= meta, semBase: false };
}

// ---------------------------------------------------------------- cumprimento de cronogramas (6.4)

export interface CronogramaDoConsultor {
  /** Itens da área encerrados no ciclo em que o consultor tem alocação. */
  itens: number;
  /** Desses, quantos têm data prevista de fim (só eles entram na conta). */
  comData: number;
  /** Encerrados até a data prevista de fim. */
  noPrazo: number;
  /** % no prazo, ou null sem nenhum item com data. */
  indice: number | null;
}

/** Entregas dentro do prazo: item encerrado até (inclusive) a data prevista de fim. Item sem data prevista não entra na conta. */
export function cronogramaDoConsultor(itensDoConsultor: Pick<ItemEncerrado, "encerradoEm" | "dataPrevistaFim">[]): CronogramaDoConsultor {
  const comData = itensDoConsultor.filter((i) => i.dataPrevistaFim != null);
  const noPrazo = comData.filter((i) => i.encerradoEm <= i.dataPrevistaFim!).length;
  return { itens: itensDoConsultor.length, comData: comData.length, noPrazo, indice: comData.length > 0 ? (noPrazo / comData.length) * 100 : null };
}

export interface VereditoCronograma {
  indice: number | null;
  atingiu: boolean | null;
  semBase: boolean;
}

export function avaliarCronograma(c: CronogramaDoConsultor, meta: number | null): VereditoCronograma {
  if (c.indice == null) return { indice: null, atingiu: null, semBase: true };
  if (meta == null) return { indice: c.indice, atingiu: null, semBase: false };
  return { indice: c.indice, atingiu: c.indice + 1e-9 >= meta, semBase: false };
}
