// Carga dos dados dos Indicadores de Chamados (16/12/2026): o recorte de acesso e o que as regras de chamadosKyria.ts / slaKyria.ts precisam.
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { escopoDoUsuario } from "./descontosAcesso";
import { feriadosNacionais } from "./feriasCalculo";
import {
  CHAVE_NATUREZA,
  CHAVES_DOS_PAPEIS,
  CHAVES_MODULO,
  CHAVES_PROCESSO,
  NAO_INFORMADO,
  SEM_CLIENTE,
  SEM_RESPONSAVEL,
  SEM_TIME,
  type CategoriaStatus,
  type Chamado,
  type HorasApontadas,
  type Prioridade,
} from "./chamadosKyria";
import type { CatalogoStatus, HistoricoChamado, RegraSla, BlocoExpediente } from "./slaKyria";

export interface EscopoChamados {
  administra: boolean;
  /** Ids dos times do Kyria que a pessoa vê; null = todos (admin e administrativo). */
  times: string[] | null;
}

/**
 * Admin e administrativo veem todos os chamados. Gestor de área vê os times ligados ao departamento que gerencia (Administração > Departamento x
 * Time). Quem não é um nem outro (ou gerencia departamento sem time ligado) não vê: devolve null.
 */
export async function escopoDosChamados(userId: number, role: string): Promise<EscopoChamados | null> {
  const escopo = await escopoDoUsuario(userId, role);
  if (!escopo) return null;
  if (escopo.administra) return { administra: true, times: null };
  const consultor = escopo.contexto.consultor;
  const depexes = escopo.contexto.departamentosGerenciados;
  if (!consultor || depexes.length === 0) return null;
  // DepartamentoGestor tem PK (codemp, depexe): o departamento que a pessoa gerencia é o da empresa do consultor dela.
  const ligados = await prisma.departamentoTimeKyria.findMany({ where: { codemp: consultor.codemp, depexe: { in: depexes } }, select: { kyriaTeamId: true } });
  if (ligados.length === 0) return null;
  return { administra: false, times: [...new Set(ligados.map((l) => l.kyriaTeamId))] };
}

interface LinhaBanco {
  id: string;
  code: string | null;
  title: string;
  time: string | null;
  situacao: string;
  categoria: CategoriaStatus;
  statusKey: string;
  prioridade: Prioridade;
  cliente: string | null;
  responsavel: string | null;
  abertoEm: Date;
  fechadoEm: Date | null;
  abertoDia: string;
  fechadoDia: string | null;
}

const DIA_BR = (coluna: Prisma.Sql) => Prisma.sql`to_char(${coluna} AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD')`;

/** Nome legível de cada valor de campo: etiqueta (tipo label), opção do select ou o próprio texto. */
async function lerNomesDosValores(): Promise<(fieldId: string, valor: string) => string> {
  const [campos, etiquetas] = await Promise.all([prisma.kyriaTicketField.findMany(), prisma.kyriaLabel.findMany({ select: { id: true, name: true } })]);
  const nomeDaEtiqueta = new Map(etiquetas.map((e) => [e.id, e.name]));
  const opcoes = new Map<string, Map<string, string>>();
  for (const c of campos) {
    if (c.fieldType !== "select" || !c.optionsJson) continue;
    try {
      const lista = JSON.parse(c.optionsJson) as { value: string; label: string }[];
      opcoes.set(c.id, new Map(lista.map((o) => [o.value, o.label])));
    } catch {
      // opções ilegíveis: fica o valor cru
    }
  }
  return (fieldId, valor) => nomeDaEtiqueta.get(valor) ?? opcoes.get(fieldId)?.get(valor) ?? valor;
}

/** Todos os chamados do recorte, com Módulo, Processo e Natureza resolvidos (os migrados não têm campos: "Não informado"). */
export async function carregarChamados(escopo: EscopoChamados): Promise<Chamado[]> {
  const doTime = escopo.times ? Prisma.sql`t.team_id IN (${Prisma.join(escopo.times)})` : Prisma.sql`TRUE`;
  const [linhas, valores, nomeDoValor] = await Promise.all([
    prisma.$queryRaw<LinhaBanco[]>`
      SELECT t.id, t.code, t.title, tm.name AS time, s.name AS situacao, s.category::text AS categoria, t.status_key AS "statusKey",
             t.priority::text AS prioridade, cu.name AS cliente, m.name AS responsavel,
             t.opened_at AS "abertoEm", t.closed_at AS "fechadoEm", ${DIA_BR(Prisma.sql`t.opened_at`)} AS "abertoDia", ${DIA_BR(Prisma.sql`t.closed_at`)} AS "fechadoDia"
      FROM kyria_tickets t
      JOIN kyria_ticket_statuses s ON s.key = t.status_key
      LEFT JOIN kyria_teams tm ON tm.id = t.team_id
      LEFT JOIN kyria_customers cu ON cu.id = t.customer_id
      LEFT JOIN kyria_members m ON m.id = t.responsible_user_id
      WHERE ${doTime}`,
    prisma.kyriaTicketFieldValue.findMany({ where: { fieldKey: { in: CHAVES_DOS_PAPEIS }, valueText: { not: null } }, select: { ticketId: true, fieldId: true, fieldKey: true, valueText: true } }),
    lerNomesDosValores(),
  ]);

  const camposPorChamado = new Map<string, Map<string, { fieldId: string; valor: string }>>();
  for (const v of valores) {
    if (!v.valueText) continue;
    let m = camposPorChamado.get(v.ticketId);
    if (!m) camposPorChamado.set(v.ticketId, (m = new Map()));
    m.set(v.fieldKey, { fieldId: v.fieldId, valor: v.valueText });
  }
  const resolver = (ticketId: string, chaves: readonly string[]) => {
    const m = camposPorChamado.get(ticketId);
    for (const chave of chaves) {
      const v = m?.get(chave);
      if (v) return nomeDoValor(v.fieldId, v.valor);
    }
    return NAO_INFORMADO;
  };

  return linhas.map((l) => {
    const cancelado = l.statusKey === "cancelado" || l.categoria === "cancelled";
    // Chamado reaberto continua com closed_at no Kyria: o fechamento só vale enquanto o status é de encerrado.
    const emAberto = l.categoria !== "done" && l.categoria !== "cancelled";
    return {
      id: l.id,
      codigo: l.code,
      titulo: l.title,
      time: l.time ?? SEM_TIME,
      situacao: l.situacao,
      categoria: l.categoria,
      prioridade: l.prioridade,
      cliente: l.cliente ?? SEM_CLIENTE,
      responsavel: l.responsavel ?? SEM_RESPONSAVEL,
      modulo: resolver(l.id, CHAVES_MODULO),
      processo: resolver(l.id, CHAVES_PROCESSO),
      servico: resolver(l.id, [CHAVE_NATUREZA]),
      naturezaValor: camposPorChamado.get(l.id)?.get(CHAVE_NATUREZA)?.valor ?? null,
      abertoEm: l.abertoEm,
      fechadoEm: emAberto ? null : l.fechadoEm,
      abertoDia: l.abertoDia,
      fechadoDia: emAberto ? null : l.fechadoDia,
      cancelado,
      emAberto,
    };
  });
}

