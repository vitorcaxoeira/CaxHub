// Catálogo dos jobs de sincronização Kyria -> CaxHub, pra alimentar a tela de administração
// (Administração > Integração Kyria) — mesmo espírito de sync/registry.ts (Senior), mas bem
// mais simples: a API do Kyria é só-leitura, cursor-paginada e sem conceito de "sumiu" (usa
// `status: active/inactive` no próprio registro, não remoção física) — nada de filtro SQL,
// varredura de removidos ou tamanho de lote configurável faz sentido aqui ainda. Cada endpoint
// novo (tickets, customers, projects, ...) vira só mais uma entrada nesta lista quando for
// implementado.
import { prisma } from "../db/prisma";
import { JOB_NAME as KYRIA_TEAMS_JOB, CRON_EXPR as KYRIA_TEAMS_CRON, runKyriaTeamsSync } from "./teamsSync";
import { JOB_NAME as KYRIA_MEMBERS_JOB, CRON_EXPR as KYRIA_MEMBERS_CRON, runKyriaMembersSync } from "./membersSync";
import { JOB_NAME as KYRIA_CUSTOMERS_JOB, CRON_EXPR as KYRIA_CUSTOMERS_CRON, runKyriaCustomersSync } from "./customersSync";
import { JOB_NAME as KYRIA_TICKET_STATUSES_JOB, CRON_EXPR as KYRIA_TICKET_STATUSES_CRON, runKyriaTicketStatusesSync } from "./ticketStatusesSync";
import { JOB_NAME as KYRIA_LABEL_GROUPS_JOB, CRON_EXPR as KYRIA_LABEL_GROUPS_CRON, runKyriaLabelGroupsSync } from "./labelGroupsSync";
import { JOB_NAME as KYRIA_LABELS_JOB, CRON_EXPR as KYRIA_LABELS_CRON, runKyriaLabelsSync } from "./labelsSync";
import { JOB_NAME as KYRIA_TICKETS_JOB, CRON_EXPR as KYRIA_TICKETS_CRON, runKyriaTicketsSync } from "./ticketsSync";
import {
  JOB_NAME as KYRIA_CUSTOMER_HOURS_JOB,
  CRON_EXPR as KYRIA_CUSTOMER_HOURS_CRON,
  runKyriaCustomerHoursSync,
  mesesDoFiltro,
} from "./customerHoursSync";
import { JOB_NAME as KYRIA_TICKET_FIELDS_JOB, CRON_EXPR as KYRIA_TICKET_FIELDS_CRON, runKyriaTicketFieldsSync } from "./ticketFieldsSync";
import { JOB_NAME as KYRIA_TICKET_FIELD_VALUES_JOB, CRON_EXPR as KYRIA_TICKET_FIELD_VALUES_CRON, runKyriaTicketFieldValuesSync } from "./ticketFieldValuesSync";
import { JOB_NAME as KYRIA_TICKET_HISTORY_JOB, CRON_EXPR as KYRIA_TICKET_HISTORY_CRON, runKyriaTicketHistorySync } from "./ticketHistorySync";
import { JOB_NAME as KYRIA_TICKET_LABELS_JOB, CRON_EXPR as KYRIA_TICKET_LABELS_CRON, runKyriaTicketLabelsSync } from "./ticketLabelsSync";
import { JOB_NAME as KYRIA_TICKET_HOURS_JOB, CRON_EXPR as KYRIA_TICKET_HOURS_CRON, runKyriaTicketHoursSync } from "./ticketHoursSync";
import { JOB_NAME as KYRIA_TIME_ENTRIES_JOB, CRON_EXPR as KYRIA_TIME_ENTRIES_CRON, runKyriaTimeEntriesSync } from "./timeEntriesSync";

