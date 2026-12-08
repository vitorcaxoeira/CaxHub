import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { ContextoConsultor, resolverContextoConsultor } from "./contextoProjeto";

// Regras puras do módulo Gestão de Solicitações — Solicitações de Viagem. Mora aqui, e não no
// router, porque permissão, status e validação são consultados por mais de uma rota.

export const FINALIDADES = ["projeto", "comercial", "interna", "treinamento", "outro"] as const;
export type Finalidade = (typeof FINALIDADES)[number];

export const TIPOS_ITEM = ["hospedagem", "aereo", "carro", "outro"] as const;
export type TipoItem = (typeof TIPOS_ITEM)[number];

// Tipo da solicitação. "outros" é o pedido simples de material/equipamento (teclado, monitor, expediente):
// sem cotação, aceite, aprovação nem reserva — o atendimento assume e conclui. Nunca mistura com viagem.
export type TipoSolicitacao = "viagem" | "outros";

export function tipoDosItens(tipos: string[]): { tipo: TipoSolicitacao } | { erro: string } {
  const temOutro = tipos.some((t) => t === "outro");
  const temViagem = tipos.some((t) => t !== "outro");
  if (temOutro && temViagem) return { erro: "Outros não pode ser combinado com hospedagem, passagem aérea ou carro" };
  return { tipo: temOutro ? "outros" : "viagem" };
}

export const STATUS_VIAGEM = [
  "solicitada",
  "em_cotacao",
  "aguardando_aceite",
  "aguardando_aprovacao",
  "aprovada",
  "reprovada",
  "reservada",
  "finalizada",
  "cancelada",
] as const;
export type StatusViagem = (typeof STATUS_VIAGEM)[number];

// Rótulos da tela (mesmos de frontend/src/utils/solicitacoesViagem.ts): o funil da lista filtra pela situação como ela aparece.
export const STATUS_ROTULO: Record<StatusViagem, string> = {
  solicitada: "Solicitada",
  em_cotacao: "Em cotação",
  aguardando_aceite: "Aguardando solicitante",
  aguardando_aprovacao: "Aguardando aprovação",
  aprovada: "Aprovada",
  reprovada: "Reprovada",
  reservada: "Reservada",
  finalizada: "Finalizada",
  cancelada: "Cancelada",
};
const ROTULO_STATUS_OUTROS: Partial<Record<StatusViagem, string>> = { em_cotacao: "Em atendimento", finalizada: "Concluída" };
export function rotuloStatusViagem(status: string, tipo?: string): string {
  if (tipo === "outros") return ROTULO_STATUS_OUTROS[status as StatusViagem] ?? STATUS_ROTULO[status as StatusViagem] ?? status;
  return STATUS_ROTULO[status as StatusViagem] ?? status;
}
export const FINALIDADE_ROTULO: Record<Finalidade, string> = {
  projeto: "Projeto / consultoria",
  comercial: "Visita comercial",
  interna: "Interna",
  treinamento: "Treinamento",
  outro: "Outro",
};

export const STATUS_TERMINAIS: readonly StatusViagem[] = ["reprovada", "finalizada", "cancelada"];

// Papéis fixos que enxergam o módulo INTEIRO (só admin). Líder de departamento entra além disto,
// por DepartamentoGestor (dinâmico, liberado em 05/10/2026): o router (exigirAdminOuGestor), o
// RequireGestorOuAdmin e o `gestorOuAdmin` do menu no frontend espelham essa mesma regra.
export const PAPEIS_MODULO_VIAGEM = ["admin"] as const;

export const PAPEIS_ATENDIMENTO = ["admin", "administrativo"] as const;

export function ehTerminal(status: string): boolean {
  return (STATUS_TERMINAIS as readonly string[]).includes(status);
}

// ---------- CPF ----------

export function soDigitos(valor: unknown): string {
  return typeof valor === "string" ? valor.replace(/\D/g, "") : "";
}

