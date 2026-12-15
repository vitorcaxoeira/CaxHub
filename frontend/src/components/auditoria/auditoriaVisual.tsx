// Mapa único de configuração visual por evento_tipo — adicionar um evento novo no
// futuro (Fase 4+) é só acrescentar uma entrada aqui, sem mexer no resto da tela.
import { ReactNode } from "react";

export interface EventoAuditoria {
  id: string;
  ocorridoEm: string;
  usuarioId: number | null;
  usuarioNome: string | null;
  usuarioFotoUrl: string | null;
  origem: "tela" | "api" | "job" | "integracao_senior";
  codemp: number | null;
  codpro: number | null;
  entidadeTipo: string;
  entidadeId: string;
  entidadeRotulo: string | null;
  eventoTipo: string;
  alteracoes: Record<string, { de: unknown; para: unknown; rotulo: string }> | null;
  metadata: Record<string, unknown> | null;
  correlationId: string;
}

export interface GrupoAuditoria {
  correlationId: string;
  ocorridoEm: string;
  origem: string;
  eventos: EventoAuditoria[];
}

export type ToneAuditoria = "success" | "warning" | "destructive" | "neutral" | "primary";

export const toneBadgeAuditoria: Record<ToneAuditoria, string> = {
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  destructive: "bg-destructive/15 text-destructive",
  neutral: "bg-muted/15 text-muted",
  primary: "bg-primary/15 text-primary",
};

function IconeCriacao() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="8" x2="12" y2="16" />
      <line x1="8" y1="12" x2="16" y2="12" />
    </svg>
  );
}
function IconeEdicao() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}
function IconeRemocao() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="6" y1="6" x2="18" y2="18" />
      <line x1="6" y1="18" x2="18" y2="6" />
    </svg>
  );
}
function IconeStatus() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12a8 8 0 0 1 14.5-4.5" />
      <polyline points="19 3 19 8 14 8" />
      <path d="M20 12a8 8 0 0 1-14.5 4.5" />
      <polyline points="5 21 5 16 10 16" />
    </svg>
  );
}
function IconeKanban() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="9" y1="4" x2="9" y2="20" />
      <line x1="15" y1="4" x2="15" y2="20" />
    </svg>
  );
}
function IconeExecucao() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}
// Ícone só dela — cadeado — pra dar "destaque especial" (pedido do Vitor) a
// PROPOSTA_BLOQUEIO_EXCEDENTE_ALTERADO: é uma mudança de regra de negócio (quem pode
// estourar o saldo do item na estrutura inteira), não um campo qualquer de cadastro, e por
// isso ganha um ícone e um tone (warning) próprios em vez de reaproveitar IconeEdicao/neutral.
function IconeBloqueio() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}
function IconeSenior() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4Z" />
    </svg>
  );
}

interface ConfigEvento {
  tone: ToneAuditoria;
  rotuloGrupo: string;
  icone: () => ReactNode;
  resumo: (evento: EventoAuditoria) => string;
}

function rotuloEntidade(evento: EventoAuditoria): string {
  return evento.entidadeRotulo ?? `${evento.entidadeTipo} ${evento.entidadeId}`;
}

// O pedido "Outros" (material, equipamento) usa os mesmos eventos VIAGEM_*, mas o backend grava o rótulo da
// entidade como "Pedido #N" (routes/solicitacoesViagem.ts, auditar). É por ele que o texto troca "a viagem" por
// "o pedido" — vale também pros eventos já gravados, sem migrar nada.
export function ehPedido(evento: EventoAuditoria): boolean {
  return evento.entidadeRotulo?.startsWith("Pedido ") ?? false;
}

// Selo com o código do evento. No pedido "Outros" o código da viagem (VIAGEM_*) não faz sentido, então o selo
// mostra o equivalente do pedido; o código gravado no banco continua o mesmo.
const TAG_PEDIDO: Record<string, string> = {
  VIAGEM_SOLICITADA: "PEDIDO_ABERTO",
  VIAGEM_ALTERADA: "PEDIDO_ALTERADO",
  VIAGEM_ASSUMIDA: "PEDIDO_ASSUMIDO",
  VIAGEM_FINALIZADA: "PEDIDO_CONCLUIDO",
  VIAGEM_CANCELADA: "PEDIDO_CANCELADO",
};

export function tagEvento(evento: EventoAuditoria): string {
  if (!ehPedido(evento) || !evento.eventoTipo.startsWith("VIAGEM_")) return evento.eventoTipo;
  return TAG_PEDIDO[evento.eventoTipo] ?? evento.eventoTipo.replace("VIAGEM_", "PEDIDO_");
}

function contarAlteracoes(evento: EventoAuditoria): number {
  return evento.alteracoes ? Object.keys(evento.alteracoes).length : 0;
}

// Domínio "USU_LSITRAT" do Senior — espelha backend/src/domain/ratDominio.ts (SITRAT_LABELS).
// Só pro resumo de RAT_SITUACAO_ALTERADA_SENIOR; `de`/`para` chegam como `unknown` (JSON de
// `alteracoes`), por isso `Number(valor)` antes de indexar o mapa.
const SITRAT_LABELS_CURTO: Record<number, string> = {
  9: "Digitado",
  8: "Impresso",
  6: "Aprovado",
  5: "Cancelado",
  4: "Faturado",
  2: "Faturado Parcial",
  1: "Fechado",
};
function sitratLabelCurto(valor: unknown): string {
  const n = Number(valor);
  if (valor == null || !Number.isFinite(n)) return "—";
  return SITRAT_LABELS_CURTO[n] ?? `Situação ${n}`;
}

