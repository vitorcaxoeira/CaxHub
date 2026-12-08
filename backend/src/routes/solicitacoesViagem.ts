import { Router, Response, NextFunction } from "express";
import { Prisma } from "@prisma/client";
import multer from "multer";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { requireAuth, AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { casoSql, col, registrarListaConsultavel } from "./listaConsultavel";
import { extrasDaConsulta } from "../consultas/camposRelacionados";
import { FONTES_SOLICITACOES_VIAGEM } from "../domain/fontesDeCampos";
import { ErroEntradaConsulta } from "../consultas/consultaColunas";
import { VIAGEM_DIR } from "../config/uploads";
import { resolverContextoConsultor } from "../domain/contextoProjeto";
import { criarEventoAuditoria, diffCampos, paraDiff } from "../audit/registrarEvento";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA, EventoAuditoriaTipo } from "../audit/taxonomia";
import { entidadeIdSolicitacaoViagem } from "../audit/identidadeEntidade";
import { criarNotificacao, notificarAprovadoresViagem, notificarAtendimentoViagem } from "../domain/notificacoes";
import {
  ContextoViagem,
  FINALIDADES,
  FINALIDADE_ROTULO,
  rotuloStatusViagem,
  PAPEIS_MODULO_VIAGEM,
  Finalidade,
  ItemEntrada,
  STATUS_VIAGEM,
  STATUS_VISIVEL_AO_VIAJANTE,
  ViajanteEntrada,
  TipoSolicitacao,
  ViagemPermissao,
  ehAtendimento,
  ehDataIso,
  ehSolicitante,
  ehTerminal,
  mascararCpf,
  listarAprovadoresPendentes,
  podeAprovarViagem,
  podeAtenderViagem,
  podeTransicionar,
  podeVerCpfCompleto,
  podeVerViagem,
  resolverAprovador,
  resolverVinculo,
  soDigitos,
  temViagemComoViajante,
  tipoDosItens,
  validarCpf,
  validarItem,
  whereViajanteVisivel,
} from "../domain/solicitacoesViagem";

// Módulo Gestão de Solicitações — Solicitações de Viagem (hospedagem, passagem aérea, carro).
// Dado 100% do CaxHub, sem integração com o Senior. Todos os papéis abrem pedido; atendimento
// (administrativo + admin) cota e reserva; o gestor do departamento do solicitante aprova
// (snapshot gravado na criação — ver resolverAprovador). Permissão decidida por handler, como
// nos demais routers de solicitação; o frontend só esconde o que o backend recusaria.
export const solicitacoesViagemRouter = Router();
// Entrada no módulo: admin ou líder de departamento (gestor em DepartamentoGestor — dinâmico, não
// dá pra expressar com requireRole). Em sincronia com o menu e o RequireGestorOuAdmin do frontend.
//
// Exceção SÓ LEITURA: quem viaja numa solicitação reservada/finalizada (ver ehViajanteVisivel) entra
// pra consultar a própria viagem — lista "minhas" (e seus GETs auxiliares), detalhe, download de anexo e o apoio de clientes
// do filtro. Qualquer outro método ou rota continua 403. Em sincronia com o menu (`souViajante`) e
// o RequireGestorOuAdmin (`permitirViajante`) no frontend.
// Os GETs auxiliares da lista (KPIs, rodapé, funil e catálogo de campos) usam o mesmo recorte da lista "minhas".
const LEITURA_VIAJANTE = [/^\/$/, /^\/(kpis|resumo|valores|campos)$/, /^\/\d+$/, /^\/\d+\/anexos\/\d+\/download$/, /^\/apoio\/clientes$/];
// Requisições liberadas só pela exceção do viajante: contextoDoUsuario rebaixa o papel delas, pra que
// nem um papel de atendimento (administrativo) dê a ele mais do que a visão de viajante.
const soViajante = new WeakSet<object>();

async function exigirAdminOuGestor(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if ((PAPEIS_MODULO_VIAGEM as readonly string[]).includes(req.user!.role)) return next();
    const user = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { email: true } });
    const contexto = user ? await resolverContextoConsultor(user.email) : null;
    if (contexto && contexto.departamentosGerenciados.length > 0) return next();
    if (req.method === "GET" && LEITURA_VIAJANTE.some((re) => re.test(req.path)) && (await temViagemComoViajante(req.user!.userId))) {
      soViajante.add(req);
      return next();
    }
    res.status(403).json({ error: "Sem permissão para acessar este recurso" });
  } catch (error) {
    handleError(res, error, "acesso");
  }
}

solicitacoesViagemRouter.use(requireAuth, exigirAdminOuGestor);

// ---------- infraestrutura ----------

const MIMES_PERMITIDOS = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
  "message/rfc822",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(VIAGEM_DIR, { recursive: true });
      cb(null, VIAGEM_DIR);
    },
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (MIMES_PERMITIDOS.has(file.mimetype)) cb(null, true);
    else cb(new Error("Tipo de arquivo não permitido (use PDF, imagem, Word, Excel, TXT ou e-mail)"));
  },
});

function handleError(res: Response, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[solicitacoes-viagem:${label}]`, message);
  res.status(500).json({ error: message });
}

interface Ctx extends ContextoViagem {
  nome: string;
}

async function contextoDoUsuario(req: AuthenticatedRequest): Promise<Ctx | null> {
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return null;
  const contexto = await resolverContextoConsultor(user.email);
  return { userId: user.id, role: soViajante.has(req) ? "viajante" : req.user!.role, contexto, nome: user.nome };
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));
const txt = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};
const dia = (v: string | null | undefined): Date | null => (v ? new Date(`${v}T00:00:00.000Z`) : null);
const dec = (v: Prisma.Decimal | null | undefined): number | null => (v == null ? null : Number(v));
const isoDia = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const diaMes = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const formatarPeriodoCurto = (ini: Date, fim: Date) => (ini.getTime() === fim.getTime() ? diaMes(ini) : `${diaMes(ini)} a ${diaMes(fim)}`);

function idDaRota(req: AuthenticatedRequest, chave = "id"): number | null {
  const n = Number(req.params[chave]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const INCLUDE_DETALHE = {
  solicitante: { select: { id: true, nome: true } },
  atendimento: { select: { id: true, nome: true } },
  aprovador: { select: { id: true, nome: true } },
  cliente: { select: { codcli: true, nomcli: true, apecli: true } },
  viajantes: { orderBy: { id: "asc" as const } },
  itens: { orderBy: [{ ordem: "asc" as const }, { id: "asc" as const }], include: { viajantes: true } },
  cotacoes: { orderBy: { id: "asc" as const }, include: { criadoPor: { select: { nome: true } } } },
  anexos: { orderBy: { id: "asc" as const }, include: { user: { select: { nome: true } } } },
} satisfies Prisma.SolicitacaoViagemInclude;

type ViagemDetalhe = Prisma.SolicitacaoViagemGetPayload<{ include: typeof INCLUDE_DETALHE }>;

async function carregar(id: number): Promise<ViagemDetalhe | null> {
  return prisma.solicitacaoViagem.findUnique({ where: { id }, include: INCLUDE_DETALHE });
}

function rotuloProposta(v: { codemp: number | null; codpro: number | null }): string | null {
  return v.codpro != null ? `Proposta ${v.codpro}` : null;
}

// Até a aprovação o solicitante ainda pode desistir; depois disso quem cancela é o atendimento.
// Avisa quem viaja (usuários do CaxHub; externos não têm login). Pula o solicitante, que já recebe o
// aviso dele, e quem executou a ação. `link: false` grava sem destino — cancelada não é visível ao
// viajante, então o clique no sino levaria a um 403.
async function avisarViajantes(v: ViagemDetalhe, ctx: Ctx, tipo: string, mensagem: string, link: boolean): Promise<void> {
  const ids = new Set<number>();
  for (const p of v.viajantes) if (p.userId != null) ids.add(p.userId);
  if (v.solicitanteId != null) ids.delete(v.solicitanteId);
  ids.delete(ctx.userId);
  for (const id of ids) await criarNotificacao(id, tipo, mensagem, undefined, link ? v.id : undefined);
}

const STATUS_CANCELAVEL_PELO_SOLICITANTE = ["solicitada", "em_cotacao", "aguardando_aceite", "aguardando_aprovacao"];

// "viagem #5 (São Paulo)" ou "pedido #5 (Teclado ABNT2 ×1 +1)" — pra mensagens de notificação.
function resumoItensOutros(itens: { descricao: string | null; quantidade: number | null }[]): string {
  const [primeiro, ...resto] = itens;
  if (!primeiro) return "sem itens";
  return `${primeiro.descricao ?? "item"} ×${primeiro.quantidade ?? 1}${resto.length ? ` +${resto.length}` : ""}`;
}
function descreverPedido(v: { id: number; tipo: string; cidadesDestino: string; itens: { descricao: string | null; quantidade: number | null }[] }): string {
  return v.tipo === "outros" ? `pedido #${v.id} (${resumoItensOutros(v.itens)})` : `viagem #${v.id} (${v.cidadesDestino})`;
}
const MSG_SO_VIAGEM = "Não se aplica a solicitações do tipo Outros";

function somaSelecionadas(v: ViagemDetalhe): number {
  return v.cotacoes.filter((c) => c.selecionada).reduce((acc, c) => acc + Number(c.valor), 0);
}

function somaReservado(v: ViagemDetalhe): number {
  return v.itens.reduce((acc, i) => acc + (i.valorReservado ? Number(i.valorReservado) : 0), 0);
}

