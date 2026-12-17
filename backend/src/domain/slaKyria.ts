// SLA dos chamados do Kyria (16/12/2026): horas úteis do expediente da regra, descontando o tempo nos status que aguardam o cliente. A regra é a
// vigente na ABERTURA do chamado (config em Análises Kyria › Configuração de SLA). Sem banco: puro e testado (slaKyria.test.ts).
import type { Chamado, CategoriaStatus, Prioridade, ResumoHistorico } from "./chamadosKyria";
import { arred1, media, pct, quantil, MESES_CURTOS, PRIORIDADES, ROTULO_PRIORIDADE, passaDimensoes, mesesEfetivos, periodoDe, type FiltrosChamados } from "./chamadosKyria";

export interface BlocoExpediente {
  de: string;
  ate: string;
}

export interface RegraSla {
  vigenciaInicio: string;
  vigenciaFim: string | null;
  expediente: BlocoExpediente[];
  percentualRisco: number;
  prazos: Record<Prioridade, { solucao: number; inicio: number }>;
  /** Natureza (valor do campo) que mede o INÍCIO do atendimento; o resto mede solução. */
  naturezas: Record<string, "solucao" | "inicio">;
  statusPausa: Set<string>;
}

export interface EventoStatus {
  em: Date;
  /** Nome do status (o histórico do Kyria não manda a chave). */
  de: string | null;
  para: string;
}

export interface HistoricoChamado {
  /** Aberto direto no Kyria (tem o evento ticket_created). */
  nativo: boolean;
  status: EventoStatus[];
}

export interface StatusCatalogo {
  chave: string;
  categoria: CategoriaStatus;
}

export type CatalogoStatus = Map<string, StatusCatalogo>;

// Brasília sem horário de verão (desde 2019; os chamados nativos são de 2026): o relógio local é UTC-3.
const DESLOCAMENTO_MS = 3 * 3_600_000;

const minutosDe = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Horas úteis (seg–sex dentro do expediente, fora feriado) entre dois instantes. `feriados` em "AAAA-MM-DD". */
export function horasUteisEntre(de: Date, ate: Date, expediente: BlocoExpediente[], feriados: ReadonlySet<string>): number {
  if (ate <= de) return 0;
  const ini = de.getTime() - DESLOCAMENTO_MS;
  const fim = ate.getTime() - DESLOCAMENTO_MS;
  const blocos = expediente.map((b) => [minutosDe(b.de) * 60_000, minutosDe(b.ate) * 60_000] as const);
  let total = 0;
  for (let dia = Math.floor(ini / 86_400_000) * 86_400_000; dia <= fim; dia += 86_400_000) {
    const d = new Date(dia);
    const semana = d.getUTCDay();
    if (semana === 0 || semana === 6 || feriados.has(d.toISOString().slice(0, 10))) continue;
    for (const [a, b] of blocos) total += Math.max(0, Math.min(fim, dia + b) - Math.max(ini, dia + a));
  }
  return total / 3_600_000;
}

/** Status do chamado na abertura: o de onde saiu a 1ª mudança; sem mudança, o atual. */
function statusInicial(h: HistoricoChamado, atual: string): string {
  return h.status[0]?.de ?? atual;
}

/** Intervalos (até `fim`) em que o chamado esteve num status que pausa o relógio. */
export function intervalosPausados(abertoEm: Date, fim: Date, h: HistoricoChamado, atual: string, pausa: (nome: string) => boolean): [Date, Date][] {
  const saida: [Date, Date][] = [];
  let status = statusInicial(h, atual);
  let desde = abertoEm;
  const fechar = (ate: Date) => {
    const limite = ate > fim ? fim : ate;
    if (pausa(status) && limite > desde) saida.push([desde, limite]);
  };
  for (const e of h.status) {
    fechar(e.em);
    status = e.para;
    desde = e.em;
    if (desde >= fim) return saida;
  }
  fechar(fim);
  return saida;
}

const daCategoria = (catalogo: CatalogoStatus, nome: string | null) => (nome ? catalogo.get(nome)?.categoria : undefined);
const encerrado = (c: CategoriaStatus | undefined) => c === "done" || c === "cancelled";

/** 1ª passagem para um status de atendimento (categoria execution). */
export function primeiroAtendimento(h: HistoricoChamado, catalogo: CatalogoStatus): Date | null {
  return h.status.find((e) => daCategoria(catalogo, e.para) === "execution")?.em ?? null;
}

