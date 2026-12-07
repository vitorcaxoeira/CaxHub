// Plano de Evolução Profissional e Eficiência — prévia ao vivo do ciclo. Função PURA: recebe tudo já carregado (ver planoEvolucaoDados.ts).
//
// A prévia NÃO é a apuração. Mostra, em tempo real, os indicadores automáticos de cada participante, o índice global da área contra a meta
// e o valor hora PROJETADO. Os requisitos que dependem do gestor (certificações, avaliação de clientes, case, competências) ficam "pendentes"
// até a apuração (Fase 2), então a projeção assume que serão cumpridos e diz isso (`projetado`, `pendentes`).

import { ItemNoCiclo, avaliarMeta, indicesDoCiclo, acumuladoVazio } from "./eficienciaItens";
import { ItemEncerrado, IndiceGlobalCalculado, VereditoGlobal, avaliarCronograma, avaliarGlobal, calcularIndiceGlobal, cronogramaDoConsultor } from "./eficienciaGlobal";
import {
  HoraComOrigem,
  ResultadoIndicador,
  VereditoEficienciaIndividual,
  apontamentoOnline,
  avaliarOnline,
  cumpreEficienciaIndividual,
} from "./eficienciaIndividual";
import { EntradaApuracao, EstadoParticipante, ProjecaoDoCiclo, projetarCiclo } from "./regras";

export interface IndicadorConfig {
  chave: string;
  tipo: "automatico" | "manual";
  peso: number;
  /** Meta em % (automáticos). */
  meta: number | null;
  ativo: boolean;
}

export interface ParametrosDaPrevia {
  metaEficienciaGlobal: number | null;
  amostraMinimaHoras: number;
  notaMinimaEficienciaIndividual: number;
  indicadores: IndicadorConfig[];
}

export interface ParticipanteDaPrevia {
  id: number;
  codfor: number;
  nome: string;
  /** Valor Hora Base vigente no início do ciclo, em centavos. null = ainda sem base lançada. */
  baseCentavos: number | null;
  /** Ciclos consecutivos já cumpridos antes deste (histórico informado na adesão, até a Fase 2 gravar as apurações). */
  consecutivosAntes: number;
}

export interface PreviaIndicadorAutomatico {
  /** Horas executadas / online, em minutos, e o índice em %. */
  horasMin: number;
  indice: number | null;
  meta: number | null;
  atingiu: boolean | null;
  semBase: boolean;
}

export interface PreviaConsultor {
  id: number;
  codfor: number;
  nome: string;
  produtividade: PreviaIndicadorAutomatico & { dentroMin: number; acimaMin: number; itens: number };
  online: PreviaIndicadorAutomatico & { onlineMin: number };
  /** Itens da área encerrados no ciclo em que o consultor tem alocação: % entregues até a data prevista de fim. */
  cronograma: { itens: number; comData: number; noPrazo: number; indice: number | null; meta: number | null; atingiu: boolean | null; semBase: boolean };
  eficienciaIndividual: VereditoEficienciaIndividual;
  /** Requisitos que só o gestor lança (Fase 2): ficam null (pendentes) na prévia. */
  pendentes: string[];
  baseCentavos: number | null;
  /** null quando falta o Valor Hora Base. */
  projecao: ProjecaoDoCiclo | null;
}

/** Índice de Eficiência Global (6.5): Σ orçado ÷ Σ executado × 100 dos itens encerrados no ciclo, SEM teto de 100%. */
export interface PreviaGlobal {
  orcadoMin: number;
  executadoMin: number;
  /** Itens encerrados no ciclo que entraram na conta. */
  itens: number;
  /** Itens encerrados sem nenhuma hora executada: ficam fora da conta. */
  itensSemHora: number;
  indice: number | null;
  meta: number | null;
  atingiu: boolean | null;
  semBase: boolean;
}

export interface PreviaDoCiclo {
  global: PreviaGlobal;
  consultores: PreviaConsultor[];
}

const configDe = (params: ParametrosDaPrevia, chave: string) => params.indicadores.find((i) => i.chave === chave && i.ativo);

function previaGlobal(g: IndiceGlobalCalculado, v: VereditoGlobal, meta: number | null): PreviaGlobal {
  return { orcadoMin: g.orcadoMin, executadoMin: g.executadoMin, itens: g.itens, itensSemHora: g.itensSemHora, indice: v.indice, meta, atingiu: v.atingiu, semBase: v.semBase };
}