// Tudo que o detalhe precisa, já com as permissões calculadas pra este usuário — o frontend
// decide só o que MOSTRAR; quem recusa de verdade continua sendo cada handler.
async function serializar(v: ViagemDetalhe, ctx: Ctx) {
  const perm: ViagemPermissao = v;
  // Quem pode decidir, só enquanto a solicitação espera aprovação (nos demais status não há decisão pendente).
  const aprovadoresPendentes =
    v.status === "aguardando_aprovacao" ? await listarAprovadoresPendentes({ codemp: v.aprovacaoCodemp, depexe: v.aprovacaoDepexe }, v.solicitanteId) : [];
  const atende = podeAtenderViagem(ctx);
  const cpfCompleto = podeVerCpfCompleto(ctx, perm);
  const terminal = ehTerminal(v.status);
  const souSolicitante = ehSolicitante(ctx, perm);
  const editavel = !terminal && ((souSolicitante && v.status === "solicitada") || (atende && v.status !== "aguardando_aprovacao" && v.status !== "aguardando_aceite"));
  // "Outros" não tem cotação, aceite, aprovação nem reserva: o atendimento assume e conclui.
  const viagem = v.tipo !== "outros";

  return {
    id: v.id,
    tipo: v.tipo,
    status: v.status,
    finalidade: v.finalidade,
    motivo: v.motivo,
    solicitante: v.solicitante,
    atendimento: v.atendimento,
    aprovador: v.aprovador,
    aprovadoresPendentes,
    cliente: v.cliente,
    codcli: v.codcli,
    codemp: v.codemp,
    codpro: v.codpro,
    propostaRotulo: rotuloProposta(v),
    qtdPessoas: v.qtdPessoas,
    dataInicio: isoDia(v.dataInicio),
    dataFim: isoDia(v.dataFim),
    cidadesDestino: v.cidadesDestino,
    roteiroObservacao: v.roteiroObservacao,
    observacoes: v.observacoes,
    precisaHospedagem: v.precisaHospedagem,
    precisaAereo: v.precisaAereo,
    precisaCarro: v.precisaCarro,
    valorAprovado: dec(v.valorAprovado),
    valorProposto: somaSelecionadas(v),
    valorReservado: somaReservado(v),
    aprovadoEm: v.aprovadoEm,
    observacaoDecisao: v.observacaoDecisao,
    aceiteDecisao: v.aceiteDecisao,
    aceiteObservacao: v.aceiteObservacao,
    aceiteEm: v.aceiteEm,
    motivoCancelamento: v.motivoCancelamento,
    criadoEm: v.criadoEm,
    atualizadoEm: v.atualizadoEm,
    viajantes: v.viajantes.map((p) => ({
      id: p.id,
      userId: p.userId,
      nome: p.nome,
      cpf: cpfCompleto || (p.userId != null && p.userId === ctx.userId) ? p.cpf : mascararCpf(p.cpf),
    })),
    itens: v.itens.map((i) => ({
      id: i.id,
      tipo: i.tipo,
      ordem: i.ordem,
      viajantes: i.viajantes.map((x) => x.viajanteId),
      cidade: i.cidade,
      origem: i.origem,
      destino: i.destino,
      dataInicio: isoDia(i.dataInicio),
      dataFim: isoDia(i.dataFim),
      horaInicio: i.horaInicio,
      horaFim: i.horaFim,
      tipoAcomodacao: i.tipoAcomodacao,
      hotelPreferencia: i.hotelPreferencia,
      necessidades: i.necessidades,
      flexibilidadeHorario: i.flexibilidadeHorario,
      bagagem: i.bagagem,
      companhiaPreferencia: i.companhiaPreferencia,
      localRetirada: i.localRetirada,
      localDevolucao: i.localDevolucao,
      categoriaVeiculo: i.categoriaVeiculo,
      observacoes: i.observacoes,
      descricao: i.descricao,
      quantidade: i.quantidade,
      fornecedor: i.fornecedor,
      localizador: i.localizador,
      valorReservado: dec(i.valorReservado),
      reservadoEm: i.reservadoEm,
    })),
    cotacoes: v.cotacoes.map((c) => ({
      id: c.id,
      itemId: c.itemId,
      fornecedor: c.fornecedor,
      descricao: c.descricao,
      valor: Number(c.valor),
      validadeAte: isoDia(c.validadeAte),
      selecionada: c.selecionada,
      autorNome: c.criadoPor?.nome ?? null,
      criadoEm: c.criadoEm,
    })),
    anexos: v.anexos.map((a) => ({
      id: a.id,
      itemId: a.itemId,
      cotacaoId: a.cotacaoId,
      categoria: a.categoria,
      nomeArquivo: a.nomeArquivo,
      tamanhoBytes: a.tamanhoBytes,
      autorNome: a.user?.nome ?? "Usuário removido",
      criadoEm: a.criadoEm,
    })),
    pode: {
      editar: editavel,
      assumir: atende && podeTransicionar("assumir", v.status),
      cotar: viagem && atende && v.status === "em_cotacao",
      // Só faz sentido mandar pro solicitante quando existe um e não é quem está enviando.
      enviarAceite: viagem && atende && podeTransicionar("enviar_aceite", v.status) && v.solicitanteId != null && v.solicitanteId !== ctx.userId,
      responderAceite: viagem && souSolicitante && podeTransicionar("responder_aceite", v.status),
      enviarAprovacao: viagem && atende && podeTransicionar("enviar_aprovacao", v.status),
      decidir: viagem && podeTransicionar("decidir", v.status) && podeAprovarViagem(ctx, perm),
      reservar: viagem && atende && (v.status === "aprovada" || v.status === "reservada"),
      finalizar: viagem && atende && podeTransicionar("finalizar", v.status),
      concluir: !viagem && atende && podeTransicionar("concluir", v.status),
      cancelar: !terminal && (atende || (souSolicitante && STATUS_CANCELAVEL_PELO_SOLICITANTE.includes(v.status))),
      anexar: !!(atende || souSolicitante),
    },
  };
}

// Uma linha por evento de auditoria, dentro da transação da escrita.
function auditar(
  tx: Prisma.TransactionClient,
  req: AuthenticatedRequest,
  v: { id: number; codemp: number | null; codpro: number | null; tipo?: string },
  eventoTipo: EventoAuditoriaTipo,
  extra: { alteracoes?: ReturnType<typeof diffCampos>["alteracoes"]; metadata?: Record<string, unknown> } = {}
) {
  return criarEventoAuditoria(
    {
      origem: "tela",
      usuarioId: req.user!.userId,
      codemp: v.codemp,
      codpro: v.codpro,
      entidadeTipo: ENTIDADES_AUDITORIA.SOLICITACAO_VIAGEM,
      entidadeId: entidadeIdSolicitacaoViagem(v.id),
      entidadeRotulo: `${v.tipo === "outros" ? "Pedido" : "Viagem"} #${v.id}`,
      eventoTipo,
      alteracoes: extra.alteracoes ?? null,
      metadata: extra.metadata ?? null,
      correlationId: req.correlationId!,
    },
    tx
  );
}

// Campos do cabeçalho auditados no PUT. CPF NUNCA entra aqui.
const CAMPOS_CABECALHO: Record<string, string> = {
  finalidade: "Finalidade",
  motivo: "Motivo",
  codcli: "Cliente",
  codpro: "Proposta",
  dataInicio: "Início",
  dataFim: "Término",
  cidadesDestino: "Destinos",
  observacoes: "Observações",
  roteiroObservacao: "Observação do roteiro",
};

// ---------- validação de entrada (criação/edição) ----------

interface EntradaViagem {
  tipo: TipoSolicitacao;
  finalidade: Finalidade;
  motivo: string;
  dataInicio: string;
  dataFim: string;
  cidadesDestino: string;
  observacoes: string | null;
  roteiroObservacao: string | null;
  viajantes: (ViajanteEntrada & { id?: number })[];
  itens: (ItemEntrada & { id?: number })[];
  vinculo: { codcli: number | null; codemp: number | null; codpro: number | null };
}