export const CONFIG_EVENTO_AUDITORIA: Record<string, ConfigEvento> = {
  VIAGEM_SOLICITADA: {
    tone: "success",
    rotuloGrupo: "Viagem",
    icone: IconeCriacao,
    resumo: (e) => (ehPedido(e) ? `Abriu o ${rotuloEntidade(e)}` : `Solicitou a viagem — ${rotuloEntidade(e)}`),
  },
  VIAGEM_ALTERADA: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeEdicao,
    resumo: (e) => `Alterou ${ehPedido(e) ? "o" : "a"} ${rotuloEntidade(e)}`,
  },
  VIAGEM_ASSUMIDA: {
    tone: "primary",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => (ehPedido(e) ? `Assumiu o atendimento do ${rotuloEntidade(e)}` : `Assumiu a cotação da ${rotuloEntidade(e)}`),
  },
  VIAGEM_COTACAO_ADICIONADA: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeCriacao,
    resumo: (e) => `Adicionou cotação de ${e.metadata?.fornecedor ?? "—"} (R$ ${e.metadata?.valor ?? "—"})`,
  },
  VIAGEM_COTACAO_REMOVIDA: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeRemocao,
    resumo: (e) => `Removeu cotação de ${e.metadata?.fornecedor ?? "—"}`,
  },
  VIAGEM_COTACAO_SELECIONADA: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeEdicao,
    resumo: (e) => `${e.metadata?.selecionada === false ? "Desmarcou" : "Escolheu"} a cotação de ${e.metadata?.fornecedor ?? "—"}`,
  },
  VIAGEM_ENVIADA_APROVACAO: {
    tone: "warning",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Enviou a ${rotuloEntidade(e)} para aprovação (cotado: R$ ${e.metadata?.valorProposto ?? "—"})`,
  },
  VIAGEM_APROVADA: {
    tone: "success",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Aprovou a ${rotuloEntidade(e)} (R$ ${e.metadata?.valorAprovado ?? "—"})`,
  },
  VIAGEM_REPROVADA: {
    tone: "destructive",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Reprovou a ${rotuloEntidade(e)}: ${e.metadata?.observacao ?? "—"}`,
  },
  VIAGEM_ENVIADA_ACEITE: {
    tone: "warning",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Enviou a cotação da ${rotuloEntidade(e)} para o solicitante confirmar (R$ ${e.metadata?.valorProposto ?? "—"})`,
  },
  VIAGEM_ACEITA_SOLICITANTE: {
    tone: "success",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Aceitou a cotação da ${rotuloEntidade(e)}${e.metadata?.observacao ? `: ${e.metadata.observacao}` : ""}`,
  },
  VIAGEM_RECUSADA_SOLICITANTE: {
    tone: "warning",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Recusou a cotação da ${rotuloEntidade(e)}: ${e.metadata?.observacao ?? "—"}`,
  },
  VIAGEM_DEVOLVIDA: {
    tone: "warning",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Devolveu a ${rotuloEntidade(e)} para nova cotação: ${e.metadata?.observacao ?? "—"}`,
  },
  VIAGEM_RESERVA_REGISTRADA: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeEdicao,
    resumo: (e) => `Registrou reserva (${e.metadata?.tipo ?? "item"}) — localizador ${e.metadata?.localizador ?? "—"}`,
  },
  VIAGEM_RESERVADA: {
    tone: "success",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Concluiu a reserva da ${rotuloEntidade(e)}`,
  },
  VIAGEM_REVALIDACAO_EXIGIDA: {
    tone: "warning",
    rotuloGrupo: "Viagem",
    icone: IconeBloqueio,
    resumo: (e) => `Valor reservado acima do aprovado — ${rotuloEntidade(e)} voltou para aprovação`,
  },
  VIAGEM_FINALIZADA: {
    tone: "success",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => (ehPedido(e) ? `Concluiu o ${rotuloEntidade(e)}` : `Finalizou a ${rotuloEntidade(e)}`),
  },
  VIAGEM_CANCELADA: {
    tone: "destructive",
    rotuloGrupo: "Viagem",
    icone: IconeStatus,
    resumo: (e) => `Cancelou ${ehPedido(e) ? "o" : "a"} ${rotuloEntidade(e)}: ${e.metadata?.motivo ?? "—"}`,
  },
  VIAGEM_ANEXO_ADICIONADO: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeCriacao,
    resumo: (e) => `Anexou ${e.metadata?.nomeArquivo ?? "arquivo"}`,
  },
  VIAGEM_ANEXO_REMOVIDO: {
    tone: "neutral",
    rotuloGrupo: "Viagem",
    icone: IconeRemocao,
    resumo: (e) => `Removeu o anexo ${e.metadata?.nomeArquivo ?? ""}`,
  },
  AVALIACAO_5S_CRIADA: {
    tone: "success",
    rotuloGrupo: "Gestão 5S",
    icone: IconeCriacao,
    resumo: (e) => `Iniciou a ${rotuloEntidade(e)}`,
  },
  AVALIACAO_5S_NOTA_ALTERADA: {
    tone: "neutral",
    rotuloGrupo: "Gestão 5S",
    icone: IconeEdicao,
    resumo: (e) => `Alterou a resposta "${e.metadata?.pergunta ?? "—"}" (${contarAlteracoes(e)} campo(s))`,
  },
  AVALIACAO_5S_FINALIZADA: {
    tone: "success",
    rotuloGrupo: "Gestão 5S",
    icone: IconeStatus,
    resumo: (e) => `Finalizou a ${rotuloEntidade(e)}`,
  },
  AVALIACAO_5S_REABERTA: {
    tone: "warning",
    rotuloGrupo: "Gestão 5S",
    icone: IconeStatus,
    resumo: (e) => `Reabriu a ${rotuloEntidade(e)} para edição`,
  },
  AVALIACAO_5S_EXCLUIDA: {
    tone: "destructive",
    rotuloGrupo: "Gestão 5S",
    icone: IconeRemocao,
    resumo: (e) => `Excluiu a ${rotuloEntidade(e)}`,
  },
  AVALIACAO_5S_IMAGEM_ADICIONADA: {
    tone: "neutral",
    rotuloGrupo: "Gestão 5S",
    icone: IconeCriacao,
    resumo: () => "Adicionou uma foto",
  },
  AVALIACAO_5S_IMAGEM_REMOVIDA: {
    tone: "neutral",
    rotuloGrupo: "Gestão 5S",
    icone: IconeRemocao,
    resumo: (e) => `Removeu a foto ${e.metadata?.nomeArquivo ?? ""}`,
  },
  PROPOSTA_CRIADA: {
    tone: "success",
    rotuloGrupo: "Proposta",
    icone: IconeCriacao,
    resumo: (e) => `Proposta criada — ${rotuloEntidade(e)}`,
  },
  PROPOSTA_ALTERADA: {
    tone: "neutral",
    rotuloGrupo: "Proposta",
    icone: IconeEdicao,
    resumo: (e) => `Alterou ${contarAlteracoes(e)} campo(s) da ${rotuloEntidade(e)}`,
  },
  PROPOSTA_STATUS_ALTERADO: {
    tone: "primary",
    rotuloGrupo: "Proposta",
    icone: IconeStatus,
    resumo: (e) =>
      `Mudou a situação da ${rotuloEntidade(e)} de "${e.metadata?.status_de ?? "—"}" para "${e.metadata?.status_para ?? "—"}"`,
  },
  PROPOSTA_SITUACAO_SOLICITADA: {
    tone: "warning",
    rotuloGrupo: "Proposta",
    icone: IconeStatus,
    resumo: (e) =>
      e.metadata?.sucesso === false
        ? `Falhou ao mudar a situação da ${rotuloEntidade(e)} para "${e.metadata?.para ?? "—"}": ${e.metadata?.erro ?? "erro no ERP"}`
        : `Pediu para mudar a situação da ${rotuloEntidade(e)} de "${e.metadata?.de ?? "—"}" para "${e.metadata?.para ?? "—"}" (aguarda o ERP)`,
  },
  PROPOSTA_ITEM_CRIADO: {
    tone: "success",
    rotuloGrupo: "Item da Proposta",
    icone: IconeCriacao,
    resumo: (e) => `Item criado — ${rotuloEntidade(e)}`,
  },
  PROPOSTA_ITEM_ALTERADO: {
    tone: "neutral",
    rotuloGrupo: "Item da Proposta",
    icone: IconeEdicao,
    resumo: (e) => `Alterou ${contarAlteracoes(e)} campo(s) do ${rotuloEntidade(e)}`,
  },
  // Mudança de regra de negócio (trava de "salvar mesmo excedendo" no Cronograma) — tone
  // "warning" + ícone de cadeado próprio, de propósito: pra saltar aos olhos na linha do
  // tempo, diferente de PROPOSTA_ALTERADA (tone neutro, ícone de lápis).
  PROPOSTA_BLOQUEIO_EXCEDENTE_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Configuração de Alocação",
    icone: IconeBloqueio,
    resumo: (e) =>
      `${e.metadata?.bloqueio_para === "Ligado" ? "Ligou" : "Desligou"} a trava de horas acima do saldo do item na estrutura — ${rotuloEntidade(e)}`,
  },
  // Bloqueio de apontamento/excedente por PROPOSTA e por ALOCAÇÃO (gestor pode travar só uma
  // atividade de um consultor) — mesmo tone/ícone de destaque de PROPOSTA_BLOQUEIO_EXCEDENTE_ALTERADO
  // acima, mas conceito diferente: aquele é sobre EDITAR a duração da EAP; estes são sobre
  // apontar hora de verdade e sobre autorizar/solicitar horas excedentes já trabalhadas.
  PROPOSTA_BLOQUEIO_APONTAMENTO_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Configuração de Apontamento",
    icone: IconeBloqueio,
    resumo: (e) =>
      `${e.metadata?.bloqueio_para === "Ligado" ? "Ligou" : "Desligou"} o bloqueio de apontamento da proposta — ${rotuloEntidade(e)}`,
  },
  PROPOSTA_BLOQUEIO_HORAS_EXCEDENTES_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Configuração de Apontamento",
    icone: IconeBloqueio,
    resumo: (e) =>
      `${e.metadata?.bloqueio_para === "Ligado" ? "Ligou" : "Desligou"} o bloqueio de horas excedentes da proposta — ${rotuloEntidade(e)}`,
  },
  ALOCACAO_CRIADA: {
    tone: "success",
    rotuloGrupo: "Alocação",
    icone: IconeCriacao,
    resumo: (e) => `Criou alocação — ${rotuloEntidade(e)}`,
  },
  ALOCACAO_ALTERADA: {
    tone: "neutral",
    rotuloGrupo: "Alocação",
    icone: IconeEdicao,
    // O resumo era fixo em "as horas alocadas", e a mesma rota também grava mudança de
    // horas EXCEDENTES — o evento dizia a coisa errada metade das vezes. Agora sai do que
    // realmente veio em `alteracoes`.
    resumo: (e) => {
      const campos = Object.keys(e.alteracoes ?? {});
      const oQue =
        campos.length === 0
          ? "a alocação"
          : campos.length === 1 && campos[0] === "horasExcedentes"
            ? "as horas excedentes"
            : campos.length === 1 && campos[0] === "qtdhor"
              ? "as horas alocadas"
              : "as horas alocadas e as excedentes";
      return `Alterou ${oQue} — ${rotuloEntidade(e)}`;
    },
  },
  // Equivalente por alocação dos dois eventos de proposta acima — gestor bloqueia só esta
  // atividade de UM consultor, sem mexer na proposta inteira.
  ALOCACAO_BLOQUEIO_APONTAMENTO_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Configuração de Apontamento — Alocação",
    icone: IconeBloqueio,
    resumo: (e) =>
      `${e.metadata?.bloqueio_para === "Ligado" ? "Ligou" : "Desligou"} o bloqueio de apontamento desta atividade — ${rotuloEntidade(e)}`,
  },
  ALOCACAO_BLOQUEIO_HORAS_EXCEDENTES_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Configuração de Apontamento — Alocação",
    icone: IconeBloqueio,
    resumo: (e) =>
      `${e.metadata?.bloqueio_para === "Ligado" ? "Ligou" : "Desligou"} o bloqueio de horas excedentes desta atividade — ${rotuloEntidade(e)}`,
  },
  EXCEDENTE_SOLICITADO: {
    tone: "warning",
    rotuloGrupo: "Horas Excedentes",
    icone: IconeCriacao,
    resumo: (e) => `Solicitou horas excedentes — ${rotuloEntidade(e)}`,
  },
  EXCEDENTE_APROVADO: {
    tone: "success",
    rotuloGrupo: "Horas Excedentes",
    icone: IconeCriacao,
    resumo: (e) => `Aprovou horas excedentes — ${rotuloEntidade(e)}`,
  },
  EXCEDENTE_REPROVADO: {
    tone: "destructive",
    rotuloGrupo: "Horas Excedentes",
    icone: IconeRemocao,
    resumo: (e) => `Reprovou o pedido de horas excedentes — ${rotuloEntidade(e)}`,
  },
  APONTAMENTO_SOLICITADO: {
    tone: "warning",
    rotuloGrupo: "Apontamento",
    icone: IconeCriacao,
    resumo: (e) => `Solicitou apontamento avulso — ${rotuloEntidade(e)}`,
  },
  APONTAMENTO_APROVADO: {
    tone: "success",
    rotuloGrupo: "Apontamento",
    icone: IconeCriacao,
    resumo: (e) => `Aprovou apontamento avulso — ${rotuloEntidade(e)}`,
  },
  APONTAMENTO_REPROVADO: {
    tone: "destructive",
    rotuloGrupo: "Apontamento",
    icone: IconeRemocao,
    resumo: (e) => `Reprovou o apontamento avulso — ${rotuloEntidade(e)}`,
  },
  APONTAMENTO_EXCLUIDO: {
    tone: "destructive",
    rotuloGrupo: "Apontamento",
    icone: IconeRemocao,
    resumo: (e) => `Excluiu um apontamento — ${rotuloEntidade(e)}`,
  },
  AJUSTE_SOLICITADO: {
    tone: "warning",
    rotuloGrupo: "Ajuste de horário",
    icone: IconeEdicao,
    resumo: (e) => `Pediu ajuste de horário — ${rotuloEntidade(e)}`,
  },
  AJUSTE_APROVADO: {
    tone: "success",
    rotuloGrupo: "Ajuste de horário",
    icone: IconeEdicao,
    resumo: (e) => `Aprovou o ajuste de horário — ${rotuloEntidade(e)}`,
  },
  AJUSTE_REPROVADO: {
    tone: "destructive",
    rotuloGrupo: "Ajuste de horário",
    icone: IconeRemocao,
    resumo: (e) => `Reprovou o ajuste de horário — ${rotuloEntidade(e)}`,
  },
  // Líder/admin liberou (ou fechou) dias retroativos pra um consultor pedir apontamento/ajuste —
  // exceção à ordem da Diretoria, por isso aparece com tom de atenção. O de/para vai em `alteracoes`.
  APONTAMENTO_RETROATIVO_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Apontamento retroativo",
    icone: IconeEdicao,
    resumo: (e) => `Alterou os dias retroativos permitidos — ${rotuloEntidade(e)}`,
  },
  // Líder/admin mudou a tolerância do teto na confirmação de sessões de um consultor. De/para em
  // `alteracoes`. Mesmo tom do evento de retroatividade: ambos afrouxam uma trava.
  APONTAMENTO_TOLERANCIA_TETO_ALTERADA: {
    tone: "warning",
    rotuloGrupo: "Tolerância do teto",
    icone: IconeEdicao,
    resumo: (e) => `Alterou a tolerância do teto na confirmação — ${rotuloEntidade(e)}`,
  },
  // Admin liberou (ou fechou) a edição da própria sessão pendente pelo consultor. De/para em `alteracoes`.
  APONTAMENTO_EDICAO_PROPRIA_ALTERADA: {
    tone: "warning",
    rotuloGrupo: "Edição dos próprios apontamentos",
    icone: IconeEdicao,
    resumo: (e) => `Alterou a permissão de editar os próprios apontamentos — ${rotuloEntidade(e)}`,
  },
  // Admin liberou (ou fechou) a execução de atividades de propostas diferentes ao mesmo tempo.
  APONTAMENTO_EXECUCAO_SIMULTANEA_ALTERADA: {
    tone: "warning",
    rotuloGrupo: "Execução simultânea",
    icone: IconeEdicao,
    resumo: (e) => `Alterou a permissão de executar atividades ao mesmo tempo — ${rotuloEntidade(e)}`,
  },
  // Pedido de mudança nas 3 flags de configuração da proposta (Cronograma) e a decisão de
  // quem tem alçada — mesmo tom das outras 3 famílias de solicitação (warning/success/
  // destructive). A mudança da flag em si (aprovada) ainda gera o evento PRÓPRIO dela
  // (PROPOSTA_BLOQUEIO_*_ALTERADO, ver acima) na mesma decisão — os dois aparecem juntos.
  PROPOSTA_CONFIG_SOLICITADA: {
    tone: "warning",
    rotuloGrupo: "Configuração da Proposta",
    icone: IconeCriacao,
    resumo: (e) => `Solicitou mudança de configuração — ${rotuloEntidade(e)}`,
  },
  PROPOSTA_CONFIG_APROVADA: {
    tone: "success",
    rotuloGrupo: "Configuração da Proposta",
    icone: IconeCriacao,
    resumo: (e) => `Aprovou mudança de configuração — ${rotuloEntidade(e)}`,
  },
  PROPOSTA_CONFIG_REPROVADA: {
    tone: "destructive",
    rotuloGrupo: "Configuração da Proposta",
    icone: IconeRemocao,
    resumo: (e) => `Reprovou mudança de configuração — ${rotuloEntidade(e)}`,
  },
  ALOCACAO_REMOVIDA: {
    tone: "destructive",
    rotuloGrupo: "Alocação",
    icone: IconeRemocao,
    resumo: (e) => `Removeu alocação — ${rotuloEntidade(e)}`,
  },
  DATA_INCLUIDA: {
    tone: "success",
    rotuloGrupo: "Datas",
    icone: IconeCriacao,
    resumo: (e) => `Incluiu ${e.metadata?.campo ?? "uma data"} em ${rotuloEntidade(e)}`,
  },
  DATA_ALTERADA: {
    tone: "neutral",
    rotuloGrupo: "Datas",
    icone: IconeEdicao,
    resumo: (e) => `Alterou ${e.metadata?.campo ?? "uma data"} de ${rotuloEntidade(e)}`,
  },
  KANBAN_RAIA_ALTERADA: {
    tone: "primary",
    rotuloGrupo: "Kanban",
    icone: IconeKanban,
    resumo: (e) => `Moveu ${rotuloEntidade(e)} de "${e.metadata?.raia_de ?? "—"}" para "${e.metadata?.raia_para ?? "—"}"`,
  },
  ATIVIDADE_INICIADA: {
    tone: "success",
    rotuloGrupo: "Execução",
    icone: IconeExecucao,
    resumo: (e) => `Iniciou execução — ${rotuloEntidade(e)}`,
  },
  ATIVIDADE_PARADA: {
    tone: "neutral",
    rotuloGrupo: "Execução",
    icone: IconeExecucao,
    resumo: (e) => `Parou execução — ${rotuloEntidade(e)}`,
  },
  ATIVIDADE_AJUSTADA: {
    tone: "neutral",
    rotuloGrupo: "Execução",
    icone: IconeEdicao,
    resumo: (e) => `Ajustou escopo — ${rotuloEntidade(e)}`,
  },
  ATIVIDADE_ENVIADA_SENIOR: {
    tone: "primary",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => `Enviou ${rotuloEntidade(e)} ao Senior — ${e.metadata?.sucesso ? "sucesso" : "falha"}`,
  },
  // Envio de despesa ao Senior (inclusão/edição/exclusão) — mesmo estilo de
  // ATIVIDADE_ENVIADA_SENIOR acima. Ganharam entrada própria em 13/09/2026 porque passaram a
  // aparecer também como companheiro sob a RAT (ver outboxSeniorDespesa.ts), não só sob Despesa.
  DESPESA_ENVIADA_SENIOR: {
    tone: "primary",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => `Enviou ${rotuloEntidade(e)} ao Senior — ${e.metadata?.sucesso ? "sucesso" : "falha"}`,
  },
  DESPESA_EDITADA_SENIOR: {
    tone: "primary",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => `Editou ${rotuloEntidade(e)} no Senior — ${e.metadata?.sucesso ? "sucesso" : "falha"}`,
  },
  DESPESA_EXCLUIDA_SENIOR: {
    tone: "primary",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => `Excluiu ${rotuloEntidade(e)} no Senior — ${e.metadata?.sucesso ? "sucesso" : "falha"}`,
  },
  RAT_ITEM_DESVINCULADO_SENIOR: {
    tone: "warning",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => {
      const seqrats = Array.isArray(e.metadata?.seqratsDesvinculados) ? e.metadata.seqratsDesvinculados : [];
      const quantos = seqrats.length;
      return `${quantos} apontamento(s) apagado(s) no Senior — vínculo removido pra reintegrar (${rotuloEntidade(e)})`;
    },
  },
  // Mesma lógica do evento acima, mas pra item com origemCaxHub=false (nunca teve sessão
  // local) — não há o que reintegrar, o registro foi excluído de vez na origem. Mesmo espírito
  // de RAT_EXCLUIDA_SENIOR (cabeçalho), aplicado ao item. 14/09/2026.
  RAT_ITEM_EXCLUIDO_SENIOR: {
    tone: "destructive",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => {
      const seqrats = Array.isArray(e.metadata?.seqratsExcluidos) ? e.metadata.seqratsExcluidos : [];
      const quantos = seqrats.length;
      return `${quantos} item(ns) excluído(s) no Senior — não existem mais na origem (${rotuloEntidade(e)})`;
    },
  },
  // Mesmo cabeçalho acima, mas o documento inteiro (não só um item) não voltou mais na
  // consulta ao Senior — Rat.numrat foi limpo pra permitir reintegrar.
  RAT_DESVINCULADA_SENIOR: {
    tone: "warning",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => `RAT ${e.alteracoes?.numrat?.de ?? "?"} não existe mais no Senior — vínculo removido (${rotuloEntidade(e)})`,
  },
  // RAT com origemCaxHub=false (nasceu no Senior, nunca teve rascunho local) cujo documento
  // foi excluído de vez na origem — diferente do evento acima, aqui não há o que reintegrar;
  // a RAT passa a aparecer com situação "Excluída" na tela. 14/09/2026.
  RAT_EXCLUIDA_SENIOR: {
    tone: "destructive",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) => `RAT excluída no Senior — não existe mais na origem (${rotuloEntidade(e)})`,
  },
  // Situação (sitrat) mudou direto no Senior, numa RAT que já existia localmente — achado real
  // 13/09/2026 (mudar pra "Digitado" de novo depois de fechada e sincronizar não deixava
  // rastro). Rótulos espelham backend/src/domain/ratDominio.ts (SITRAT_LABELS).
  RAT_SITUACAO_ALTERADA_SENIOR: {
    tone: "primary",
    rotuloGrupo: "Integração Senior",
    icone: IconeSenior,
    resumo: (e) =>
      `Situação alterada no Senior: "${sitratLabelCurto(e.alteracoes?.sitrat?.de)}" → "${sitratLabelCurto(e.alteracoes?.sitrat?.para)}" (${rotuloEntidade(e)})`,
  },
  // Criação do cabeçalho/item/despesa — `metadata.origemCriacao` ("caxhub" | "senior") diz de
  // onde veio, um evento só pros dois casos (13/09/2026).
  RAT_CRIADA: {
    tone: "success",
    rotuloGrupo: "RAT",
    icone: IconeCriacao,
    resumo: (e) => (e.metadata?.origemCriacao === "senior" ? `RAT importada do Senior — ${rotuloEntidade(e)}` : `RAT criada no CaxHub — ${rotuloEntidade(e)}`),
  },
  RAT_ITEM_CRIADO: {
    tone: "success",
    rotuloGrupo: "RAT",
    icone: IconeCriacao,
    resumo: (e) =>
      e.metadata?.origemCriacao === "senior"
        ? `Item de atividade importado do Senior — ${rotuloEntidade(e)}`
        : `Item de atividade incluído no CaxHub — ${rotuloEntidade(e)}`,
  },
  DESPESA_CRIADA: {
    tone: "success",
    rotuloGrupo: "RAT",
    icone: IconeCriacao,
    resumo: (e) =>
      e.metadata?.origemCriacao === "senior"
        ? `Despesa de viagem importada do Senior — ${rotuloEntidade(e)}`
        : `Despesa de viagem lançada no CaxHub — ${rotuloEntidade(e)}`,
  },
  RAT_APROVADA: {
    tone: "success",
    rotuloGrupo: "RAT",
    icone: IconeStatus,
    resumo: (e) => `Aprovou a RAT — ${rotuloEntidade(e)}`,
  },
  // Nasce no clique (origem "tela") — o fechamento em si só se confirma depois, quando o
  // Senior responder (ver RAT_FECHADA abaixo, origem "job"). Os dois aparecem em momentos
  // diferentes da linha do tempo, nunca no mesmo grupo/correlationId.
  RAT_FECHAMENTO_SOLICITADO: {
    tone: "warning",
    rotuloGrupo: "RAT",
    icone: IconeStatus,
    resumo: (e) => `Solicitou o fechamento da RAT — ${rotuloEntidade(e)}`,
  },
  RAT_FECHADA: {
    tone: "success",
    rotuloGrupo: "RAT",
    icone: IconeStatus,
    resumo: (e) => `RAT fechada no Senior — ${rotuloEntidade(e)}`,
  },
  COMPROVANTE_RAT_ADICIONADO: {
    tone: "neutral",
    rotuloGrupo: "RAT",
    icone: IconeCriacao,
    resumo: (e) =>
      e.metadata?.despesaId != null
        ? `Anexou o comprovante ${e.metadata?.nomeArquivo ?? ""} à despesa ${e.metadata.despesaId}`
        : `Anexou o comprovante ${e.metadata?.nomeArquivo ?? ""} à RAT`,
  },
  COMPROVANTE_RAT_VINCULADO: {
    tone: "neutral",
    rotuloGrupo: "RAT",
    icone: IconeEdicao,
    resumo: (e) =>
      e.metadata?.despesaIdNovo != null
        ? `Vinculou o comprovante ${e.metadata?.nomeArquivo ?? ""} à despesa ${e.metadata.despesaIdNovo}`
        : `Desvinculou o comprovante ${e.metadata?.nomeArquivo ?? ""} da despesa ${e.metadata?.despesaIdAnterior ?? ""}`,
  },
  COMPROVANTE_RAT_REMOVIDO: {
    tone: "neutral",
    rotuloGrupo: "RAT",
    icone: IconeRemocao,
    resumo: (e) => `Removeu o comprovante ${e.metadata?.nomeArquivo ?? ""}`,
  },

  // Painel de Eficiência (Gestão de Eficiência › Eficiência). A exclusão vale só no painel: RAT e teto não mudam.
  EFICIENCIA_APONTAMENTO_EXCLUIDO: {
    tone: "warning",
    rotuloGrupo: "Eficiência",
    icone: IconeRemocao,
    resumo: (e) =>
      `Tirou do cálculo do painel o apontamento de ${horasDoMetadata(e.metadata?.minutos)} — ${rotuloEntidade(e)}. Motivo: ${e.metadata?.motivoRotulo ?? e.metadata?.motivo ?? "—"}${
        e.metadata?.observacao ? ` (${e.metadata.observacao})` : ""
      }`,
  },
  EFICIENCIA_APONTAMENTO_RESTAURADO: {
    tone: "success",
    rotuloGrupo: "Eficiência",
    icone: IconeStatus,
    resumo: (e) => `Devolveu ao cálculo do painel o apontamento de ${horasDoMetadata(e.metadata?.minutos)} — ${rotuloEntidade(e)}`,
  },
  EFICIENCIA_ACAO_CRIADA: {
    tone: "success",
    rotuloGrupo: "Eficiência",
    icone: IconeCriacao,
    resumo: (e) => `Criou a ação do plano de ação — ${rotuloEntidade(e)}${e.metadata?.responsavel ? ` (responsável: ${e.metadata.responsavel})` : ""}`,
  },
  EFICIENCIA_ACAO_ALTERADA: {
    tone: "neutral",
    rotuloGrupo: "Eficiência",
    icone: IconeEdicao,
    resumo: (e) => `Alterou a ação do plano de ação — ${rotuloEntidade(e)}`,
  },
  EFICIENCIA_ACAO_STATUS_ALTERADO: {
    tone: "primary",
    rotuloGrupo: "Eficiência",
    icone: IconeStatus,
    resumo: (e) => `Mudou o status da ação para ${e.metadata?.statusRotulo ?? e.metadata?.status ?? "—"} — ${rotuloEntidade(e)}`,
  },
  EFICIENCIA_ACAO_EXCLUIDA: {
    tone: "destructive",
    rotuloGrupo: "Eficiência",
    icone: IconeRemocao,
    resumo: (e) => `Excluiu a ação do plano de ação — ${rotuloEntidade(e)}`,
  },
  PLANO_CICLO_CRIADO: {
    tone: "success",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeCriacao,
    resumo: (e) => `Criou o ciclo do Plano de Evolução — ${rotuloEntidade(e)}`,
  },
  PLANO_CICLO_ALTERADO: {
    tone: "neutral",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Alterou os parâmetros do ciclo — ${rotuloEntidade(e)}`,
  },
  PLANO_CICLO_PUBLICADO: {
    tone: "primary",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Publicou o ciclo (parâmetros travados) — ${rotuloEntidade(e)}`,
  },
  PLANO_CICLO_ENCERRADO: {
    tone: "neutral",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Encerrou o ciclo — ${rotuloEntidade(e)}`,
  },
  PLANO_PARTICIPANTE_ADERIU: {
    tone: "success",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeCriacao,
    resumo: (e) => `Registrou a adesão ao Plano de Evolução — ${rotuloEntidade(e)}`,
  },
  PLANO_PARTICIPANTE_VALOR_BASE_ALTERADO: {
    tone: "warning",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Lançou novo Valor Hora Base${e.metadata?.motivoRotulo ? ` (${e.metadata.motivoRotulo})` : ""} — ${rotuloEntidade(e)}`,
  },
  PLANO_PARTICIPANTE_ENCERRADO: {
    tone: "destructive",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeRemocao,
    resumo: (e) => `Encerrou a participação no Plano de Evolução — ${rotuloEntidade(e)}`,
  },
  PLANO_GLOBAL_FECHADO: {
    tone: "primary",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Fechou o índice global do ciclo — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_LANCADA: {
    tone: "neutral",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Registrou lançamentos da apuração — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_APURADA: {
    tone: "primary",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Apurou o ciclo (resultado congelado) — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_DEVOLUTIVA: {
    tone: "success",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Registrou a devolutiva — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_CONTESTADA: {
    tone: "warning",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Registrou contestação da apuração — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_DESFECHO: {
    tone: "neutral",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Registrou o desfecho da contestação — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_REABERTA: {
    tone: "warning",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Reabriu a apuração (contestação procedente) — ${rotuloEntidade(e)}`,
  },
  PLANO_APURACAO_ENCERRADA: {
    tone: "success",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Encerrou a apuração — ${rotuloEntidade(e)}`,
  },
  PLANO_AVALIACAO_LINK_GERADO: {
    tone: "primary",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Gerou um link de Avaliação de Cliente — ${rotuloEntidade(e)}`,
  },
  PLANO_ANEXO_ADICIONADO: {
    tone: "primary",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeStatus,
    resumo: (e) => `Anexou uma evidência — ${rotuloEntidade(e)}`,
  },
  PLANO_ANEXO_REMOVIDO: {
    tone: "warning",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Excluiu uma evidência — ${rotuloEntidade(e)}`,
  },
  PLANO_AVALIACAO_LINK_CANCELADO: {
    tone: "warning",
    rotuloGrupo: "Plano de Evolução",
    icone: IconeEdicao,
    resumo: (e) => `Cancelou um link de Avaliação de Cliente — ${rotuloEntidade(e)}`,
  },
};

// "3:30 h" a partir dos minutos gravados no metadata do evento (qualquer coisa que não seja número vira "—").
function horasDoMetadata(minutos: unknown): string {
  if (typeof minutos !== "number" || !Number.isFinite(minutos)) return "—";
  const total = Math.round(Math.abs(minutos));
  return `${Math.trunc(total / 60)}:${String(total % 60).padStart(2, "0")} h`;
}

const CONFIG_PADRAO: ConfigEvento = {
  tone: "neutral",
  rotuloGrupo: "Outro",
  icone: IconeEdicao,
  resumo: (e) => `${e.eventoTipo} — ${rotuloEntidade(e)}`,
};

export function configEvento(eventoTipo: string): ConfigEvento {
  return CONFIG_EVENTO_AUDITORIA[eventoTipo] ?? CONFIG_PADRAO;
}

// Prioridade de "qual evento representa a ação inteira" quando um grupo (correlationId)
// tem mais de um evento — o mais específico/relevante pro usuário vem primeiro.
const PRIORIDADE_RESUMO_GRUPO = [
  "PROPOSTA_BLOQUEIO_EXCEDENTE_ALTERADO",
  "PROPOSTA_BLOQUEIO_APONTAMENTO_ALTERADO",
  "PROPOSTA_BLOQUEIO_HORAS_EXCEDENTES_ALTERADO",
  "ALOCACAO_BLOQUEIO_APONTAMENTO_ALTERADO",
  "ALOCACAO_BLOQUEIO_HORAS_EXCEDENTES_ALTERADO",
  "KANBAN_RAIA_ALTERADA",
  "PROPOSTA_STATUS_ALTERADO",
  "ATIVIDADE_ENVIADA_SENIOR",
  "ATIVIDADE_INICIADA",
  "ATIVIDADE_PARADA",
  "ALOCACAO_CRIADA",
  "ALOCACAO_REMOVIDA",
  "PROPOSTA_CRIADA",
  "PROPOSTA_ITEM_CRIADO",
];

export function resumoGrupo(grupo: GrupoAuditoria): string {
  if (grupo.eventos.length === 0) return "";
  if (grupo.eventos.length === 1) return configEvento(grupo.eventos[0].eventoTipo).resumo(grupo.eventos[0]);

  const principal =
    grupo.eventos.find((e) => PRIORIDADE_RESUMO_GRUPO.includes(e.eventoTipo)) ?? grupo.eventos[0];
  const resumoPrincipal = configEvento(principal.eventoTipo).resumo(principal);
  const restantes = grupo.eventos.length - 1;
  return `${resumoPrincipal} (+${restantes} alteração${restantes > 1 ? "ões" : ""})`;
}

// Tone "representativo" do grupo inteiro (usado no badge da linha do tempo) — mesmo
// critério de prioridade do resumo.
export function toneGrupo(grupo: GrupoAuditoria): ToneAuditoria {
  if (grupo.eventos.length === 0) return "neutral";
  const principal = grupo.eventos.find((e) => PRIORIDADE_RESUMO_GRUPO.includes(e.eventoTipo)) ?? grupo.eventos[0];
  return configEvento(principal.eventoTipo).tone;
}