export function montarPrevia(
  params: ParametrosDaPrevia,
  participantes: ParticipanteDaPrevia[],
  itens: ItemNoCiclo[],
  horasPorConsultor: Map<number, HoraComOrigem[]>,
  encerrados: ItemEncerrado[] = []
): PreviaDoCiclo {
  const amostraMin = params.amostraMinimaHoras * 60;
  const indices = indicesDoCiclo(itens);
  // O global é o da ÁREA inteira: Σ orçado ÷ Σ executado dos itens encerrados no ciclo (item 6.5), não só dos participantes.
  const globalCalculado = calcularIndiceGlobal(encerrados);
  const veredGlobal = avaliarGlobal(globalCalculado, params.metaEficienciaGlobal, amostraMin);
  // Meta global não atingida não é descumprimento: só tira o 5º ponto (regulamento 6.5).
  const globalAtingido = veredGlobal.atingiu;

  const consultores: PreviaConsultor[] = participantes.map((p) => {
    const acum = indices.porConsultor.get(p.codfor) ?? acumuladoVazio();
    const cfgProd = configDe(params, "produtividade");
    const veredProd = avaliarMeta(acum, cfgProd?.meta ?? null, amostraMin);
    const on = apontamentoOnline(horasPorConsultor.get(p.codfor) ?? []);
    const cfgOn = configDe(params, "apontamento_online");
    const veredOn = avaliarOnline(on, cfgOn?.meta ?? null, amostraMin);
    const cfgCr = configDe(params, "cronograma");
    const cron = cronogramaDoConsultor(encerrados.filter((i) => i.codfors.includes(p.codfor)));
    const veredCr = avaliarCronograma(cron, cfgCr?.meta ?? null);

    // Resultado de cada indicador ATIVO para a nota do requisito 6.4. Automático sem meta publicada ou sem base = null (fora da conta).
    // Manual não lançado = null (a Fase 2 deixa o gestor completar antes de fechar).
    const resultados: ResultadoIndicador[] = params.indicadores
      .filter((i) => i.ativo)
      .map((i) => ({
        chave: i.chave,
        peso: i.peso,
        atingiu: i.chave === "produtividade" ? veredProd.atingiu : i.chave === "apontamento_online" ? veredOn.atingiu : i.chave === "cronograma" ? veredCr.atingiu : null,
      }));
    const individual = cumpreEficienciaIndividual(resultados, params.notaMinimaEficienciaIndividual);

    const pendentes = ["competencias", "certificacoes", "avaliacaoClientes", "caseTecnico"];
    const entrada: EntradaApuracao = {
      contratoAtivoNoCiclo: true,
      cicloCompleto: true,
      competenciasPct: null,
      certificacoes: null,
      avaliacaoClientes: null,
      caseTecnico: null,
      eficienciaIndividual: individual.cumpriu,
      global: globalAtingido,
    };
    if (individual.cumpriu == null) pendentes.push("eficienciaIndividual");

    let projecao: ProjecaoDoCiclo | null = null;
    if (p.baseCentavos != null) {
      const estado: EstadoParticipante = { baseCentavos: p.baseCentavos, consecutivos: p.consecutivosAntes };
      projecao = projetarCiclo(estado, entrada);
    }

    return {
      id: p.id,
      codfor: p.codfor,
      nome: p.nome,
      produtividade: {
        horasMin: acum.executado,
        dentroMin: acum.dentro,
        acimaMin: acum.acima,
        itens: acum.itens,
        indice: veredProd.indice,
        meta: cfgProd?.meta ?? null,
        atingiu: veredProd.atingiu,
        semBase: veredProd.semBase,
      },
      online: { horasMin: on.totalMin, onlineMin: on.onlineMin, indice: veredOn.pct, meta: cfgOn?.meta ?? null, atingiu: veredOn.atingiu, semBase: veredOn.semBase },
      cronograma: { itens: cron.itens, comData: cron.comData, noPrazo: cron.noPrazo, indice: veredCr.indice, meta: cfgCr?.meta ?? null, atingiu: veredCr.atingiu, semBase: veredCr.semBase },
      eficienciaIndividual: individual,
      pendentes,
      baseCentavos: p.baseCentavos,
      projecao,
    };
  });

  return { global: previaGlobal(globalCalculado, veredGlobal, params.metaEficienciaGlobal), consultores };
}

/** Indicadores que o ciclo nasce com (rascunho): o gestor ajusta pesos e metas antes de publicar. */
export const INDICADORES_PADRAO: { chave: string; tipo: "automatico" | "manual"; peso: number; ativo: boolean; ordem: number }[] = [
  { chave: "produtividade", tipo: "automatico", peso: 50, ativo: true, ordem: 1 },
  { chave: "apontamento_online", tipo: "automatico", peso: 30, ativo: true, ordem: 2 },
  { chave: "retrabalho", tipo: "manual", peso: 10, ativo: true, ordem: 3 },
  { chave: "qualidade_tecnica", tipo: "manual", peso: 5, ativo: true, ordem: 4 },
  { chave: "aderencia_processos", tipo: "manual", peso: 5, ativo: true, ordem: 5 },
  // Automático desde 07/12/2026 (a data prevista de fim do item passou a ser obrigatória). Nasce desligado: a gestão escolhe peso e meta.
  { chave: "cronograma", tipo: "automatico", peso: 0, ativo: false, ordem: 6 },
];