async function validarEntrada(body: Record<string, unknown>): Promise<{ erro: string } | { dados: EntradaViagem }> {
  const finalidade = body.finalidade as Finalidade;
  if (!(FINALIDADES as readonly string[]).includes(finalidade)) return { erro: "Finalidade inválida" };

  // O tipo vem dos serviços marcados: "outro" (material/equipamento) nunca se mistura com viagem.
  const brutosItens = Array.isArray(body.itens) ? (body.itens as Record<string, unknown>[]) : [];
  const deduzido = tipoDosItens(brutosItens.map((b) => String(b.tipo)));
  if ("erro" in deduzido) return { erro: deduzido.erro };
  const tipo = deduzido.tipo;
  const pedido = tipo === "outros";

  const motivo = txt(body.motivo, 1000);
  if (!motivo) return { erro: pedido ? "Informe a justificativa do pedido" : "Informe o motivo da viagem" };
  // Pedido "Outros" não tem destino nem período: só o prazo ("necessário até"), guardado em dataFim; o
  // dataInicio acompanha pra o intervalo ficar coerente (a data de abertura é o criadoEm).
  const cidadesDestino = pedido ? "" : txt(body.cidadesDestino, 500);
  if (cidadesDestino === null) return { erro: "Informe a(s) cidade(s) de destino" };
  if (pedido) {
    if (!ehDataIso(body.dataFim)) return { erro: "Informe até quando você precisa" };
    body.dataInicio = body.dataFim;
  }
  if (!ehDataIso(body.dataInicio) || !ehDataIso(body.dataFim)) return { erro: "Informe o período da viagem" };
  if (body.dataFim < body.dataInicio) return { erro: "O término da viagem é anterior ao início" };

  const brutosViajantes = Array.isArray(body.viajantes) ? (body.viajantes as Record<string, unknown>[]) : [];
  if (brutosViajantes.length === 0) return { erro: pedido ? "Informe para quem é o pedido" : "Informe ao menos um viajante" };
  const viajantes: EntradaViagem["viajantes"] = [];
  for (const [i, b] of brutosViajantes.entries()) {
    const nome = txt(b.nome, 150);
    if (!nome) return { erro: `Viajante ${i + 1}: informe o nome completo` };
    // CPF é opcional (pode não estar à mão na hora do pedido); se veio preenchido, tem que ser válido.
    if (soDigitos(b.cpf) !== "" && !validarCpf(b.cpf)) return { erro: `Viajante ${i + 1}: CPF inválido` };
    const userId = num(b.userId);
    viajantes.push({ id: num(b.id) ?? undefined, userId, nome, cpf: soDigitos(b.cpf) });
  }

  if (brutosItens.length === 0) return { erro: "Informe ao menos um serviço (hospedagem, passagem, carro ou outros)" };
  const itens: EntradaViagem["itens"] = [];
  for (const [i, b] of brutosItens.entries()) {
    const item: ItemEntrada & { id?: number } = {
      id: num(b.id) ?? undefined,
      tipo: b.tipo as ItemEntrada["tipo"],
      viajantes: Array.isArray(b.viajantes) ? (b.viajantes as unknown[]).map(Number) : [],
      cidade: txt(b.cidade, 150),
      origem: txt(b.origem, 150),
      destino: txt(b.destino, 150),
      dataInicio: typeof b.dataInicio === "string" && b.dataInicio ? b.dataInicio : null,
      dataFim: typeof b.dataFim === "string" && b.dataFim ? b.dataFim : null,
      horaInicio: txt(b.horaInicio, 5),
      horaFim: txt(b.horaFim, 5),
      tipoAcomodacao: txt(b.tipoAcomodacao, 15),
      hotelPreferencia: txt(b.hotelPreferencia, 200),
      necessidades: txt(b.necessidades, 500),
      flexibilidadeHorario: txt(b.flexibilidadeHorario, 200),
      bagagem: txt(b.bagagem, 200),
      companhiaPreferencia: txt(b.companhiaPreferencia, 100),
      localRetirada: txt(b.localRetirada, 200),
      localDevolucao: txt(b.localDevolucao, 200),
      categoriaVeiculo: txt(b.categoriaVeiculo, 100),
      observacoes: txt(b.observacoes, 1000),
      descricao: txt(b.descricao, 500),
      quantidade: num(b.quantidade),
    };
    const erroItem = validarItem(item, viajantes.length, i);
    if (erroItem) return { erro: erroItem };
    itens.push(item);
  }

  const vinculo = await resolverVinculo(finalidade, body);
  if (vinculo.erro) return { erro: vinculo.erro };

  return {
    dados: {
      tipo,
      finalidade,
      motivo,
      dataInicio: body.dataInicio,
      dataFim: body.dataFim,
      cidadesDestino,
      observacoes: txt(body.observacoes, 20000),
      roteiroObservacao: txt(body.roteiroObservacao, 20000),
      viajantes,
      itens,
      vinculo: { codcli: vinculo.codcli, codemp: vinculo.codemp, codpro: vinculo.codpro },
    },
  };
}

function dadosItem(i: ItemEntrada, ordem: number) {
  return {
    tipo: i.tipo,
    ordem,
    cidade: i.cidade ?? null,
    origem: i.origem ?? null,
    destino: i.destino ?? null,
    dataInicio: dia(i.dataInicio),
    dataFim: dia(i.dataFim),
    horaInicio: i.horaInicio ?? null,
    horaFim: i.horaFim ?? null,
    tipoAcomodacao: i.tipoAcomodacao ?? null,
    hotelPreferencia: i.hotelPreferencia ?? null,
    necessidades: i.necessidades ?? null,
    flexibilidadeHorario: i.flexibilidadeHorario ?? null,
    bagagem: i.bagagem ?? null,
    companhiaPreferencia: i.companhiaPreferencia ?? null,
    localRetirada: i.localRetirada ?? null,
    localDevolucao: i.localDevolucao ?? null,
    categoriaVeiculo: i.categoriaVeiculo ?? null,
    observacoes: i.observacoes ?? null,
    descricao: i.descricao ?? null,
    quantidade: i.tipo === "outro" ? (i.quantidade ?? 1) : null,
  };
}

// Pedido "Outros": o histórico guarda o que foi pedido ("Teclado ×1"), não só o tipo do item. Viagem não usa.
function descricoesOutros(d: EntradaViagem): { descricoes?: string[] } {
  return d.tipo === "outros" ? { descricoes: d.itens.map((i) => `${i.descricao} ×${i.quantidade ?? 1}`) } : {};
}

function flagsDosItens(itens: ItemEntrada[]) {
  return {
    precisaHospedagem: itens.some((i) => i.tipo === "hospedagem"),
    precisaAereo: itens.some((i) => i.tipo === "aereo"),
    precisaCarro: itens.some((i) => i.tipo === "carro"),
  };
}

// ---------- apoio ao formulário (vêm antes de /:id) ----------

solicitacoesViagemRouter.get("/apoio/clientes", async (req: AuthenticatedRequest, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const clientes = await prisma.cliente.findMany({
      where: q
        ? { OR: [{ nomcli: { contains: q, mode: "insensitive" } }, { apecli: { contains: q, mode: "insensitive" } }, ...(/^\d+$/.test(q) ? [{ codcli: Number(q) }] : [])] }
        : {},
      select: { codcli: true, nomcli: true, apecli: true },
      orderBy: { nomcli: "asc" },
      take: 20,
    });
    res.json({ clientes });
  } catch (error) {
    handleError(res, error, "apoio-clientes");
  }
});

// Sem recorte de situação de propósito: uma viagem pode ser pedida pra proposta em qualquer
// fase (o typeahead de outro domínio que herda o recorte dele esconde proposta legítima).
solicitacoesViagemRouter.get("/apoio/propostas", async (req: AuthenticatedRequest, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const codcli = num(req.query.codcli);
    const or: Prisma.PropostaWhereInput[] = [];
    if (q) {
      or.push({ despro: { contains: q, mode: "insensitive" } }, { cliente: { nomcli: { contains: q, mode: "insensitive" } } });
      if (/^\d+$/.test(q)) or.push({ codpro: Number(q) });
    }
    const propostas = await prisma.proposta.findMany({
      where: { ...(codcli ? { codcli } : {}), ...(or.length ? { OR: or } : {}) },
      select: { codemp: true, codpro: true, despro: true, codcli: true, cliente: { select: { nomcli: true, apecli: true } } },
      orderBy: { codpro: "desc" },
      take: 20,
    });
    res.json({
      propostas: propostas.map((p) => ({
        codemp: p.codemp,
        codpro: p.codpro,
        despro: p.despro,
        codcli: p.codcli,
        clienteNome: p.cliente.apecli || p.cliente.nomcli,
      })),
    });
  } catch (error) {
    handleError(res, error, "apoio-propostas");
  }
});

// Usuários ativos, pra escolher quem viaja. O CPF NÃO vem daqui — não está cadastrado no
// usuário; quem pede a viagem digita.
solicitacoesViagemRouter.get("/apoio/usuarios", async (req: AuthenticatedRequest, res) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const usuarios = await prisma.user.findMany({
      where: { status: "ativo", ...(q ? { nome: { contains: q, mode: "insensitive" } } : {}) },
      select: { id: true, nome: true },
      orderBy: { nome: "asc" },
      take: 20,
    });
    res.json({ usuarios });
  } catch (error) {
    handleError(res, error, "apoio-usuarios");
  }
});

// ---------- lista ----------