export function resumirHistorico(abertoEm: Date, h: HistoricoChamado, catalogo: CatalogoStatus): ResumoHistorico {
  const inicio = primeiroAtendimento(h, catalogo);
  return {
    horasAteAtendimento: inicio ? arred1((inicio.getTime() - abertoEm.getTime()) / 3_600_000) : null,
    reaberto: h.status.some((e) => encerrado(daCategoria(catalogo, e.de)) && !encerrado(daCategoria(catalogo, e.para))),
  };
}

export type StatusSla = "No prazo" | "Fora do prazo" | "Em aberto — no prazo" | "Em aberto — em risco" | "Em aberto — estourado" | "Cancelado";

export interface Sla {
  tipo: "Solução" | "Início do atendimento";
  prazoHoras: number;
  horasUteis: number;
  pausaHoras: number;
  status: StatusSla;
  concluido: boolean;
  /** Posicionamento: horas úteis até o 1º atendimento (ou o encerramento) e se coube no prazo de início; null enquanto não houve nenhum dos
   * dois, mesmo com o prazo vencido (mesma regra do painel do Suporte ERP). */
  posicionamentoNoPrazo: boolean | null;
}

export function regraVigente(regras: RegraSla[], dia: string): RegraSla | null {
  return (
    regras
      .filter((r) => r.vigenciaInicio <= dia && (!r.vigenciaFim || dia <= r.vigenciaFim))
      .sort((a, b) => b.vigenciaInicio.localeCompare(a.vigenciaInicio))[0] ?? null
  );
}

export function calcularSla(c: Chamado, h: HistoricoChamado, regra: RegraSla, catalogo: CatalogoStatus, feriados: ReadonlySet<string>, agora: Date): Sla {
  const pausa = (nome: string) => regra.statusPausa.has(catalogo.get(nome)?.chave ?? "");
  const uteisLiquidas = (fim: Date) => {
    const brutas = horasUteisEntre(c.abertoEm, fim, regra.expediente, feriados);
    const paradas = intervalosPausados(c.abertoEm, fim, h, c.situacao, pausa).reduce((s, [a, b]) => s + horasUteisEntre(a, b, regra.expediente, feriados), 0);
    return { liquidas: Math.max(0, brutas - paradas), paradas };
  };

  const prazos = regra.prazos[c.prioridade];
  const medeInicio = regra.naturezas[c.naturezaValor ?? ""] === "inicio";
  const inicio = primeiroAtendimento(h, catalogo);
  // Fim da medida: no tipo "início", o 1º atendimento (ou o encerramento, se fechou sem passar por ele); no tipo "solução", o encerramento.
  const fimMedida = medeInicio ? (inicio ?? c.fechadoEm) : c.fechadoEm;
  const concluido = fimMedida != null;
  const { liquidas, paradas } = uteisLiquidas(fimMedida ?? agora);
  const prazo = medeInicio ? prazos.inicio : prazos.solucao;
  const horas = arred1(liquidas);

  let status: StatusSla;
  if (c.cancelado) status = "Cancelado";
  else if (concluido) status = liquidas <= prazo ? "No prazo" : "Fora do prazo";
  else if (liquidas > prazo) status = "Em aberto — estourado";
  else if (liquidas >= (prazo * regra.percentualRisco) / 100) status = "Em aberto — em risco";
  else status = "Em aberto — no prazo";

  const ateAtendimento = inicio ?? c.fechadoEm;
  const posicionamentoNoPrazo = ateAtendimento ? uteisLiquidas(ateAtendimento).liquidas <= prazos.inicio : null;

  return {
    tipo: medeInicio ? "Início do atendimento" : "Solução",
    prazoHoras: prazo,
    horasUteis: horas,
    pausaHoras: arred1(paradas),
    status,
    concluido,
    posicionamentoNoPrazo,
  };
}

// ---------------------------------------------------------------------------------------------
// Indicadores da tela SLA
// ---------------------------------------------------------------------------------------------

export const DIMENSOES_SLA = ["modulo", "cliente", "time", "responsavel", "servico"] as const;
export type DimensaoSla = (typeof DIMENSOES_SLA)[number];

export interface ChamadoComSla {
  c: Chamado;
  sla: Sla;
}

