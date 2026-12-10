import { diaBrasilComoData, doDiaBrasil } from "../fusoBrasil";

// Regras puras do Start/Stop do PDI (Treinamento › Meu PDI). A sessão de estudo é dado NOSSO (treinamento_pdi_sessoes) e:
//  - exige uma ação do PDI da Senior X, aberta (não iniciada ou em andamento) e do próprio colaborador — decisão do Vitor (10/12/2026);
//  - não convive com outra sessão de PDI aberta do mesmo usuário nem com uma sessão de atividade (Kanban) aberta do mesmo consultor: hora de
//    estudo não pode ser também hora de projeto;
//  - não vira RAT nem hora paga (regulamento 6.1.2) e não entra em horas realizadas, teto ou "online" do Plano;
//  - conta pelo dia de Brasília do início e nunca atravessa a meia-noite: a varredura fecha às 23:59:59 do dia em que começou;
//  - fechar a página pede a parada (pagehide); se o app não voltar em 90 s, a varredura fecha no instante do pedido (mesmo desenho das atividades).

export const SITUACOES_ACAO_ABERTA = ["NOT_STARTED", "IN_PROGRESS"] as const;
/** Sem sinal do app por este tempo depois do pagehide, a sessão fecha (o mesmo dos cards do Kanban: tolera F5, Voltar e outra aba). */
export const TOLERANCIA_FECHAMENTO_MS = 90_000;
/** Sessão de estudo mais longa que se aceita num ajuste do gestor. */
export const MAX_HORAS_SESSAO = 12;

export class SessaoPdiInvalida extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "SessaoPdiInvalida";
  }
}

export interface AcaoParaIniciar {
  situacao: string;
  removidoEmSenior: Date | null;
  objetivoRemovido: boolean;
  objetivoSituacao: string;
  /** A ação é de um objetivo do próprio colaborador (casado pela matrícula do HCM). */
  doColaborador: boolean;
}

/** Por que não dá para iniciar; null = pode. A ordem das checagens é a da mensagem mais útil primeiro. */
export function motivoParaNaoIniciar(p: {
  acao: AcaoParaIniciar | null;
  temSessaoPdiAberta: boolean;
  temAtividadeAberta: boolean;
}): { status: number; mensagem: string } | null {
  if (!p.acao) return { status: 404, mensagem: "Ação do PDI não encontrada." };
  if (!p.acao.doColaborador) return { status: 403, mensagem: "Essa ação não é do seu PDI." };
  if (p.acao.removidoEmSenior || p.acao.objetivoRemovido) return { status: 409, mensagem: "Essa ação saiu do PDI na Senior X." };
  if (!(SITUACOES_ACAO_ABERTA as readonly string[]).includes(p.acao.situacao) || p.acao.objetivoSituacao === "CANCELLED" || p.acao.objetivoSituacao === "DONE")
    return { status: 409, mensagem: "Essa ação já está concluída ou cancelada na Senior X." };
  if (p.temSessaoPdiAberta) return { status: 409, mensagem: "Você já tem um estudo do PDI em andamento. Pare antes de iniciar outro." };
  if (p.temAtividadeAberta) return { status: 409, mensagem: "Você tem uma atividade em andamento no Kanban. Pare a atividade antes de iniciar o estudo do PDI." };
  return null;
}

/** 23:59:59 (Brasília) do dia em que a sessão começou: limite de toda sessão aberta. */
export const fimDoDiaDaSessao = (inicio: Date): Date => new Date(doDiaBrasil(inicio, 24 * 60).getTime() - 1000);

/** Dia (Brasília) em que a sessão conta, no formato @db.Date (meia-noite UTC). */
export const diaDaSessao = (inicio: Date): Date => diaBrasilComoData(inicio);

export const horasEntre = (inicio: Date, fim: Date): number => Math.max(0, Math.round(((fim.getTime() - inicio.getTime()) / 3_600_000) * 10000) / 10000);

/**
 * Onde a varredura fecha uma sessão aberta, e por quê; null = segue aberta. Vale o primeiro limite atingido: o pedido de fechamento da página
 * (fecha no instante do pedido) ou o fim do dia de Brasília.
 */
export function paradaAutomatica(s: { inicio: Date; fechamentoSolicitadoEm: Date | null }, agora: Date): { fim: Date; motivo: "pagina_fechada" | "fim_do_dia" } | null {
  const fimDoDia = fimDoDiaDaSessao(s.inicio);
  if (s.fechamentoSolicitadoEm && agora.getTime() - s.fechamentoSolicitadoEm.getTime() >= TOLERANCIA_FECHAMENTO_MS) {
    const fim = s.fechamentoSolicitadoEm.getTime() < fimDoDia.getTime() ? s.fechamentoSolicitadoEm : fimDoDia;
    return { fim, motivo: fim === fimDoDia ? "fim_do_dia" : "pagina_fechada" };
  }
  if (agora.getTime() > fimDoDia.getTime()) return { fim: fimDoDia, motivo: "fim_do_dia" };
  return null;
}

const instante = (v: unknown, rotulo: string): Date => {
  const d = typeof v === "string" && v.trim() ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw new SessaoPdiInvalida(`${rotulo} inválido.`);
  return d;
};

/** Ajuste do gestor/DHO numa sessão encerrada: início e fim no mesmo dia de Brasília, fim depois do início, nada no futuro, até 12 h. */
export function lerAjusteDeSessao(b: Record<string, unknown> | null | undefined, agora: Date): { inicio: Date; fim: Date; observacao: string | null } {
  const inicio = instante(b?.inicio, "Início");
  const fim = instante(b?.fim, "Fim");
  if (fim.getTime() <= inicio.getTime()) throw new SessaoPdiInvalida("O fim precisa ser depois do início.");
  if (fim.getTime() > agora.getTime()) throw new SessaoPdiInvalida("O fim não pode estar no futuro.");
  if (diaDaSessao(inicio).getTime() !== diaDaSessao(fim).getTime()) throw new SessaoPdiInvalida("Início e fim precisam ser no mesmo dia.");
  if (horasEntre(inicio, fim) > MAX_HORAS_SESSAO) throw new SessaoPdiInvalida(`Sessão de estudo de no máximo ${MAX_HORAS_SESSAO} h.`);
  const obs = typeof b?.observacao === "string" ? b.observacao.trim().slice(0, 1000) : "";
  return { inicio, fim, observacao: obs || null };
}

/** Prazo da ação em relação a hoje (dia de Brasília): "atrasada" só para ação aberta com prazo vencido. */
export function situacaoDoPrazo(acao: { situacao: string; prazo: Date | null }, hoje: Date): "concluida" | "cancelada" | "atrasada" | "no_prazo" | "sem_prazo" {
  if (acao.situacao === "DONE") return "concluida";
  if (acao.situacao === "CANCELLED") return "cancelada";
  if (!acao.prazo) return "sem_prazo";
  return acao.prazo.getTime() < diaDaSessao(hoje).getTime() ? "atrasada" : "no_prazo";
}