const lista = (v: unknown): string[] => (typeof v === "string" && v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

// `%`, `_` e `\` do texto digitado valem como letra comum no ILIKE.
const escaparLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const SITUACAO_SQL = Prisma.sql`(CASE WHEN s.tipo = 'outros'
  THEN ${casoSql(Prisma.sql`s.status`, STATUS_VIAGEM, (st) => rotuloStatusViagem(st, "outros"), Prisma.sql`s.status`)}
  ELSE ${casoSql(Prisma.sql`s.status`, STATUS_VIAGEM, (st) => rotuloStatusViagem(st, "viagem"), Prisma.sql`s.status`)} END)`;

// Tudo que a lista e os KPIs têm em comum: o escopo (recorte de permissão, já em SQL) e os filtros do topo, SEM o de status (os KPIs contam
// todos os status do recorte; senão o card do status escolhido zeraria os demais). Os aliases são os de FONTES_SOLICITACOES_VIAGEM.
async function recorteDaLista(req: AuthenticatedRequest): Promise<{ onde: Prisma.Sql; status: string[] }> {
  const ctx = await contextoDoUsuario(req);
  if (!ctx) throw new ErroEntradaConsulta("Usuário não encontrado", 404);

  const escopo = String(req.query.escopo ?? "minhas");
  let doEscopo: Prisma.Sql;
  if (escopo === "atendimento") {
    if (!ehAtendimento(ctx.role)) throw new ErroEntradaConsulta("Sem permissão para o atendimento", 403);
    doEscopo = Prisma.sql`TRUE`;
  } else if (escopo === "aprovacao") {
    if (ctx.role === "admin") doEscopo = Prisma.sql`TRUE`;
    else if (ctx.contexto.departamentosGerenciados.length > 0)
      // Também as que o próprio gestor abriu: ele decide o próprio pedido (podeAprovarViagem).
      doEscopo = Prisma.sql`(s."aprovacaoDepexe" IN (${Prisma.join(ctx.contexto.departamentosGerenciados)}) OR s."solicitanteId" = ${ctx.userId})`;
    else throw new ErroEntradaConsulta("Sem permissão para aprovações", 403);
  } else {
    // O que a pessoa pediu + as viagens em que ela viaja e que já estão reservadas/finalizadas (whereViajanteVisivel, em SQL).
    doEscopo = Prisma.sql`(s."solicitanteId" = ${ctx.userId} OR (
      EXISTS (SELECT 1 FROM solicitacoes_viagem_viajantes vv WHERE vv."solicitacaoId" = s.id AND vv."userId" = ${ctx.userId})
      AND ((s.tipo <> 'outros' AND s.status IN (${Prisma.join([...STATUS_VISIVEL_AO_VIAJANTE])})) OR (s.tipo = 'outros' AND s.status <> 'cancelada'))))`;
  }

  const finalidades = lista(req.query.finalidade).filter((s) => (FINALIDADES as readonly string[]).includes(s));
  const codcli = num(req.query.codcli);
  const q = String(req.query.q ?? "").trim();
  const de = typeof req.query.de === "string" && ehDataIso(req.query.de) ? req.query.de : null;
  const ate = typeof req.query.ate === "string" && ehDataIso(req.query.ate) ? req.query.ate : null;

  const condicoes: Prisma.Sql[] = [doEscopo];
  if (finalidades.length) condicoes.push(Prisma.sql`s.finalidade IN (${Prisma.join(finalidades)})`);
  if (codcli) condicoes.push(Prisma.sql`s.codcli = ${codcli}`);
  // Pedido "Outros" ainda pendente nunca sai da tela por causa do prazo: o filtro de término só esconde o que já acabou.
  if (de) condicoes.push(Prisma.sql`(s."dataFim" >= ${de}::date OR (s.tipo = 'outros' AND s.status NOT IN ('finalizada', 'cancelada')))`);
  if (ate) condicoes.push(Prisma.sql`s."dataInicio" <= ${ate}::date`);
  if (q) {
    const like = `%${escaparLike(q)}%`;
    const ou: Prisma.Sql[] = [
      Prisma.sql`s.motivo ILIKE ${like}`,
      Prisma.sql`s."cidadesDestino" ILIKE ${like}`,
      Prisma.sql`us.nome ILIKE ${like}`,
      Prisma.sql`c.nomcli ILIKE ${like}`,
      Prisma.sql`EXISTS (SELECT 1 FROM solicitacoes_viagem_itens i WHERE i."solicitacaoId" = s.id AND i.descricao ILIKE ${like})`,
    ];
    if (/^#?\d+$/.test(q)) ou.push(Prisma.sql`s.id = ${Number(q.replace("#", ""))}`);
    condicoes.push(Prisma.sql`(${Prisma.join(ou, " OR ")})`);
  }
  return { onde: Prisma.join(condicoes, " AND "), status: lista(req.query.status).filter((s) => (STATUS_VIAGEM as readonly string[]).includes(s)) };
}

// As mesmas junções da lista, para quem precisa das colunas dos usuários e do cliente (busca do topo, campos relacionados).
const JUNCOES_LISTA = Prisma.sql`FROM solicitacoes_viagem s
  LEFT JOIN "User" us ON us.id = s."solicitanteId"
  LEFT JOIN "User" ua ON ua.id = s."responsavelAtendimentoId"
  LEFT JOIN "User" up ON up.id = s."aprovadoPorId"
  LEFT JOIN clientes c ON c.codcli = s.codcli`;

// Lista com filtro e ordem por coluna, resumo no rodapé, colunas calculadas e "Mais campos (tabela e relacionadas)" (registrarListaConsultavel):
// o escopo (recorte de permissão) e os filtros do topo continuam aqui, agora em SQL.
registrarListaConsultavel(
  solicitacoesViagemRouter,
  "/",
  async (reqBruto) => {
    const req = reqBruto as AuthenticatedRequest;
    const { onde, status } = await recorteDaLista(req);
    const extras = extrasDaConsulta(FONTES_SOLICITACOES_VIAGEM, req.query as Record<string, unknown>);
    return {
      fontes: FONTES_SOLICITACOES_VIAGEM,
      interna: Prisma.sql`
        SELECT s.id, s.tipo, s.status, ${SITUACAO_SQL} AS situacao, s.finalidade, s.motivo,
               COALESCE(us.nome, 'Usuário removido') AS "solicitanteNome",
               ua.nome AS "atendimentoNome",
               COALESCE(NULLIF(c.apecli, ''), c.nomcli) AS "clienteNome",
               CASE WHEN s.codpro IS NOT NULL THEN 'Proposta ' || s.codpro END AS "propostaRotulo",
               s."dataInicio", s."dataFim", s."cidadesDestino", s."qtdPessoas",
               s."precisaHospedagem", s."precisaAereo", s."precisaCarro",
               s."valorAprovado"::float8 AS "valorAprovado", s."criadoEm"${extras.selecao}
        ${JUNCOES_LISTA}
        WHERE ${onde}${status.length ? Prisma.sql` AND s.status IN (${Prisma.join(status)})` : Prisma.empty}`,
      colunas: [
        col.inteiro("id", { obrigatoria: true }),
        col.texto("situacao", { obrigatoria: true }),
        col.texto("solicitanteNome", { obrigatoria: true }),
        col.texto("atendimentoNome"),
        col.texto("finalidade", { obrigatoria: true, dominio: FINALIDADES.map((f) => ({ valor: f, rotulo: FINALIDADE_ROTULO[f] })) }),
        col.texto("clienteNome"),
        col.texto("propostaRotulo"),
        col.data("dataInicio"),
        col.data("dataFim"),
        col.texto("cidadesDestino"),
        col.inteiro("qtdPessoas"),
        col.decimal("valorAprovado"),
        col.texto("motivo", { semValores: true }),
        col.data("criadoEm", { obrigatoria: true }),
        ...extras.colunas,
      ],
      totais: ["valorAprovado"],
      ordemPadrao: Prisma.sql`x."id" DESC`,
      pageSizePadrao: 25,
      // Pedido "Outros": o que e quantos (até 3 itens), para a coluna "Destino / itens". Só vale na tela; filtro e ordem usam `cidadesDestino`.
      decorar: async (linhas) => {
        const ids = linhas.filter((l) => l.tipo === "outros").map((l) => Number(l.id));
        const itens = ids.length
          ? await prisma.solicitacaoViagemItem.findMany({
              where: { solicitacaoId: { in: ids } },
              select: { solicitacaoId: true, descricao: true, quantidade: true },
              orderBy: [{ ordem: "asc" }, { id: "asc" }],
            })
          : [];
        return linhas.map((l) => ({
          ...l,
          resumoItens: l.tipo === "outros" ? itens.filter((i) => i.solicitacaoId === Number(l.id)).slice(0, 3).map((i) => ({ descricao: i.descricao, quantidade: i.quantidade })) : [],
        }));
      },
    };
  },
  "solicitacoes-viagem",
);

// Contagem por status do recorte da tela (os cards de status do topo). Mesmo escopo e mesmos filtros da lista, menos o de status.
solicitacoesViagemRouter.get("/kpis", async (req: AuthenticatedRequest, res) => {
  try {
    const { onde } = await recorteDaLista(req);
    const linhas = await prisma.$queryRaw<{ status: string; n: number }[]>(
      Prisma.sql`SELECT s.status, COUNT(*)::int AS n ${JUNCOES_LISTA} WHERE ${onde} GROUP BY s.status`,
    );
    res.json({ kpis: Object.fromEntries(linhas.map((l) => [l.status, l.n])) });
  } catch (error) {
    if (error instanceof ErroEntradaConsulta) return void res.status(error.status).json({ error: error.message });
    handleError(res, error, "kpis");
  }
});

// ---------- detalhe ----------

// Carrega + valida acesso. Devolve `null` depois de já ter respondido (404/403).
async function abrir(req: AuthenticatedRequest, res: Response): Promise<{ v: ViagemDetalhe; ctx: Ctx } | null> {
  const id = idDaRota(req);
  if (!id) {
    res.status(400).json({ error: "Id inválido" });
    return null;
  }
  const ctx = await contextoDoUsuario(req);
  if (!ctx) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return null;
  }
  const v = await carregar(id);
  if (!v) {
    res.status(404).json({ error: "Solicitação não encontrada" });
    return null;
  }
  if (!podeVerViagem(ctx, v) && ctx.role !== "admin") {
    res.status(403).json({ error: "Sem permissão para ver esta solicitação" });
    return null;
  }
  return { v, ctx };
}

solicitacoesViagemRouter.get("/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrir(req, res);
    if (!r) return;
    res.json({ solicitacao: await serializar(r.v, r.ctx) });
  } catch (error) {
    handleError(res, error, "detalhe");
  }
});

// ---------- criação ----------