// Dígito verificador do CPF; recusa sequências repetidas (111.111.111-11 passa na conta, mas
// não é um CPF válido).
export function validarCpf(valor: unknown): boolean {
  const cpf = soDigitos(valor);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const digito = (base: string, pesoInicial: number) => {
    let soma = 0;
    for (let i = 0; i < base.length; i++) soma += Number(base[i]) * (pesoInicial - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(cpf.slice(0, 9), 10) === Number(cpf[9]) && digito(cpf.slice(0, 10), 11) === Number(cpf[10]);
}

// Quem não é o solicitante nem do atendimento (ex.: o gestor que aprova) vê só o miolo.
export function mascararCpf(cpf: string): string {
  const d = soDigitos(cpf);
  if (d === "") return "";
  if (d.length !== 11) return "***";
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
}

// ---------- Permissões ----------

export interface ContextoViagem {
  userId: number;
  role: string;
  contexto: ContextoConsultor;
}

export interface ViagemPermissao {
  solicitanteId: number | null;
  aprovacaoCodemp: number | null;
  aprovacaoDepexe: number | null;
  // Só pra quem checa a visão do viajante (ver ehViajanteVisivel); sem eles, o viajante não enxerga.
  status?: string;
  tipo?: string;
  viajantes?: { userId: number | null }[];
}

// O viajante só enxerga a viagem quando ela já está de pé: reservada (pode embarcar) ou finalizada
// (histórico). Antes disso é cotação/aprovação, assunto de quem pede e de quem decide.
export const STATUS_VISIVEL_AO_VIAJANTE: readonly StatusViagem[] = ["reservada", "finalizada"];

// Quem recebe o item ("para quem") de um pedido "Outros" acompanha desde a abertura (só leitura); só some se
// o pedido for cancelado. Viagem segue a regra acima.
export function visivelAoViajante(tipo: string | undefined, status: string): boolean {
  return tipo === "outros" ? status !== "cancelada" : (STATUS_VISIVEL_AO_VIAJANTE as readonly string[]).includes(status);
}

// Recorte Prisma das solicitações em que este usuário (com login no CaxHub) é viajante/"para quem" e que já
// são visíveis a ele.
export function whereViajanteVisivel(userId: number): Prisma.SolicitacaoViagemWhereInput {
  return {
    viajantes: { some: { userId } },
    OR: [
      { tipo: { not: "outros" }, status: { in: [...STATUS_VISIVEL_AO_VIAJANTE] } },
      { tipo: "outros", status: { not: "cancelada" } },
    ],
  };
}

export async function temViagemComoViajante(userId: number): Promise<boolean> {
  return (await prisma.solicitacaoViagem.count({ where: whereViajanteVisivel(userId) })) > 0;
}

export function ehAtendimento(role: string): boolean {
  return (PAPEIS_ATENDIMENTO as readonly string[]).includes(role);
}

// Gestor do departamento gravado no snapshot da solicitação (Consultor.depexe do solicitante
// na criação) — trocar o gestor no Senior muda o aprovador sozinho, sem migrar dado.
export function ehGestorDoSnapshot(ctx: ContextoViagem, v: ViagemPermissao): boolean {
  return v.aprovacaoDepexe != null && ctx.contexto.departamentosGerenciados.includes(v.aprovacaoDepexe);
}

export function ehGestorDeAlgumaArea(ctx: ContextoViagem): boolean {
  return ctx.contexto.departamentosGerenciados.length > 0;
}

export function ehSolicitante(ctx: ContextoViagem, v: ViagemPermissao): boolean {
  return v.solicitanteId != null && v.solicitanteId === ctx.userId;
}

export function ehViajanteVisivel(ctx: ContextoViagem, v: ViagemPermissao): boolean {
  return (
    v.status != null &&
    visivelAoViajante(v.tipo, v.status) &&
    (v.viajantes ?? []).some((p) => p.userId === ctx.userId)
  );
}

export function podeVerViagem(ctx: ContextoViagem, v: ViagemPermissao): boolean {
  return ehSolicitante(ctx, v) || ehAtendimento(ctx.role) || ehGestorDoSnapshot(ctx, v) || ehViajanteVisivel(ctx, v);
}

export function podeAtenderViagem(ctx: ContextoViagem): boolean {
  return ehAtendimento(ctx.role);
}

// Admin sempre; o gestor do departamento do snapshot; e quem abriu a solicitação desde que seja gestor de alguma
// área (decisão de 08/12/2026: o gestor decide também o próprio pedido — antes ninguém aprovava o próprio).
// Sem gestor cadastrado no departamento, só o admin (ou o solicitante-gestor) decide.
export function podeAprovarViagem(ctx: ContextoViagem, v: ViagemPermissao): boolean {
  if (ctx.role === "admin") return true;
  if (ehSolicitante(ctx, v) && ehGestorDeAlgumaArea(ctx)) return true;
  return ehGestorDoSnapshot(ctx, v);
}

// Só o admin CPF completo + atendimento + o próprio solicitante; gestor vê mascarado.
export function podeVerCpfCompleto(ctx: ContextoViagem, v: ViagemPermissao): boolean {
  return ehSolicitante(ctx, v) || ehAtendimento(ctx.role);
}

// Departamento cujo gestor aprova: o do consultor vinculado ao usuário (por vínculo
// explícito, senão pelo e-mail — o mesmo casamento que resolverContextoConsultor usa).
export async function resolverAprovador(userId: number): Promise<{ codemp: number; depexe: number } | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, consultorCodemp: true, consultorCodusu: true } });
  if (!user) return null;
  const consultor =
    user.consultorCodemp != null && user.consultorCodusu != null
      ? await prisma.consultor.findUnique({ where: { codemp_codusu: { codemp: user.consultorCodemp, codusu: user.consultorCodusu } } })
      : await prisma.consultor.findFirst({ where: { email: { equals: user.email, mode: "insensitive" } } });
  if (!consultor || consultor.depexe == null) return null;
  return { codemp: consultor.codemp, depexe: consultor.depexe };
}