export function indicadoresSla(itens: ChamadoComSla[], f: FiltrosChamados, hojeDia: string, dimensao: DimensaoSla, prazosVigentes: RegraSla | null) {
  const meses = mesesEfetivos(f, hojeDia);
  const set = new Set(meses);
  const filtrados = itens.filter((i) => passaDimensoes(i.c, f));
  const base = filtrados.filter((i) => periodoDe(i.c.abertoDia, f.ano, set) === "atual" && !i.c.cancelado);
  const concluidos = base.filter((i) => i.sla.concluido);
  const noPrazo = concluidos.filter((i) => i.sla.status === "No prazo").length;
  const estouro = (lista: ChamadoComSla[]) => media(lista.filter((i) => i.sla.status === "Fora do prazo").map((i) => i.sla.horasUteis - i.sla.prazoHoras));
  const comPosicionamento = base.filter((i) => i.sla.posicionamentoNoPrazo != null);
  // Em aberto é o de hoje: o período não se aplica.
  const abertos = filtrados.filter((i) => i.sla.status.startsWith("Em aberto"));

  const porDimensao = new Map<string, { rotulo: string; noPrazo: number; fora: number }>();
  for (const i of concluidos) {
    const rotulo = i.c[dimensao];
    const g = porDimensao.get(rotulo) ?? { rotulo, noPrazo: 0, fora: 0 };
    if (i.sla.status === "No prazo") g.noPrazo++;
    else g.fora++;
    porDimensao.set(rotulo, g);
  }

  return {
    meses,
    kpis: {
      concluidos: concluidos.length,
      noPrazo,
      noPrazoPct: pct(noPrazo, concluidos.length),
      posicionamentoPct: pct(comPosicionamento.filter((i) => i.sla.posicionamentoNoPrazo).length, comPosicionamento.length),
      estouroMedioHoras: estouro(concluidos),
      abertosEstourados: abertos.filter((i) => i.sla.status === "Em aberto — estourado").length,
      emRisco: abertos.filter((i) => i.sla.status === "Em aberto — em risco").length,
    },
    porMes: meses.map((m) => {
      const doMes = concluidos.filter((i) => Number(i.c.abertoDia.slice(5, 7)) === m);
      const ok = doMes.filter((i) => i.sla.status === "No prazo").length;
      return { mes: m, rotulo: MESES_CURTOS[m - 1], noPrazo: ok, fora: doMes.length - ok, noPrazoPct: pct(ok, doMes.length) };
    }),
    porPrioridade: PRIORIDADES.map((p) => {
      const lista = concluidos.filter((i) => i.c.prioridade === p);
      const ok = lista.filter((i) => i.sla.status === "No prazo").length;
      return {
        prioridade: ROTULO_PRIORIDADE[p],
        prazoSolucao: prazosVigentes?.prazos[p].solucao ?? null,
        prazoInicio: prazosVigentes?.prazos[p].inicio ?? null,
        concluidos: lista.length,
        noPrazoPct: pct(ok, lista.length),
        medianaHoras: quantil(lista.map((i) => i.sla.horasUteis), 0.5),
        estouroMedioHoras: estouro(lista),
      };
    }),
    porDimensao: [...porDimensao.values()]
      .map((g) => ({ ...g, noPrazoPct: pct(g.noPrazo, g.noPrazo + g.fora) ?? 0 }))
      .sort((a, b) => a.noPrazoPct - b.noPrazoPct || b.noPrazo + b.fora - (a.noPrazo + a.fora)),
  };
}

/** Os abertos estourados e em risco, do mais consumido do prazo para o menos (lista do kit "Estourados e em risco", 17/12/2026). */
export function alertaSla(itens: ChamadoComSla[], f: FiltrosChamados, limite = 40) {
  return itens
    .filter((i) => passaDimensoes(i.c, f) && (i.sla.status === "Em aberto — estourado" || i.sla.status === "Em aberto — em risco"))
    .sort((a, b) => b.sla.horasUteis / b.sla.prazoHoras - a.sla.horasUteis / a.sla.prazoHoras || a.c.id.localeCompare(b.c.id))
    .slice(0, limite)
    .map(({ c, sla }) => ({
      id: c.id,
      chamado: c.codigo ?? c.id,
      titulo: c.titulo,
      prioridade: ROTULO_PRIORIDADE[c.prioridade],
      mede: sla.tipo,
      modulo: c.modulo,
      cliente: c.cliente,
      responsavel: c.responsavel,
      horasUteis: sla.horasUteis,
      prazoHoras: sla.prazoHoras,
      situacao: sla.status,
    }));
}