solicitacoesViagemRouter.post("/", async (req: AuthenticatedRequest, res) => {
  try {
    const ctx = await contextoDoUsuario(req);
    if (!ctx) return void res.status(404).json({ error: "Usuário não encontrado" });

    const validado = await validarEntrada(req.body ?? {});
    if ("erro" in validado) return void res.status(400).json({ error: validado.erro });
    const d = validado.dados;
    const aprovador = await resolverAprovador(ctx.userId);

    const criada = await prisma.$transaction(async (tx) => {
      const v = await tx.solicitacaoViagem.create({
        data: {
          solicitanteId: ctx.userId,
          tipo: d.tipo,
          finalidade: d.finalidade,
          motivo: d.motivo,
          ...d.vinculo,
          qtdPessoas: d.viajantes.length,
          dataInicio: dia(d.dataInicio)!,
          dataFim: dia(d.dataFim)!,
          cidadesDestino: d.cidadesDestino,
          observacoes: d.observacoes,
          roteiroObservacao: d.roteiroObservacao,
          ...flagsDosItens(d.itens),
          aprovacaoCodemp: aprovador?.codemp ?? null,
          aprovacaoDepexe: aprovador?.depexe ?? null,
        },
      });
      const idsViajantes: number[] = [];
      for (const p of d.viajantes) {
        const criado = await tx.solicitacaoViagemViajante.create({
          data: { solicitacaoId: v.id, userId: p.userId ?? null, nome: p.nome, cpf: p.cpf },
        });
        idsViajantes.push(criado.id);
      }
      for (const [ordem, i] of d.itens.entries()) {
        await tx.solicitacaoViagemItem.create({
          data: {
            solicitacaoId: v.id,
            ...dadosItem(i, ordem),
            viajantes: { create: i.viajantes.map((idx) => ({ viajanteId: idsViajantes[idx] })) },
          },
        });
      }
      await auditar(tx, req, v, EVENTOS_AUDITORIA.VIAGEM_SOLICITADA, {
        metadata: { finalidade: d.finalidade, itens: d.itens.map((i) => i.tipo), viajantes: d.viajantes.length, ...descricoesOutros(d) },
      });
      return v;
    });

    const detalhe = (await carregar(criada.id))!;
    await notificarAtendimentoViagem("viagem_solicitada", `${ctx.nome} solicitou ${d.tipo === "outros" ? "o" : "a"} ${descreverPedido(detalhe)}`, criada.id, ctx.userId);
    // No pedido "Outros" o colaborador acompanha desde a abertura, então é avisado de que alguém pediu algo pra ele.
    if (d.tipo === "outros") await avisarViajantes(detalhe, ctx, "viagem_pedido_para_voce", `${ctx.nome} abriu o ${descreverPedido(detalhe)} para você`, true);
    res.status(201).json({ id: criada.id });
  } catch (error) {
    handleError(res, error, "criar");
  }
});

// ---------- edição ----------

solicitacoesViagemRouter.put("/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrir(req, res);
    if (!r) return;
    const { v, ctx } = r;
    if (!(await serializar(v, ctx)).pode.editar) return void res.status(403).json({ error: "Esta solicitação não pode ser editada por você neste status" });

    // Depois da aprovação a estrutura fica travada (quem, o quê e onde já foi autorizado): o
    // atendimento só ajusta datas, horários e observação dos itens existentes (remarcação).
    if (v.status === "aprovada" || v.status === "reservada") {
      const brutos = Array.isArray(req.body?.itens) ? (req.body.itens as Record<string, unknown>[]) : [];
      const antesPorId = new Map(v.itens.map((i) => [i.id, i]));
      const ajustes: { id: number; dataInicio: string | null; dataFim: string | null; horaInicio: string | null; horaFim: string | null; observacoes: string | null }[] = [];
      for (const b of brutos) {
        const id = num(b.id);
        if (id === null || !antesPorId.has(id)) return void res.status(409).json({ error: "Após a aprovação só é possível ajustar datas e horários dos itens existentes" });
        const dataInicio = typeof b.dataInicio === "string" && b.dataInicio ? b.dataInicio : null;
        const dataFim = typeof b.dataFim === "string" && b.dataFim ? b.dataFim : null;
        if ((dataInicio && !ehDataIso(dataInicio)) || (dataFim && !ehDataIso(dataFim))) return void res.status(400).json({ error: "Data inválida" });
        if (dataInicio && dataFim && dataFim < dataInicio) return void res.status(400).json({ error: "A data final é anterior à inicial" });
        const horaInicio = txt(b.horaInicio, 5);
        const horaFim = txt(b.horaFim, 5);
        if ([horaInicio, horaFim].some((h) => h && !/^([01]\d|2[0-3]):[0-5]\d$/.test(h))) return void res.status(400).json({ error: "Horário inválido (use HH:MM)" });
        ajustes.push({ id, dataInicio, dataFim, horaInicio, horaFim, observacoes: txt(b.observacoes, 1000) });
      }
      await prisma.$transaction(async (tx) => {
        const alteracoes: Record<string, { de: unknown; para: unknown; rotulo: string }> = {};
        for (const a of ajustes) {
          const antes = antesPorId.get(a.id)!;
          const depois = { dataInicio: a.dataInicio, dataFim: a.dataFim, horaInicio: a.horaInicio, horaFim: a.horaFim, observacoes: a.observacoes };
          const d = diffCampos(
            { dataInicio: "Início", dataFim: "Término", horaInicio: "Hora inicial", horaFim: "Hora final", observacoes: "Observações" },
            paraDiff({ dataInicio: isoDia(antes.dataInicio), dataFim: isoDia(antes.dataFim), horaInicio: antes.horaInicio, horaFim: antes.horaFim, observacoes: antes.observacoes }),
            paraDiff(depois)
          );
          for (const [campo, e] of Object.entries(d.alteracoes)) alteracoes[`item${a.id}.${campo}`] = { ...e, rotulo: `Item ${a.id} — ${e.rotulo}` };
          await tx.solicitacaoViagemItem.update({
            where: { id: a.id },
            data: { dataInicio: dia(a.dataInicio), dataFim: dia(a.dataFim), horaInicio: a.horaInicio, horaFim: a.horaFim, observacoes: a.observacoes },
          });
        }
        if (Object.keys(alteracoes).length > 0) await auditar(tx, req, v, EVENTOS_AUDITORIA.VIAGEM_ALTERADA, { alteracoes });
      });
      return void res.json({ solicitacao: await serializar((await carregar(v.id))!, ctx) });
    }

    const validado = await validarEntrada(req.body ?? {});
    if ("erro" in validado) return void res.status(400).json({ error: validado.erro });
    const d = validado.dados;

    await prisma.$transaction(async (tx) => {
      const antes = { finalidade: v.finalidade, motivo: v.motivo, codcli: v.codcli, codpro: v.codpro, dataInicio: isoDia(v.dataInicio), dataFim: isoDia(v.dataFim), cidadesDestino: v.cidadesDestino, observacoes: v.observacoes, roteiroObservacao: v.roteiroObservacao };
      const depois = { finalidade: d.finalidade, motivo: d.motivo, codcli: d.vinculo.codcli, codpro: d.vinculo.codpro, dataInicio: d.dataInicio, dataFim: d.dataFim, cidadesDestino: d.cidadesDestino, observacoes: d.observacoes, roteiroObservacao: d.roteiroObservacao };
      const diff = diffCampos(CAMPOS_CABECALHO, paraDiff(antes), paraDiff(depois));

      await tx.solicitacaoViagem.update({
        where: { id: v.id },
        data: {
          tipo: d.tipo,
          finalidade: d.finalidade,
          motivo: d.motivo,
          ...d.vinculo,
          qtdPessoas: d.viajantes.length,
          dataInicio: dia(d.dataInicio)!,
          dataFim: dia(d.dataFim)!,
          cidadesDestino: d.cidadesDestino,
          observacoes: d.observacoes,
          roteiroObservacao: d.roteiroObservacao,
          ...flagsDosItens(d.itens),
        },
      });

      // Viajantes: atualiza os que vêm com id, cria os novos, remove os que sumiram.
      const idsExistentes = new Set(v.viajantes.map((p) => p.id));
      const mantidos = new Set<number>();
      const idPorIndice: number[] = [];
      for (const p of d.viajantes) {
        if (p.id && idsExistentes.has(p.id)) {
          await tx.solicitacaoViagemViajante.update({ where: { id: p.id }, data: { userId: p.userId ?? null, nome: p.nome, cpf: p.cpf } });
          mantidos.add(p.id);
          idPorIndice.push(p.id);
        } else {
          const criado = await tx.solicitacaoViagemViajante.create({ data: { solicitacaoId: v.id, userId: p.userId ?? null, nome: p.nome, cpf: p.cpf } });
          mantidos.add(criado.id);
          idPorIndice.push(criado.id);
        }
      }
      const removerViajantes = [...idsExistentes].filter((id) => !mantidos.has(id));
      if (removerViajantes.length) await tx.solicitacaoViagemViajante.deleteMany({ where: { id: { in: removerViajantes } } });

      // Itens: mesma lógica; preserva reserva/cotações/anexos dos que continuam.
      const itensExistentes = new Set(v.itens.map((i) => i.id));
      const itensMantidos = new Set<number>();
      for (const [ordem, i] of d.itens.entries()) {
        const vinculos = i.viajantes.map((idx) => ({ viajanteId: idPorIndice[idx] }));
        if (i.id && itensExistentes.has(i.id)) {
          await tx.solicitacaoViagemItem.update({
            where: { id: i.id },
            data: { ...dadosItem(i, ordem), viajantes: { deleteMany: {}, create: vinculos } },
          });
          itensMantidos.add(i.id);
        } else {
          const criado = await tx.solicitacaoViagemItem.create({
            data: { solicitacaoId: v.id, ...dadosItem(i, ordem), viajantes: { create: vinculos } },
          });
          itensMantidos.add(criado.id);
        }
      }
      const removerItens = [...itensExistentes].filter((id) => !itensMantidos.has(id));
      if (removerItens.length) await tx.solicitacaoViagemItem.deleteMany({ where: { id: { in: removerItens } } });

      await auditar(tx, req, { id: v.id, codemp: d.vinculo.codemp, codpro: d.vinculo.codpro, tipo: d.tipo }, EVENTOS_AUDITORIA.VIAGEM_ALTERADA, {
        alteracoes: diff.alteracoes,
        metadata: { itens: d.itens.map((i) => i.tipo), viajantes: d.viajantes.length, itensRemovidos: removerItens.length, ...descricoesOutros(d) },
      });
    });

    res.json({ solicitacao: await serializar((await carregar(v.id))!, ctx) });
  } catch (error) {
    handleError(res, error, "editar");
  }
});

// ---------- transições ----------