export interface AprovadorPendente {
  id: number;
  nome: string;
  papel: "gestor" | "admin";
}

// Quem pode decidir uma solicitação aguardando aprovação — o mesmo conjunto de podeAprovarViagem:
// gestores do departamento do snapshot + o solicitante, se for gestor de alguma área + admins.
export async function listarAprovadoresPendentes(
  aprovacao: { codemp: number | null; depexe: number | null },
  solicitanteId: number | null
): Promise<AprovadorPendente[]> {
  const aprovadores = new Map<number, AprovadorPendente>();

  if (aprovacao.codemp != null && aprovacao.depexe != null) {
    const gestores = await prisma.departamentoGestor.findMany({ where: { codemp: aprovacao.codemp, depexe: aprovacao.depexe } });
    const consultores =
      gestores.length > 0
        ? await prisma.consultor.findMany({ where: { codemp: aprovacao.codemp, codusu: { in: gestores.map((g) => Number(g.usuges)) } } })
        : [];
    const emails = consultores.map((c) => c.email).filter((e): e is string => !!e);
    if (emails.length > 0) {
      const usuarios = await prisma.user.findMany({
        where: { email: { in: emails, mode: "insensitive" }, status: { not: "inativo" } },
        select: { id: true, nome: true },
      });
      for (const u of usuarios) aprovadores.set(u.id, { id: u.id, nome: u.nome, papel: "gestor" });
    }
  }

  // Solicitante gestor de outra área (não a do snapshot) também decide o próprio pedido.
  if (solicitanteId != null && !aprovadores.has(solicitanteId)) {
    const sol = await prisma.user.findFirst({ where: { id: solicitanteId, status: { not: "inativo" } }, select: { id: true, nome: true, email: true } });
    if (sol && (await resolverContextoConsultor(sol.email)).departamentosGerenciados.length > 0) {
      aprovadores.set(sol.id, { id: sol.id, nome: sol.nome, papel: "gestor" });
    }
  }

  const admins = await prisma.user.findMany({
    where: { role: { name: "admin" }, status: { not: "inativo" } },
    select: { id: true, nome: true },
    orderBy: { nome: "asc" },
  });
  for (const u of admins) if (!aprovadores.has(u.id)) aprovadores.set(u.id, { id: u.id, nome: u.nome, papel: "admin" });

  // Gestores primeiro, depois admins; cada grupo em ordem alfabética.
  return [...aprovadores.values()].sort((a, b) => (a.papel === b.papel ? a.nome.localeCompare(b.nome, "pt-BR") : a.papel === "gestor" ? -1 : 1));
}

// ---------- Transições de status ----------

export const TRANSICOES: Record<string, readonly StatusViagem[]> = {
  assumir: ["solicitada"],
  enviar_aceite: ["em_cotacao"],
  responder_aceite: ["aguardando_aceite"],
  enviar_aprovacao: ["em_cotacao"],
  decidir: ["aguardando_aprovacao"],
  reservar: ["aprovada"],
  finalizar: ["reservada"],
  // "Outros": o atendimento assume (status em_cotacao, rotulado "Em atendimento") e conclui direto.
  concluir: ["em_cotacao"],
};

export function podeTransicionar(acao: keyof typeof TRANSICOES, status: string): boolean {
  return (TRANSICOES[acao] as readonly string[]).includes(status);
}

// ---------- Validação de payload ----------

export interface ViajanteEntrada {
  userId?: number | null;
  nome: string;
  cpf: string;
}

export interface ItemEntrada {
  tipo: TipoItem;
  viajantes: number[]; // índices em `viajantes`
  cidade?: string | null;
  origem?: string | null;
  destino?: string | null;
  dataInicio?: string | null;
  dataFim?: string | null;
  horaInicio?: string | null;
  horaFim?: string | null;
  tipoAcomodacao?: string | null;
  hotelPreferencia?: string | null;
  necessidades?: string | null;
  flexibilidadeHorario?: string | null;
  bagagem?: string | null;
  companhiaPreferencia?: string | null;
  localRetirada?: string | null;
  localDevolucao?: string | null;
  categoriaVeiculo?: string | null;
  observacoes?: string | null;
  descricao?: string | null;
  quantidade?: number | null;
}

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