export interface KyriaSyncJobDescriptor {
  jobName: string;
  displayName: string;
  cronExpr: string;
  // Caminho do endpoint, sem a base URL (ex.: "/teams") — a rota admin (syncKyria.ts) junta
  // com KYRIA_BASE_URL pra mostrar a URL completa na tela, sem duplicar a base aqui.
  path: string;
  // Tabela LOCAL (Postgres, `@@map` do model Prisma) — mesmo campo/propósito que
  // sync/registry.ts (Senior) já tem, usado por kyria/dadosSincronizados.ts pra resolver o
  // model Prisma certo em runtime na tela "Ver dados".
  tabelaLocal: string;
  // `filtros` só é passado no disparo manual "Sinc. Filtros" (from/to); cron e "Sincronizar
  // Todas" chamam sem argumento e o job monta o filtro sozinho (data da última sync).
  run: (filtros?: { from?: string; to?: string }) => Promise<void>;
  // Presente só nos jobs que aceitam filtro from/to — habilita o modal "Sinc. Filtros" e valida
  // os valores ANTES de disparar (lança Error com a mensagem pra tela).
  validarFiltros?: (filtros: { from?: string; to?: string }) => void;
  contarRegistros: () => Promise<number>;
}

export const KYRIA_SYNC_JOBS: KyriaSyncJobDescriptor[] = [
  {
    jobName: KYRIA_TEAMS_JOB,
    displayName: "Times",
    cronExpr: KYRIA_TEAMS_CRON,
    path: "/teams",
    tabelaLocal: "kyria_teams",
    run: runKyriaTeamsSync,
    contarRegistros: () => prisma.kyriaTeam.count(),
  },
  {
    jobName: KYRIA_MEMBERS_JOB,
    displayName: "Membros",
    cronExpr: KYRIA_MEMBERS_CRON,
    path: "/members",
    tabelaLocal: "kyria_members",
    run: runKyriaMembersSync,
    contarRegistros: () => prisma.kyriaMember.count(),
  },
  {
    jobName: KYRIA_CUSTOMERS_JOB,
    displayName: "Clientes",
    cronExpr: KYRIA_CUSTOMERS_CRON,
    path: "/customers",
    tabelaLocal: "kyria_customers",
    run: runKyriaCustomersSync,
    contarRegistros: () => prisma.kyriaCustomer.count(),
  },
  // SEMPRE antes de Tickets nesta lista (pedido do Vitor, 22/09/2026): a FK de
  // KyriaTicket.statusKey pra KyriaTicketStatus.key exige o status já sincronizado.
  {
    jobName: KYRIA_TICKET_STATUSES_JOB,
    displayName: "Status de Ticket",
    cronExpr: KYRIA_TICKET_STATUSES_CRON,
    path: "/ticket-statuses",
    tabelaLocal: "kyria_ticket_statuses",
    run: runKyriaTicketStatusesSync,
    contarRegistros: () => prisma.kyriaTicketStatus.count(),
  },
  // Antes de Etiquetas (Etiqueta.groupId aponta pra cá): catálogo independente, sem FK — mapeamento #20, 18/11/2026.
  {
    jobName: KYRIA_LABEL_GROUPS_JOB,
    displayName: "Grupos de Etiqueta",
    cronExpr: KYRIA_LABEL_GROUPS_CRON,
    path: "/label-groups",
    tabelaLocal: "kyria_label_groups",
    run: runKyriaLabelGroupsSync,
    contarRegistros: () => prisma.kyriaLabelGroup.count(),
  },
  // Catálogo independente (sem FK) — mapeamento #16, 18/11/2026.
  {
    jobName: KYRIA_LABELS_JOB,
    displayName: "Etiquetas",
    cronExpr: KYRIA_LABELS_CRON,
    path: "/labels",
    tabelaLocal: "kyria_labels",
    run: runKyriaLabelsSync,
    contarRegistros: () => prisma.kyriaLabel.count(),
  },
  {
    jobName: KYRIA_TICKETS_JOB,
    displayName: "Tickets",
    cronExpr: KYRIA_TICKETS_CRON,
    path: "/tickets",
    tabelaLocal: "kyria_tickets",
    run: runKyriaTicketsSync,
    contarRegistros: () => prisma.kyriaTicket.count(),
  },
  // SEMPRE depois de Tickets nesta lista (pedido do Vitor, 22/09/2026): a FK de
  // KyriaTicketHours.id pra KyriaTicket.id exige o ticket já sincronizado, e POST /run-all
  // (syncKyria.ts) roda os jobs sequencialmente na ordem deste array.
  {
    jobName: KYRIA_TICKET_HOURS_JOB,
    displayName: "Horas por ticket (relatório)",
    cronExpr: KYRIA_TICKET_HOURS_CRON,
    path: "/reports/hours",
    tabelaLocal: "kyria_ticket_hours",
    run: runKyriaTicketHoursSync,
    contarRegistros: () => prisma.kyriaTicketHours.count(),
  },
  // Depois de Clientes (FK pra kyria_customers) — mapeamento #17. Aceita "Sinc. Filtros".
  {
    jobName: KYRIA_CUSTOMER_HOURS_JOB,
    displayName: "Horas por cliente (relatório)",
    cronExpr: KYRIA_CUSTOMER_HOURS_CRON,
    path: "/reports/hours?groupBy=customer",
    tabelaLocal: "kyria_customer_hours",
    run: runKyriaCustomerHoursSync,
    validarFiltros: (filtros) => {
      mesesDoFiltro(filtros);
    },
    contarRegistros: () => prisma.kyriaCustomerHours.count(),
  },
  // Depois de Tickets e Membros (FKs reais) — feed de mudanças com início/fim de cada apontamento,
  // automático e manual. Incremental por cursor; a primeira execução é a carga inicial (~8 min).
  {
    jobName: KYRIA_TIME_ENTRIES_JOB,
    displayName: "Apontamentos de horas (feed)",
    cronExpr: KYRIA_TIME_ENTRIES_CRON,
    path: "/time-entries",
    tabelaLocal: "kyria_time_entries",
    run: runKyriaTimeEntriesSync,
    contarRegistros: () => prisma.kyriaTimeEntry.count(),
  },
  // Depois do feed de apontamentos (é ele que diz quais chamados reler). Uma chamada por chamado (~20 min para 35 dias). Aceita "Sinc. Filtros"
  // (meses completos) para a carga inicial.
  {
    jobName: KYRIA_TICKET_LABELS_JOB,
    displayName: "Etiquetas de cada ticket",
    cronExpr: KYRIA_TICKET_LABELS_CRON,
    path: "/tickets/{ticketId}/labels",
    tabelaLocal: "kyria_ticket_labels",
    run: runKyriaTicketLabelsSync,
    validarFiltros: (filtros) => {
      mesesDoFiltro(filtros);
    },
    contarRegistros: () => prisma.kyriaTicketLabel.count(),
  },
  // Campos do chamado (catálogo) e, por chamado, os valores e o histórico (Análises Kyria › Indicadores de Chamados, 16/12/2026).
  {
    jobName: KYRIA_TICKET_FIELDS_JOB,
    displayName: "Campos do chamado (catálogo)",
    cronExpr: KYRIA_TICKET_FIELDS_CRON,
    path: "/ticket-fields",
    tabelaLocal: "kyria_ticket_fields",
    run: runKyriaTicketFieldsSync,
    contarRegistros: () => prisma.kyriaTicketField.count(),
  },
  // Uma chamada por chamado. "Sinc. Filtros" (meses completos, por data de abertura) faz a carga inicial.
  {
    jobName: KYRIA_TICKET_FIELD_VALUES_JOB,
    displayName: "Campos de cada ticket",
    cronExpr: KYRIA_TICKET_FIELD_VALUES_CRON,
    path: "/tickets/{ticketId}/field-values",
    tabelaLocal: "kyria_ticket_field_values",
    run: runKyriaTicketFieldValuesSync,
    validarFiltros: (filtros) => {
      mesesDoFiltro(filtros);
    },
    contarRegistros: () => prisma.kyriaTicketFieldValue.count(),
  },
  {
    jobName: KYRIA_TICKET_HISTORY_JOB,
    displayName: "Histórico de cada ticket",
    cronExpr: KYRIA_TICKET_HISTORY_CRON,
    path: "/tickets/{ticketId}/history",
    tabelaLocal: "kyria_ticket_history",
    run: runKyriaTicketHistorySync,
    validarFiltros: (filtros) => {
      mesesDoFiltro(filtros);
    },
    contarRegistros: () => prisma.kyriaTicketHistory.count(),
  },
];