// Aplica uma mudança de status com checagem otimista do status de origem (dois cliques ou
// duas pessoas: o segundo recebe 409 em vez de passar por cima).
async function mudarStatus(
  req: AuthenticatedRequest,
  res: Response,
  opts: {
    label: string;
    // Rotas que só existem na viagem (cotação, aceite, aprovação): "Outros" recebe 409.
    soViagem?: boolean;
    permitido: (ctx: Ctx, v: ViagemDetalhe) => boolean | string;
    origem: (v: ViagemDetalhe) => boolean;
    validar?: (v: ViagemDetalhe, ctx: Ctx) => string | null;
    dados: (v: ViagemDetalhe, ctx: Ctx) => Prisma.SolicitacaoViagemUncheckedUpdateInput;
    evento: EventoAuditoriaTipo;
    metadata?: (v: ViagemDetalhe) => Record<string, unknown>;
    depois?: (v: ViagemDetalhe, ctx: Ctx) => Promise<void>;
  }
) {
  const r = await abrir(req, res);
  if (!r) return;
  const { v, ctx } = r;
  const perm = opts.permitido(ctx, v);
  if (perm !== true) return void res.status(403).json({ error: typeof perm === "string" ? perm : "Sem permissão" });
  if (opts.soViagem && v.tipo === "outros") return void res.status(409).json({ error: MSG_SO_VIAGEM });
  if (!opts.origem(v)) return void res.status(409).json({ error: `Não é possível fazer isso com a solicitação em "${v.status}"` });
  const erro = opts.validar?.(v, ctx);
  if (erro) return void res.status(400).json({ error: erro });

  const resultado = await prisma.$transaction(async (tx) => {
    const atualizadas = await tx.solicitacaoViagem.updateMany({
      where: { id: v.id, status: v.status },
      data: opts.dados(v, ctx) as Prisma.SolicitacaoViagemUpdateManyMutationInput,
    });
    if (atualizadas.count === 0) return false;
    await auditar(tx, req, v, opts.evento, { metadata: { de: v.status, ...(opts.metadata?.(v) ?? {}) } });
    return true;
  });
  if (!resultado) return void res.status(409).json({ error: "A solicitação mudou enquanto você agia — recarregue" });

  if (opts.depois) await opts.depois(v, ctx);
  res.json({ solicitacao: await serializar((await carregar(v.id))!, ctx) });
}

const soAtendimento = (ctx: Ctx) => podeAtenderViagem(ctx) || "Apenas o atendimento pode fazer isso";

solicitacoesViagemRouter.post("/:id/assumir", async (req: AuthenticatedRequest, res) => {
  try {
    await mudarStatus(req, res, {
      label: "assumir",
      permitido: soAtendimento,
      origem: (v) => podeTransicionar("assumir", v.status),
      dados: (_v, ctx) => ({ status: "em_cotacao", responsavelAtendimentoId: ctx.userId }),
      evento: EVENTOS_AUDITORIA.VIAGEM_ASSUMIDA,
      depois: async (v, ctx) => {
        if (v.solicitanteId && v.solicitanteId !== ctx.userId) {
          await criarNotificacao(v.solicitanteId, "viagem_em_cotacao", `${ctx.nome} assumiu ${v.tipo === "outros" ? "o atendimento do" : "a cotação da"} ${descreverPedido(v)}`, undefined, v.id);
        }
      },
    });
  } catch (error) {
    handleError(res, error, "assumir");
  }
});

const avisarAprovadores = (v: ViagemDetalhe, ctx: Ctx) =>
  notificarAprovadoresViagem({ codemp: v.aprovacaoCodemp, depexe: v.aprovacaoDepexe }, `Viagem #${v.id} aguarda sua aprovação (${v.cidadesDestino})`, v.id, ctx.userId);

// O atendimento sugere a cotação e o solicitante confirma antes de ir pro gestor. É opcional: o
// atendente escolhe entre esta rota e /enviar-aprovacao a cada envio.
solicitacoesViagemRouter.post("/:id/enviar-aceite", async (req: AuthenticatedRequest, res) => {
  try {
    await mudarStatus(req, res, {
      label: "enviar-aceite",
      soViagem: true,
      permitido: soAtendimento,
      origem: (v) => podeTransicionar("enviar_aceite", v.status),
      validar: (v, ctx) => {
        if (!v.cotacoes.some((c) => c.selecionada)) return "Selecione ao menos uma cotação antes de enviar ao solicitante";
        if (v.solicitanteId == null) return "A solicitação não tem solicitante — envie direto para aprovação";
        if (v.solicitanteId === ctx.userId) return "Você é o solicitante — envie direto para aprovação";
        return null;
      },
      dados: () => ({ status: "aguardando_aceite", observacaoDecisao: null, aceiteDecisao: null, aceiteObservacao: null, aceiteEm: null }),
      evento: EVENTOS_AUDITORIA.VIAGEM_ENVIADA_ACEITE,
      metadata: (v) => ({ valorProposto: somaSelecionadas(v) }),
      depois: async (v, ctx) => {
        if (v.solicitanteId && v.solicitanteId !== ctx.userId) {
          await criarNotificacao(v.solicitanteId, "viagem_aguardando_aceite", `A cotação da viagem #${v.id} aguarda a sua confirmação`, undefined, v.id);
        }
      },
    });
  } catch (error) {
    handleError(res, error, "enviar-aceite");
  }
});

// Resposta do solicitante ao pacote cotado. Só ele responde (é a confirmação pessoal dele, nem o
// admin responde por ele). Aceitar manda pro gestor; recusar volta pra cotação, com motivo.
solicitacoesViagemRouter.post("/:id/responder-aceite", async (req: AuthenticatedRequest, res) => {
  try {
    const acao = String(req.body?.acao ?? "");
    if (!["aceitar", "recusar"].includes(acao)) return void res.status(400).json({ error: "Ação inválida" });
    const observacao = txt(req.body?.observacao, 1000);
    if (acao === "recusar" && !observacao) return void res.status(400).json({ error: "Informe o motivo da recusa" });

    await mudarStatus(req, res, {
      label: "responder-aceite",
      permitido: (ctx, v) => ehSolicitante(ctx, v) || "Apenas o solicitante pode responder à cotação",
      origem: (v) => podeTransicionar("responder_aceite", v.status),
      dados: () => ({
        status: acao === "aceitar" ? "aguardando_aprovacao" : "em_cotacao",
        aceiteDecisao: acao === "aceitar" ? "aceita" : "recusada",
        aceiteObservacao: observacao,
        aceiteEm: new Date(),
      }),
      evento: acao === "aceitar" ? EVENTOS_AUDITORIA.VIAGEM_ACEITA_SOLICITANTE : EVENTOS_AUDITORIA.VIAGEM_RECUSADA_SOLICITANTE,
      metadata: () => ({ acao, observacao }),
      depois: async (v, ctx) => {
        if (acao === "aceitar") await avisarAprovadores(v, ctx);
        const texto = `${ctx.nome} ${acao === "aceitar" ? "aceitou" : "recusou"} a cotação da viagem #${v.id}`;
        if (v.responsavelAtendimentoId) {
          if (v.responsavelAtendimentoId !== ctx.userId) await criarNotificacao(v.responsavelAtendimentoId, `viagem_${acao === "aceitar" ? "aceita" : "recusada"}`, texto, undefined, v.id);
        } else if (acao === "recusar") {
          await notificarAtendimentoViagem("viagem_recusada", texto, v.id, ctx.userId);
        }
      },
    });
  } catch (error) {
    handleError(res, error, "responder-aceite");
  }
});

solicitacoesViagemRouter.post("/:id/enviar-aprovacao", async (req: AuthenticatedRequest, res) => {
  try {
    await mudarStatus(req, res, {
      label: "enviar-aprovacao",
      soViagem: true,
      permitido: soAtendimento,
      origem: (v) => podeTransicionar("enviar_aprovacao", v.status),
      validar: (v) => (v.cotacoes.some((c) => c.selecionada) ? null : "Selecione ao menos uma cotação antes de enviar para aprovação"),
      dados: () => ({ status: "aguardando_aprovacao", observacaoDecisao: null }),
      evento: EVENTOS_AUDITORIA.VIAGEM_ENVIADA_APROVACAO,
      metadata: (v) => ({ valorProposto: somaSelecionadas(v) }),
      depois: avisarAprovadores,
    });
  } catch (error) {
    handleError(res, error, "enviar-aprovacao");
  }
});

solicitacoesViagemRouter.post("/:id/decidir", async (req: AuthenticatedRequest, res) => {
  try {
    const acao = String(req.body?.acao ?? "");
    if (!["aprovar", "reprovar", "devolver"].includes(acao)) return void res.status(400).json({ error: "Ação inválida" });
    const observacao = txt(req.body?.observacao, 1000);
    if (acao !== "aprovar" && !observacao) return void res.status(400).json({ error: "Informe o motivo" });

    const evento = { aprovar: EVENTOS_AUDITORIA.VIAGEM_APROVADA, reprovar: EVENTOS_AUDITORIA.VIAGEM_REPROVADA, devolver: EVENTOS_AUDITORIA.VIAGEM_DEVOLVIDA }[acao]!;
    const rotulo = { aprovar: "aprovada", reprovar: "reprovada", devolver: "devolvida para nova cotação" }[acao]!;
    let valorAprovado: number | null = null;

    await mudarStatus(req, res, {
      label: "decidir",
      soViagem: true,
      permitido: (ctx, v) => podeAprovarViagem(ctx, v) || "Sem permissão para decidir esta solicitação",
      origem: (v) => podeTransicionar("decidir", v.status),
      validar: (v) => {
        if (acao !== "aprovar") return null;
        const informado = req.body?.valorAprovado;
        valorAprovado = informado === undefined || informado === null || informado === "" ? somaSelecionadas(v) : Number(informado);
        return Number.isFinite(valorAprovado) && valorAprovado >= 0 && valorAprovado < 1e10 ? null : "Valor aprovado inválido";
      },
      dados: (_v, ctx) =>
        acao === "aprovar"
          ? { status: "aprovada", valorAprovado, aprovadoPorId: ctx.userId, aprovadoEm: new Date(), observacaoDecisao: observacao }
          : acao === "reprovar"
            ? { status: "reprovada", aprovadoPorId: ctx.userId, aprovadoEm: new Date(), observacaoDecisao: observacao }
            : { status: "em_cotacao", observacaoDecisao: observacao, aceiteDecisao: null, aceiteObservacao: null, aceiteEm: null },
      evento,
      metadata: () => ({ acao, valorAprovado, observacao }),
      depois: async (v, ctx) => {
        const avisar = new Set<number>();
        if (v.solicitanteId) avisar.add(v.solicitanteId);
        if (acao === "devolver" && v.responsavelAtendimentoId) avisar.add(v.responsavelAtendimentoId);
        avisar.delete(ctx.userId);
        for (const id of avisar) await criarNotificacao(id, `viagem_${acao === "aprovar" ? "aprovada" : acao === "reprovar" ? "reprovada" : "devolvida"}`, `A viagem #${v.id} foi ${rotulo} por ${ctx.nome}`, undefined, v.id);
      },
    });
  } catch (error) {
    handleError(res, error, "decidir");
  }
});