export function ehDataIso(v: unknown): v is string {
  return typeof v === "string" && RE_DATA.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && Number(v.slice(0, 4)) >= 2000;
}

const preenchido = (v: unknown) => typeof v === "string" && v.trim().length > 0;

// Devolve a primeira mensagem de erro, ou null se o item está coerente com o tipo.
export function validarItem(item: ItemEntrada, nViajantes: number, indice: number): string | null {
  const rot = `Item ${indice + 1}`;
  if (!(TIPOS_ITEM as readonly string[]).includes(item.tipo)) return `${rot}: tipo inválido`;
  if (!Array.isArray(item.viajantes) || item.viajantes.length === 0) return `${rot}: informe ao menos um viajante`;
  if (item.viajantes.some((i) => !Number.isInteger(i) || i < 0 || i >= nViajantes)) return `${rot}: viajante inválido`;
  if (new Set(item.viajantes).size !== item.viajantes.length) return `${rot}: viajante repetido`;
  if (item.dataInicio != null && item.dataInicio !== "" && !ehDataIso(item.dataInicio)) return `${rot}: data inicial inválida`;
  if (item.dataFim != null && item.dataFim !== "" && !ehDataIso(item.dataFim)) return `${rot}: data final inválida`;
  if (item.dataInicio && item.dataFim && item.dataFim < item.dataInicio) return `${rot}: a data final é anterior à inicial`;
  for (const h of [item.horaInicio, item.horaFim]) {
    if (h && !RE_HORA.test(h)) return `${rot}: horário inválido (use HH:MM)`;
  }

  if (item.tipo === "hospedagem") {
    if (!preenchido(item.cidade)) return `${rot}: informe a cidade da hospedagem`;
    if (!item.dataInicio || !item.dataFim) return `${rot}: informe check-in e check-out`;
    if (item.tipoAcomodacao && !["individual", "compartilhado"].includes(item.tipoAcomodacao)) return `${rot}: tipo de acomodação inválido`;
  } else if (item.tipo === "aereo") {
    if (!preenchido(item.origem) || !preenchido(item.destino)) return `${rot}: informe origem e destino`;
    if (!item.dataInicio) return `${rot}: informe a data de ida`;
    if (item.viajantes.length < 1) return `${rot}: informe ao menos um passageiro`;
  } else if (item.tipo === "outro") {
    if (!preenchido(item.descricao)) return `${rot}: descreva o que você precisa`;
    const q = item.quantidade ?? 1;
    if (!Number.isInteger(q) || q < 1 || q > 9999) return `${rot}: quantidade inválida (de 1 a 9999)`;
  } else {
    if (item.viajantes.length !== 1) return `${rot}: o carro tem um único responsável pela reserva`;
    if (!preenchido(item.localRetirada) || !preenchido(item.localDevolucao)) return `${rot}: informe retirada e devolução`;
    if (!item.dataInicio || !item.dataFim) return `${rot}: informe as datas de retirada e devolução`;
  }
  return null;
}

// Vínculo por finalidade: projeto → proposta obrigatória (o cliente vem dela); comercial →
// cliente obrigatório, proposta opcional; demais → tudo opcional. Devolve os valores
// normalizados a gravar, ou `erro`.
export async function resolverVinculo(
  finalidade: Finalidade,
  entrada: { codcli?: unknown; codemp?: unknown; codpro?: unknown }
): Promise<{ codcli: number | null; codemp: number | null; codpro: number | null; erro?: string }> {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const codcli = num(entrada.codcli);
  const codemp = num(entrada.codemp);
  const codpro = num(entrada.codpro);
  const vazio = { codcli: null, codemp: null, codpro: null };

  if ([codcli, codemp, codpro].some((v) => v !== null && !Number.isFinite(v))) return { ...vazio, erro: "Cliente/proposta inválidos" };
  if ((codemp === null) !== (codpro === null)) return { ...vazio, erro: "Informe empresa e proposta juntas" };

  if (codemp !== null && codpro !== null) {
    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } }, select: { codcli: true } });
    if (!proposta) return { ...vazio, erro: "Proposta não encontrada" };
    return { codcli: proposta.codcli, codemp, codpro };
  }

  if (finalidade === "projeto") return { ...vazio, erro: "Para viagem de projeto, informe a proposta" };
  if (codcli !== null) {
    const cliente = await prisma.cliente.findUnique({ where: { codcli }, select: { codcli: true } });
    if (!cliente) return { ...vazio, erro: "Cliente não encontrado" };
    return { codcli, codemp: null, codpro: null };
  }
  if (finalidade === "comercial") return { ...vazio, erro: "Para visita comercial, informe o cliente" };
  return { ...vazio };
}