export async function carregarCatalogoStatus(): Promise<CatalogoStatus> {
  const status = await prisma.kyriaTicketStatus.findMany({ select: { key: true, name: true, category: true } });
  return new Map(status.map((s) => [s.name, { chave: s.key, categoria: s.category }]));
}

/** Histórico dos chamados pedidos; quem ainda não foi lido fica de fora. Lido e vazio (migrado) entra como não nativo. */
export async function carregarHistoricos(ids: string[]): Promise<Map<string, HistoricoChamado>> {
  const [lidos, eventos] = await Promise.all([
    prisma.kyriaTicket.findMany({ where: { id: { in: ids }, historicoLidoEm: { not: null } }, select: { id: true } }),
    prisma.kyriaTicketHistory.findMany({
      where: { ticketId: { in: ids }, eventType: { in: ["ticket_created", "status_changed"] } },
      select: { ticketId: true, eventType: true, oldValue: true, newValue: true, createdAt: true },
      orderBy: [{ ticketId: "asc" }, { createdAt: "asc" }],
    }),
  ]);
  const mapa = new Map<string, HistoricoChamado>(lidos.map((t) => [t.id, { nativo: false, status: [] }]));
  for (const e of eventos) {
    let h = mapa.get(e.ticketId);
    if (!h) mapa.set(e.ticketId, (h = { nativo: false, status: [] }));
    if (e.eventType === "ticket_created") h.nativo = true;
    else if (e.newValue) h.status.push({ em: e.createdAt, de: e.oldValue, para: e.newValue });
  }
  return mapa;
}

const dia = (d: Date) => d.toISOString().slice(0, 10);

export async function carregarRegrasSla(): Promise<RegraSla[]> {
  const regras = await prisma.slaKyriaRegra.findMany({ include: { prazos: true, naturezas: true, pausas: true } });
  return regras.map((r) => ({
    vigenciaInicio: dia(r.vigenciaInicio),
    vigenciaFim: r.vigenciaFim ? dia(r.vigenciaFim) : null,
    expediente: r.expediente as unknown as BlocoExpediente[],
    percentualRisco: r.percentualRisco,
    prazos: Object.fromEntries(r.prazos.map((p) => [p.prioridade, { solucao: Number(p.solucaoHoras), inicio: Number(p.inicioHoras) }])) as RegraSla["prazos"],
    naturezas: Object.fromEntries(r.naturezas.map((n) => [n.natureza, n.mede === "inicio" ? "inicio" : "solucao"])),
    statusPausa: new Set(r.pausas.map((p) => p.statusKey)),
  }));
}

/** Feriados nacionais dos anos pedidos, mais os extras cadastrados na Configuração de SLA. */
export async function carregarFeriados(anos: number[]): Promise<Set<string>> {
  const extras = await prisma.slaKyriaFeriado.findMany();
  return new Set([...anos.flatMap((a) => [...feriadosNacionais(a)]), ...extras.map((f) => dia(f.data))]);
}

/** Minutos apontados por chamado, pessoa e mês (Brasília), do ano pedido e do anterior. Apontamento aberto (sem minutos) não entra. */
export async function carregarHoras(ano: number): Promise<HorasApontadas[]> {
  return prisma.$queryRaw<HorasApontadas[]>`
    SELECT e.ticket_id AS "ticketId", COALESCE(m.name, 'Sem responsável') AS pessoa,
           to_char(e.started_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS mes, sum(e.minutes)::float8 AS minutos
    FROM kyria_time_entries e
    LEFT JOIN kyria_members m ON m.id = e.user_id
    WHERE e.minutes IS NOT NULL
      AND (e.started_at AT TIME ZONE 'America/Sao_Paulo') >= make_date(${ano - 1}::int, 1, 1)
      AND (e.started_at AT TIME ZONE 'America/Sao_Paulo') < make_date(${ano + 1}::int, 1, 1)
    GROUP BY 1, 2, 3`;
}