// Todos os itens com localizador, e o total reservado não pode passar do aprovado — se
// passar, volta para a aprovação em vez de reservar (o gasto real excede o autorizado).
solicitacoesViagemRouter.post("/:id/reservar", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrir(req, res);
    if (!r) return;
    const { v, ctx } = r;
    if (!podeAtenderViagem(ctx)) return void res.status(403).json({ error: "Apenas o atendimento pode fazer isso" });
    if (v.tipo === "outros") return void res.status(409).json({ error: MSG_SO_VIAGEM });
    if (!podeTransicionar("reservar", v.status)) return void res.status(409).json({ error: `Não é possível reservar com a solicitação em "${v.status}"` });
    if (v.itens.some((i) => !i.localizador)) return void res.status(400).json({ error: "Registre o localizador de todos os itens antes de concluir a reserva" });

    const estoura = somaReservado(v) > Number(v.valorAprovado ?? 0);
    const novoStatus = estoura ? "aguardando_aprovacao" : "reservada";
    const ok = await prisma.$transaction(async (tx) => {
      const up = await tx.solicitacaoViagem.updateMany({ where: { id: v.id, status: "aprovada" }, data: { status: novoStatus } });
      if (up.count === 0) return false;
      await auditar(tx, req, v, estoura ? EVENTOS_AUDITORIA.VIAGEM_REVALIDACAO_EXIGIDA : EVENTOS_AUDITORIA.VIAGEM_RESERVADA, {
        metadata: { valorAprovado: dec(v.valorAprovado), valorReservado: somaReservado(v) },
      });
      return true;
    });
    if (!ok) return void res.status(409).json({ error: "A solicitação mudou enquanto você agia — recarregue" });

    if (estoura) {
      await notificarAprovadoresViagem({ codemp: v.aprovacaoCodemp, depexe: v.aprovacaoDepexe }, `Viagem #${v.id}: o valor reservado passou do aprovado e precisa de nova aprovação`, v.id, ctx.userId);
    } else if (v.solicitanteId && v.solicitanteId !== ctx.userId) {
      await criarNotificacao(v.solicitanteId, "viagem_reservada", `A viagem #${v.id} foi reservada`, undefined, v.id);
    }
    if (!estoura) await avisarViajantes(v, ctx, "viagem_reservada_viajante", `Sua viagem #${v.id} (${v.cidadesDestino}, ${formatarPeriodoCurto(v.dataInicio, v.dataFim)}) foi reservada`, true);
    res.json({ solicitacao: await serializar((await carregar(v.id))!, ctx), revalidacao: estoura });
  } catch (error) {
    handleError(res, error, "reservar");
  }
});

solicitacoesViagemRouter.post("/:id/finalizar", async (req: AuthenticatedRequest, res) => {
  try {
    await mudarStatus(req, res, {
      label: "finalizar",
      permitido: soAtendimento,
      origem: (v) => podeTransicionar("finalizar", v.status),
      dados: () => ({ status: "finalizada" }),
      evento: EVENTOS_AUDITORIA.VIAGEM_FINALIZADA,
    });
  } catch (error) {
    handleError(res, error, "finalizar");
  }
});

// "Outros": o atendimento (que já assumiu, status em_cotacao rotulado "Em atendimento") conclui direto — sem
// cotação, aprovação nem reserva. Mesmo status final da viagem (finalizada), rotulado "Concluída" na tela.
solicitacoesViagemRouter.post("/:id/concluir", async (req: AuthenticatedRequest, res) => {
  try {
    await mudarStatus(req, res, {
      label: "concluir",
      permitido: soAtendimento,
      origem: (v) => v.tipo === "outros" && podeTransicionar("concluir", v.status),
      dados: () => ({ status: "finalizada" }),
      evento: EVENTOS_AUDITORIA.VIAGEM_FINALIZADA,
      metadata: () => ({ tipo: "outros" }),
      depois: async (v, ctx) => {
        const msg = `O ${descreverPedido(v)} foi concluído`;
        if (v.solicitanteId && v.solicitanteId !== ctx.userId) await criarNotificacao(v.solicitanteId, "viagem_concluida", msg, undefined, v.id);
        await avisarViajantes(v, ctx, "viagem_concluida", msg, true);
      },
    });
  } catch (error) {
    handleError(res, error, "concluir");
  }
});

solicitacoesViagemRouter.post("/:id/cancelar", async (req: AuthenticatedRequest, res) => {
  try {
    const motivo = txt(req.body?.motivo, 1000);
    if (!motivo) return void res.status(400).json({ error: "Informe o motivo do cancelamento" });
    await mudarStatus(req, res, {
      label: "cancelar",
      permitido: (ctx, v) => {
        if (podeAtenderViagem(ctx)) return true;
        if (ehSolicitante(ctx, v) && STATUS_CANCELAVEL_PELO_SOLICITANTE.includes(v.status)) return true;
        return "Você não pode cancelar esta solicitação neste status";
      },
      origem: (v) => !ehTerminal(v.status),
      dados: () => ({ status: "cancelada", motivoCancelamento: motivo }),
      evento: EVENTOS_AUDITORIA.VIAGEM_CANCELADA,
      metadata: () => ({ motivo }),
      depois: async (v, ctx) => {
        const avisar = new Set<number>();
        if (v.solicitanteId) avisar.add(v.solicitanteId);
        if (v.responsavelAtendimentoId) avisar.add(v.responsavelAtendimentoId);
        avisar.delete(ctx.userId);
        for (const id of avisar) await criarNotificacao(id, "viagem_cancelada", `${v.tipo === "outros" ? "O pedido" : "A viagem"} #${v.id} foi cancelad${v.tipo === "outros" ? "o" : "a"} por ${ctx.nome}`, undefined, v.id);
        // O viajante só tinha acesso depois da reserva; antes disso não sabia da viagem, então não há o que desfazer.
        if (v.status === "reservada" || v.tipo === "outros") await avisarViajantes(v, ctx, "viagem_cancelada_viajante", `${v.tipo === "outros" ? "Seu" : "Sua"} ${descreverPedido(v)} foi cancelad${v.tipo === "outros" ? "o" : "a"}: ${motivo}`, false);
      },
    });
  } catch (error) {
    handleError(res, error, "cancelar");
  }
});

// ---------- cotações ----------

function lerCotacao(body: Record<string, unknown>, itensValidos: Set<number>): { erro: string } | { dados: { fornecedor: string; descricao: string | null; valor: number; validadeAte: Date | null; itemId: number | null } } {
  const fornecedor = txt(body.fornecedor, 150);
  if (!fornecedor) return { erro: "Informe o fornecedor" };
  const valor = Number(body.valor);
  if (!Number.isFinite(valor) || valor < 0 || valor >= 1e10) return { erro: "Valor inválido" };
  const validade = typeof body.validadeAte === "string" && body.validadeAte ? body.validadeAte : null;
  if (validade && !ehDataIso(validade)) return { erro: "Validade inválida" };
  const itemId = num(body.itemId);
  if (itemId !== null && !itensValidos.has(itemId)) return { erro: "Item inválido" };
  return { dados: { fornecedor, descricao: txt(body.descricao, 500), valor: Math.round(valor * 100) / 100, validadeAte: dia(validade), itemId } };
}

async function abrirParaCotar(req: AuthenticatedRequest, res: Response) {
  const r = await abrir(req, res);
  if (!r) return null;
  if (!podeAtenderViagem(r.ctx)) return void res.status(403).json({ error: "Apenas o atendimento pode fazer isso" }) as never;
  if (r.v.tipo === "outros") return void res.status(409).json({ error: MSG_SO_VIAGEM }) as never;
  if (r.v.status !== "em_cotacao") return void res.status(409).json({ error: "As cotações só podem ser alteradas com a solicitação em cotação" }) as never;
  return r;
}

solicitacoesViagemRouter.post("/:id/cotacoes", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrirParaCotar(req, res);
    if (!r) return;
    const lido = lerCotacao(req.body ?? {}, new Set(r.v.itens.map((i) => i.id)));
    if ("erro" in lido) return void res.status(400).json({ error: lido.erro });
    await prisma.$transaction(async (tx) => {
      const c = await tx.solicitacaoViagemCotacao.create({ data: { solicitacaoId: r.v.id, criadoPorId: r.ctx.userId, ...lido.dados } });
      await auditar(tx, req, r.v, EVENTOS_AUDITORIA.VIAGEM_COTACAO_ADICIONADA, { metadata: { cotacaoId: c.id, fornecedor: c.fornecedor, valor: lido.dados.valor } });
    });
    res.status(201).json({ solicitacao: await serializar((await carregar(r.v.id))!, r.ctx) });
  } catch (error) {
    handleError(res, error, "cotacao-criar");
  }
});

solicitacoesViagemRouter.put("/:id/cotacoes/:cid", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrirParaCotar(req, res);
    if (!r) return;
    const cid = idDaRota(req, "cid");
    if (!cid || !r.v.cotacoes.some((c) => c.id === cid)) return void res.status(404).json({ error: "Cotação não encontrada" });
    const lido = lerCotacao(req.body ?? {}, new Set(r.v.itens.map((i) => i.id)));
    if ("erro" in lido) return void res.status(400).json({ error: lido.erro });
    await prisma.solicitacaoViagemCotacao.update({ where: { id: cid }, data: lido.dados });
    res.json({ solicitacao: await serializar((await carregar(r.v.id))!, r.ctx) });
  } catch (error) {
    handleError(res, error, "cotacao-editar");
  }
});

solicitacoesViagemRouter.delete("/:id/cotacoes/:cid", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrirParaCotar(req, res);
    if (!r) return;
    const cid = idDaRota(req, "cid");
    const c = r.v.cotacoes.find((x) => x.id === cid);
    if (!c) return void res.status(404).json({ error: "Cotação não encontrada" });
    await prisma.$transaction(async (tx) => {
      await tx.solicitacaoViagemCotacao.delete({ where: { id: c.id } });
      await auditar(tx, req, r.v, EVENTOS_AUDITORIA.VIAGEM_COTACAO_REMOVIDA, { metadata: { cotacaoId: c.id, fornecedor: c.fornecedor } });
    });
    res.json({ solicitacao: await serializar((await carregar(r.v.id))!, r.ctx) });
  } catch (error) {
    handleError(res, error, "cotacao-excluir");
  }
});

// Marca/desmarca. Cotação ligada a um item: só uma selecionada por item.
solicitacoesViagemRouter.post("/:id/cotacoes/:cid/selecionar", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrirParaCotar(req, res);
    if (!r) return;
    const cid = idDaRota(req, "cid");
    const c = r.v.cotacoes.find((x) => x.id === cid);
    if (!c) return void res.status(404).json({ error: "Cotação não encontrada" });
    const selecionar = req.body?.selecionada !== false;
    await prisma.$transaction(async (tx) => {
      if (selecionar && c.itemId !== null) {
        await tx.solicitacaoViagemCotacao.updateMany({ where: { solicitacaoId: r.v.id, itemId: c.itemId, id: { not: c.id } }, data: { selecionada: false } });
      }
      await tx.solicitacaoViagemCotacao.update({ where: { id: c.id }, data: { selecionada: selecionar } });
      await auditar(tx, req, r.v, EVENTOS_AUDITORIA.VIAGEM_COTACAO_SELECIONADA, { metadata: { cotacaoId: c.id, fornecedor: c.fornecedor, selecionada: selecionar } });
    });
    res.json({ solicitacao: await serializar((await carregar(r.v.id))!, r.ctx) });
  } catch (error) {
    handleError(res, error, "cotacao-selecionar");
  }
});

// ---------- reserva por item ----------

solicitacoesViagemRouter.put("/:id/itens/:itemId/reserva", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrir(req, res);
    if (!r) return;
    const { v, ctx } = r;
    if (!podeAtenderViagem(ctx)) return void res.status(403).json({ error: "Apenas o atendimento pode fazer isso" });
    if (v.tipo === "outros") return void res.status(409).json({ error: MSG_SO_VIAGEM });
    if (v.status !== "aprovada" && v.status !== "reservada") return void res.status(409).json({ error: "A reserva só é registrada depois da aprovação" });
    const item = v.itens.find((i) => i.id === idDaRota(req, "itemId"));
    if (!item) return void res.status(404).json({ error: "Item não encontrado" });

    const fornecedor = txt(req.body?.fornecedor, 150);
    const localizador = txt(req.body?.localizador, 100);
    if (!localizador) return void res.status(400).json({ error: "Informe o localizador/número da reserva" });
    const valor = Number(req.body?.valorReservado);
    if (!Number.isFinite(valor) || valor < 0 || valor >= 1e10) return void res.status(400).json({ error: "Valor reservado inválido" });

    const totalNovo = somaReservado(v) - Number(item.valorReservado ?? 0) + valor;
    const estoura = v.status === "reservada" && totalNovo > Number(v.valorAprovado ?? 0);

    await prisma.$transaction(async (tx) => {
      await tx.solicitacaoViagemItem.update({ where: { id: item.id }, data: { fornecedor, localizador, valorReservado: Math.round(valor * 100) / 100, reservadoEm: new Date() } });
      await auditar(tx, req, v, EVENTOS_AUDITORIA.VIAGEM_RESERVA_REGISTRADA, { metadata: { itemId: item.id, tipo: item.tipo, fornecedor, localizador, valorReservado: valor } });
      if (estoura) {
        await tx.solicitacaoViagem.update({ where: { id: v.id }, data: { status: "aguardando_aprovacao" } });
        await auditar(tx, req, v, EVENTOS_AUDITORIA.VIAGEM_REVALIDACAO_EXIGIDA, { metadata: { valorAprovado: dec(v.valorAprovado), valorReservado: totalNovo } });
      }
    });
    if (estoura) {
      await notificarAprovadoresViagem({ codemp: v.aprovacaoCodemp, depexe: v.aprovacaoDepexe }, `Viagem #${v.id}: o valor reservado passou do aprovado e precisa de nova aprovação`, v.id, ctx.userId);
    }
    res.json({ solicitacao: await serializar((await carregar(v.id))!, ctx), revalidacao: estoura });
  } catch (error) {
    handleError(res, error, "reserva");
  }
});

// ---------- anexos ----------

const CATEGORIAS_ANEXO = ["cotacao", "comprovante", "voucher", "outro"];

solicitacoesViagemRouter.post(
  "/:id/anexos",
  (req, res, next) =>
    upload.single("arquivo")(req, res, (err: unknown) => {
      if (err) return void res.status(400).json({ error: err instanceof Error ? err.message : "Falha no upload" });
      next();
    }),
  async (req: AuthenticatedRequest, res) => {
    const descartar = () => req.file && fs.unlink(req.file.path, () => {});
    try {
      const r = await abrir(req, res);
      if (!r) return void descartar();
      const { v, ctx } = r;
      if (!req.file) return void res.status(400).json({ error: "Arquivo é obrigatório" });
      if (!podeAtenderViagem(ctx) && !ehSolicitante(ctx, v)) {
        descartar();
        return void res.status(403).json({ error: "Sem permissão para anexar arquivos nesta solicitação" });
      }
      const categoria = CATEGORIAS_ANEXO.includes(String(req.body?.categoria)) ? String(req.body.categoria) : "outro";
      const itemId = num(req.body?.itemId);
      const cotacaoId = num(req.body?.cotacaoId);
      if ((itemId !== null && !v.itens.some((i) => i.id === itemId)) || (cotacaoId !== null && !v.cotacoes.some((c) => c.id === cotacaoId))) {
        descartar();
        return void res.status(400).json({ error: "Item ou cotação inválidos" });
      }
      const anexo = await prisma.$transaction(async (tx) => {
        const a = await tx.solicitacaoViagemAnexo.create({
          data: { solicitacaoId: v.id, itemId, cotacaoId, userId: ctx.userId, categoria, nomeArquivo: req.file!.originalname, caminhoArquivo: req.file!.filename, tamanhoBytes: req.file!.size, mimeType: req.file!.mimetype },
        });
        await auditar(tx, req, v, EVENTOS_AUDITORIA.VIAGEM_ANEXO_ADICIONADO, { metadata: { anexoId: a.id, nomeArquivo: a.nomeArquivo, categoria } });
        return a;
      });
      res.status(201).json({ anexoId: anexo.id, solicitacao: await serializar((await carregar(v.id))!, ctx) });
    } catch (error) {
      descartar();
      handleError(res, error, "anexo-criar");
    }
  }
);

solicitacoesViagemRouter.get("/:id/anexos/:anexoId/download", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrir(req, res);
    if (!r) return;
    const anexo = r.v.anexos.find((a) => a.id === idDaRota(req, "anexoId"));
    if (!anexo) return void res.status(404).json({ error: "Anexo não encontrado" });
    res.download(path.join(VIAGEM_DIR, anexo.caminhoArquivo), anexo.nomeArquivo);
  } catch (error) {
    handleError(res, error, "anexo-download");
  }
});

solicitacoesViagemRouter.delete("/:id/anexos/:anexoId", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await abrir(req, res);
    if (!r) return;
    const { v, ctx } = r;
    const anexo = v.anexos.find((a) => a.id === idDaRota(req, "anexoId"));
    if (!anexo) return void res.status(404).json({ error: "Anexo não encontrado" });
    if (!podeAtenderViagem(ctx) && anexo.userId !== ctx.userId) return void res.status(403).json({ error: "Sem permissão para excluir este anexo" });
    await prisma.$transaction(async (tx) => {
      await tx.solicitacaoViagemAnexo.delete({ where: { id: anexo.id } });
      await auditar(tx, req, v, EVENTOS_AUDITORIA.VIAGEM_ANEXO_REMOVIDO, { metadata: { anexoId: anexo.id, nomeArquivo: anexo.nomeArquivo } });
    });
    fs.unlink(path.join(VIAGEM_DIR, anexo.caminhoArquivo), () => {});
    res.status(204).send();
  } catch (error) {
    handleError(res, error, "anexo-excluir");
  }
});
