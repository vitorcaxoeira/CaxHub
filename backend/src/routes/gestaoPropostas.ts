import { buscarImpedimentosDeFinalizar, mensagemDosImpedimentos } from "../domain/impedimentosDeFinalizar";
import { Router, type NextFunction, type Request, type Response } from "express";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest, requireAuth } from "../auth/middleware";
import { extrasDaConsulta } from "../consultas/camposRelacionados";
import { ErroEntradaConsulta } from "../consultas/consultaColunas";
import { prisma } from "../db/prisma";
import { criarEventoAuditoria, diffCampos, paraDiff, type DiffEntry } from "../audit/registrarEvento";
import { entidadeIdProposta } from "../audit/identidadeEntidade";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA } from "../audit/taxonomia";
import { nomeConsultor, resolverContextoConsultor } from "../domain/contextoProjeto";
import { ITENS_DOS_DEPARTAMENTOS } from "../domain/eficienciaDados";
import { resolverAcessoGestaoPropostas, type AcessoGestaoPropostas } from "../domain/gestaoPropostasAcesso";
import {
  consultaGestaoPropostas,
  FONTES_GESTAO_PROPOSTAS,
  ORDEM_PADRAO_GESTAO_PROPOSTAS,
  precisaCalcularConjunto,
  type FiltrosGestaoPropostas,
} from "../domain/gestaoPropostasSql";
import {
  DEPEXE_LABELS,
  lerMotivo,
  MODPRO_LABELS,
  PRIPRO_LABELS,
  priproLabel,
  SITPRO_APROVADA,
  SITPRO_CANCELADA,
  SITPRO_DECLINADA,
  SITPRO_EM_EXECUCAO,
  SITPRO_EXECUTADA,
  SITPRO_FINALIZAVEL,
  SITPRO_ORDER,
  SITPRO_REJEITADA,
  sitproLabel,
  sitproTone,
  STAPRO_LABELS,
  staproLabel,
} from "../domain/propostasDominio";
import { integracaoErpTone, sitratToneEfetivo } from "../domain/ratDominio";
import {
  dataParaIso,
  diffCamposProposta,
  LIMITE_HISPRO,
  LIMITE_RESPONSABILIDADE,
  LIMITE_TEXTO,
  lerRegistro,
  normalizarCamposAtuais,
} from "../domain/propostaHistorico";
import {
  consultaRatsLista,
  ORDEM_PADRAO_RATS,
  precisaCalcularConjunto as precisaCalcularConjuntoRats,
  ROTULOS_INTEGRACAO,
  ROTULOS_SITRAT,
  type FiltrosTopoRats,
} from "../domain/ratsListaSql";
import { podeVerValoresDaProposta } from "../domain/valoresDaProposta";
import { runAtividadeConsultorSyncPorCodpro } from "../sync/atividadeConsultorSync";
import {
  ehAvisoDeEspera,
  enfileirarSituacaoProposta,
  pendenciaDeSituacaoEmAndamento,
  envioDeSituacaoLigado,
  TIPO_CANCELAR_PROPOSTA,
  TIPO_DECLINAR_PROPOSTA,
  TIPO_FINALIZAR_PROPOSTA,
  TIPO_REABRIR_EXECUCAO_PROPOSTA,
  TIPO_REJEITAR_PROPOSTA,
  type TipoPendenciaSituacao,
} from "../sync/outboxSeniorProposta";
import { runPropostaItemSyncPorCodpro } from "../sync/propostaItemSync";
import { runPropostaSyncPorCodpro } from "../sync/propostaSync";
import { runRatItemSyncPorCodpro } from "../sync/ratItemSync";
import { runRatSyncPorCodpro } from "../sync/ratSync";
import { col, registrarListaConsultavel, type ListaConsultavel } from "./listaConsultavel";
import { FONTES_RATS } from "../domain/fontesDeCampos";

// Tela Gestão Propostas (09/11/2026): gestão das propostas — horas vendidas × executadas em RAT, o que é faturável e as ações que mudam a
// SITUAÇÃO da proposta (Finalizar, Em Execução...). Acesso (19/11/2026, domain/gestaoPropostasAcesso.ts): admin (tudo), papel comercial e líder do
// Comercial (todos os departamentos, só Sinc. ERP) e os demais líderes de departamento (só os departamentos que gerenciam, só Sinc. ERP).
export const gestaoPropostasRouter = Router();

async function exigirAcessoGestaoPropostas(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const r = req as AuthenticatedRequest;
    const acesso = await resolverAcessoGestaoPropostas(r.user!.userId, r.user!.role as string);
    if (!acesso) {
      res.status(403).json({ error: "Sem permissão para acessar este recurso" });
      return;
    }
    res.locals.acessoGestaoPropostas = acesso;
    next();
  } catch (erro) {
    erroInterno(res, erro, "acesso");
  }
}
gestaoPropostasRouter.use(requireAuth, exigirAcessoGestaoPropostas);

const acessoDe = (res: Response) => res.locals.acessoGestaoPropostas as AcessoGestaoPropostas;

/** A proposta está dentro do recorte de departamentos da pessoa? (`null` = todos). Usada em tudo que recebe codemp/codpro: fora do recorte é 404, nunca 403. */
async function propostaNoEscopo(codemp: number, codpro: number, departamentos: number[] | null): Promise<boolean> {
  if (departamentos == null) return true;
  if (departamentos.length === 0) return false;
  const linhas = await prisma.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM propostas p
    WHERE p.codemp = ${codemp} AND p.codpro = ${codpro} AND p.removido_em_senior IS NULL AND ${ITENS_DOS_DEPARTAMENTOS(departamentos)}
    LIMIT 1`;
  return linhas.length > 0;
}

/** "7,8" -> [7, 8]; vazio ou sem número válido -> null (sem recorte). O 0 é um valor válido. */
function lerIds(valor: unknown): number[] | null {
  if (typeof valor !== "string" || valor === "") return null;
  const ids = valor
    .split(",")
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n));
  return ids.length > 0 ? ids : null;
}

function lerFiltrosTopo(req: Request): FiltrosGestaoPropostas {
  return {
    // Mesmo padrão da Eficiência: sem o parâmetro (ou com valor desconhecido), "De clientes".
    tipo: req.query.tipo === "int" || req.query.tipo === "all" ? req.query.tipo : "cli",
    situacoes: lerIds(req.query.situacao),
    depexes: lerIds(req.query.depexe),
    modpros: lerIds(req.query.modpro),
    busca: typeof req.query.busca === "string" ? req.query.busca : "",
  };
}

/** As colunas em R$ só existem para quem pode ver valores de proposta (domain/valoresDaProposta.ts): quem não pode nem recebe o número. */
async function podeVerValores(req: Request): Promise<boolean> {
  const r = req as AuthenticatedRequest;
  const user = await prisma.user.findUnique({ where: { id: r.user!.userId } });
  if (!user) return false;
  const contexto = await resolverContextoConsultor(user.email);
  return podeVerValoresDaProposta(r.user!.role as string, contexto.departamentosGerenciados);
}

const dominioDe = (rotulos: string[]) => rotulos.map((r) => ({ valor: r, rotulo: r }));

// ---------- Lista mestre: propostas de TODAS as situações ----------
// Registrada ANTES de qualquer rota com `:param` deste router (o Express atende a primeira; /propostas/resumo não pode cair numa rota de detalhe).
// Sem `totais`: o campo `totais` rodaria o agregado de RAT sobre o filtro inteiro em TODA página e anularia o cálculo por linha. O Σ do rodapé
// é sob demanda (GET /resumo) e aí `precisaCalcularConjunto` liga o cálculo do conjunto.
registrarListaConsultavel(
  gestaoPropostasRouter,
  "/propostas",
  async (req): Promise<ListaConsultavel> => {
    const comValores = await podeVerValores(req);
    // Campos de proposta/cliente que a pessoa ligou no painel de colunas (?campos=cliente__cidcli,...): só entram na consulta os pedidos.
    const extras = extrasDaConsulta(FONTES_GESTAO_PROPOSTAS, req.query as Record<string, unknown>);
    const { com, interna } = consultaGestaoPropostas({ ...lerFiltrosTopo(req), escopoDepartamentos: acessoDe(req.res!).departamentos }, {
      conjunto: precisaCalcularConjunto(req.query as Record<string, unknown>),
      comValores,
      extras,
    });
    return {
      com,
      interna,
      fontes: FONTES_GESTAO_PROPOSTAS,
      colunas: [
        col.inteiro("codpro", { obrigatoria: true }),
        col.inteiro("codlev2"),
        col.texto("sitproLabel", { obrigatoria: true }),
        col.inteiro("numprj"),
        col.texto("cliente", { obrigatoria: true }),
        col.data("datret"),
        col.texto("despro"),
        col.texto("depexeLabel", { obrigatoria: true }),
        col.texto("forfatLabel", { obrigatoria: true }),
        // Lista composta ("A, B"): a aba "Valores" do funil não ajuda.
        col.texto("depcusrecLabel", { semValores: true }),
        col.texto("modproLabel", { obrigatoria: true }),
        // Nula quando a proposta não tem relacionada (ou ela não está no CaxHub).
        col.texto("modproRelacLabel"),
        col.inteiro("totalItens", { obrigatoria: true }),
        col.inteiro("totalRats", { obrigatoria: true }),
        col.inteiro("ratsBloqueando", { obrigatoria: true }),
        col.decimal("horasProposta", { obrigatoria: true }),
        col.decimal("horasRat", { obrigatoria: true }),
        col.decimal("saldoHoras", { obrigatoria: true }),
        col.decimal("horasFaturadas", { obrigatoria: true }),
        col.decimal("horasNaoFaturadas", { obrigatoria: true }),
        ...(comValores ? [col.decimal("valorFaturamento", { obrigatoria: true }), col.decimal("valorNaoFaturado", { obrigatoria: true })] : []),
        ...extras.colunas,
      ],
      ordemPadrao: ORDEM_PADRAO_GESTAO_PROPOSTAS,
      pageSizePadrao: 15,
      // Só exibição (não filtra nem ordena): a mudança de situação a caminho do Senior, uma consulta só para as chaves da página.
      decorar: async (linhas) => {
        if (linhas.length === 0) return linhas;
        const pendencias = await prisma.sincronizacaoPendenteProposta.findMany({
          where: { OR: linhas.map((l) => ({ codemp: l.codemp as number, codpro: l.codpro as number })) },
          orderBy: [{ codemp: "asc" }, { codpro: "asc" }, { id: "desc" }],
          distinct: ["codemp", "codpro"],
        });
        const porChave = new Map(pendencias.map((p) => [`${p.codemp}-${p.codpro}`, p]));
        return linhas.map((l) => {
          const p = porChave.get(`${l.codemp}-${l.codpro}`);
          // A última pendência já enviada não é mais "a caminho": a situação nova já está na linha.
          const aberta = p && p.status !== "enviado" ? p : null;
          return {
            ...l,
            pendenciaSituacao: aberta?.status ?? null,
            pendenciaSituacaoErro: aberta?.ultimoErro ?? null,
            // pendente sem falha real: só espera o ERP poder receber (porta ainda não publicada, ou escrita desligada neste ambiente).
            pendenciaSituacaoAguardando: aberta ? aberta.status === "pendente" && ehAvisoDeEspera(aberta.ultimoErro) : false,
            pendenciaSituacaoPara: aberta ? sitproLabel(aberta.sitproPara) : null,
          };
        });
      },
    };
  },
  "gestao-propostas",
);

// ---------- Lista filha: as RATs de UMA proposta ----------
// O caminho NÃO leva :codemp/:codpro de propósito: o PDF e o "Imprimir" remontam a URL a partir do caminho REGISTRADO (listaConsultavel.ts), então um
// caminho com parâmetro viraria literal. A proposta viaja em ?codemp=&codpro=, que a lista repassa à exportação.
// Reusa a consulta de "Meus Apontamentos" (domain/ratsListaSql.ts, com a regra de integração já guardada por teste de paridade), com
// visibilidade total: o recorte aqui é a PROPOSTA, não o consultor/departamento de quem olha — quem abre esta tela vê todas as RATs dela.
// Horas em MINUTOS (totalMinutos, minutosFaturaveis...), ao contrário da lista mestre (horas decimais).
registrarListaConsultavel(
  gestaoPropostasRouter,
  "/rats",
  async (req): Promise<ListaConsultavel> => {
    const codemp = Number(req.query.codemp);
    const codpro = Number(req.query.codpro);
    if (!Number.isInteger(codemp) || !Number.isInteger(codpro)) throw new ErroEntradaConsulta("Informe codemp e codpro da proposta.");
    if (!(await propostaNoEscopo(codemp, codpro, acessoDe(req.res!).departamentos))) throw new ErroEntradaConsulta("Proposta não encontrada", 404);
    const comValores = await podeVerValores(req);
    const filtros: FiltrosTopoRats = {
      codfors: [],
      sitrats: lerIds(req.query.sitrat) ?? [],
      busca: typeof req.query.busca === "string" ? req.query.busca : "",
      buscaItem: "",
      integracao: [],
      codemp,
      codpro,
    };
    const extras = extrasDaConsulta(FONTES_RATS, req.query as Record<string, unknown>);
    const { com, interna } = consultaRatsLista(
      { todas: true, codfor: null, depexes: [] },
      filtros,
      { conjunto: precisaCalcularConjuntoRats(req.query as Record<string, unknown>, filtros), comFaturamento: true, extras },
    );
    return {
      com,
      interna,
      fontes: FONTES_RATS,
      colunas: [
        col.inteiro("id", { obrigatoria: true }),
        col.inteiro("numrat"),
        col.data("datemi"),
        col.texto("sitratLabel", { obrigatoria: true, dominio: dominioDe(ROTULOS_SITRAT) }),
        col.texto("consultorNome", { obrigatoria: true }),
        col.texto("integracaoLabel", { obrigatoria: true, dominio: dominioDe(ROTULOS_INTEGRACAO) }),
        col.inteiro("totalItens", { obrigatoria: true }),
        col.inteiro("totalMinutos", { obrigatoria: true }),
        col.inteiro("minutosFaturaveis", { obrigatoria: true }),
        col.inteiro("minutosNaoFaturaveis", { obrigatoria: true }),
        ...(comValores ? [col.decimal("valorFaturamento", { obrigatoria: true }), col.decimal("valorNaoFaturado", { obrigatoria: true })] : []),
        ...extras.colunas,
      ],
      ordemPadrao: ORDEM_PADRAO_RATS,
      pageSizePadrao: 10,
      decorar: (linhas) =>
        linhas.map((l) => {
          const excluida = l.excluida === true;
          return {
            ...l,
            sitratTone: sitratToneEfetivo({ sitrat: l.sitrat as number | null, removidoEmSenior: excluida ? new Date(0) : null }),
            integracaoTone: integracaoErpTone(l.integracao as Parameters<typeof integracaoErpTone>[0]),
          };
        }),
    };
  },
  "gestao-propostas-rats",
);

// GET /opcoes-filtro — situações, departamentos e modalidades que os filtros do topo oferecem, sempre do domínio do backend (nunca lista fixa na tela).
gestaoPropostasRouter.get("/opcoes-filtro", (_req, res) => {
  const acesso = acessoDe(res);
  res.json({
    // Quem não pode mudar situação não vê as ações na tela (o backend recusa de qualquer forma, em pedirMudancaSituacao).
    podeMudarSituacao: acesso.podeMudarSituacao,
    situacoes: SITPRO_ORDER.map((sitpro) => ({ sitpro, label: sitproLabel(sitpro) })),
    // Líder: só os departamentos que gerencia.
    departamentos: Object.entries(DEPEXE_LABELS)
      .filter(([depexe]) => acesso.departamentos == null || acesso.departamentos.includes(Number(depexe)))
      .map(([depexe, label]) => ({ depexe: Number(depexe), label })),
    modalidades: Object.entries(MODPRO_LABELS).map(([modpro, label]) => ({ modpro: Number(modpro), label })),
  });
});

// ---------- Daqui para baixo, rotas com :param (depois das duas listas) ----------

interface ChaveProposta {
  codemp: number;
  codpro: number;
}

function lerChave(req: Request, res: Response): ChaveProposta | null {
  const codemp = Number(req.params.codemp);
  const codpro = Number(req.params.codpro);
  if (!Number.isInteger(codemp) || !Number.isInteger(codpro)) {
    res.status(400).json({ error: "Parâmetros inválidos" });
    return null;
  }
  return { codemp, codpro };
}

function erroInterno(res: Response, erro: unknown, rotulo: string) {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  console.error(`[gestao-propostas:${rotulo}]`, mensagem);
  res.status(500).json({ error: mensagem });
}

/** Traz do Senior a proposta, os itens, as atividades de consultor e as RATs (cabeçalhos e apontamentos) dela. Propaga o erro: quem chama responde 502. */
async function sincronizarProposta({ codemp, codpro }: ChaveProposta, opcoes: { comAtividades: boolean }) {
  const encontrada = await runPropostaSyncPorCodpro(codemp, codpro);
  const totalItens = await runPropostaItemSyncPorCodpro(codemp, codpro);
  const totalAtividades = opcoes.comAtividades ? await runAtividadeConsultorSyncPorCodpro(codemp, codpro) : 0;
  // Esta tela analisa RATs: sem elas aqui, "Horas em RAT" e o bloqueio do Finalizar ficariam com o espelho da madrugada. Os apontamentos
  // vêm DEPOIS do cabeçalho (RatItem.ratId depende dele).
  const totalRats = await runRatSyncPorCodpro(codemp, codpro);
  const totalItensRat = await runRatItemSyncPorCodpro(codemp, codpro);
  return { encontrada, totalItens, totalAtividades, totalRats, totalItensRat };
}

// POST /propostas/:codemp/:codpro/sincronizar — "Sinc. ERP" da linha e do campo de número digitado (que pode ser uma proposta que o CaxHub nunca viu;
// os syncs por codpro fazem upsert). Sem checagem de acesso por departamento: o requireRole do router já é o recorte.
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/sincronizar", async (req, res) => {
  try {
    const chave = lerChave(req, res);
    if (!chave) return;
    const { departamentos } = acessoDe(res);
    // Já conhecida e fora do recorte: 404 antes de qualquer chamada ao Senior.
    const jaExiste = (await prisma.proposta.count({ where: { codemp: chave.codemp, codpro: chave.codpro } })) > 0;
    if (jaExiste && !(await propostaNoEscopo(chave.codemp, chave.codpro, departamentos))) {
      res.status(404).json({ error: "Proposta não encontrada" });
      return;
    }
    try {
      const resultado = await sincronizarProposta(chave, { comAtividades: true });
      // Número que o CaxHub nunca tinha visto (Sinc. avulso): só devolve se, depois de trazida, ela está no recorte da pessoa.
      if (!jaExiste && resultado.encontrada && !(await propostaNoEscopo(chave.codemp, chave.codpro, departamentos))) {
        res.status(404).json({ error: "Proposta não encontrada" });
        return;
      }
      res.json({ ok: true, ...resultado });
    } catch (syncError) {
      const message = syncError instanceof Error ? syncError.message : String(syncError);
      res.status(502).json({ error: `Falha ao sincronizar com o ERP: ${message}` });
    }
  } catch (erro) {
    erroInterno(res, erro, "sincronizar");
  }
});

type AcaoSituacao = "finalizar" | "em-execucao" | "rejeitar" | "cancelar" | "declinar";

/**
 * As ações de situação da tela. `origens`: de que situação cada uma pode partir. `motivo`: pede o motivo (obsSit no Senior). Rejeitar, Cancelar e Declinar só partem de
 * Aprovada; Em Execução parte de Aprovada (iniciar a execução) ou de Executada (reabrir); Finalizar parte de Em Execução e não leva motivo (16/11/2026).
 */
const ACOES_SITUACAO: Record<AcaoSituacao, { tipo: TipoPendenciaSituacao; destino: number; origens: number[]; motivo: boolean }> = {
  finalizar: { tipo: TIPO_FINALIZAR_PROPOSTA, destino: SITPRO_EXECUTADA, origens: SITPRO_FINALIZAVEL, motivo: false },
  "em-execucao": { tipo: TIPO_REABRIR_EXECUCAO_PROPOSTA, destino: SITPRO_EM_EXECUCAO, origens: [SITPRO_APROVADA, SITPRO_EXECUTADA], motivo: true },
  rejeitar: { tipo: TIPO_REJEITAR_PROPOSTA, destino: SITPRO_REJEITADA, origens: [SITPRO_APROVADA], motivo: true },
  cancelar: { tipo: TIPO_CANCELAR_PROPOSTA, destino: SITPRO_CANCELADA, origens: [SITPRO_APROVADA], motivo: true },
  declinar: { tipo: TIPO_DECLINAR_PROPOSTA, destino: SITPRO_DECLINADA, origens: [SITPRO_APROVADA], motivo: true },
};

type ResultadoPreparo =
  | { ok: true; proposta: { sitpro: number | null }; destino: number; tipo: TipoPendenciaSituacao; obsSit: string | null }
  | { ok: false; status: 400 | 404 | 409 | 502; motivo: string };

/**
 * Valida a mudança de situação sem tocar `res` (devolve o motivo), na ordem da casa (rats.ts, aprovar/fechar): proposta existe → não foi excluída
 * no Senior → situação de origem exata → nada em voo → regra de negócio (Finalizar: nenhuma RAT Digitada ou Fechada). Antes de validar, traz a
 * proposta (e, no Finalizar, as RATs) do Senior: a validação vale contra o dado de agora, não contra o espelho da madrugada.
 */
async function prepararMudancaSituacao({ codemp, codpro }: ChaveProposta, acao: AcaoSituacao, motivo: string | null): Promise<ResultadoPreparo> {
  try {
    await runPropostaSyncPorCodpro(codemp, codpro);
    if (acao === "finalizar") {
      await runRatSyncPorCodpro(codemp, codpro);
      await runRatItemSyncPorCodpro(codemp, codpro);
    }
  } catch (erro) {
    const message = erro instanceof Error ? erro.message : String(erro);
    return { ok: false, status: 502, motivo: `Falha ao sincronizar com o ERP: ${message}` };
  }

  const proposta = await prisma.proposta.findUnique({
    where: { codemp_codpro: { codemp, codpro } },
    select: { sitpro: true, removidoEmSenior: true },
  });
  if (!proposta) return { ok: false, status: 404, motivo: "Proposta não encontrada" };
  if (proposta.removidoEmSenior != null) {
    return { ok: false, status: 400, motivo: "Esta proposta foi excluída no Senior — não é possível alterar a situação" };
  }

  const regra = ACOES_SITUACAO[acao];
  const atual = sitproLabel(proposta.sitpro);
  if (proposta.sitpro == null || !regra.origens.includes(proposta.sitpro)) {
    const permitidas = regra.origens.map((o) => sitproLabel(o)).join(" ou ");
    const oQue = acao === "finalizar" ? "finalizar" : `${acao === "em-execucao" ? "colocar Em Execução" : acao}`;
    return { ok: false, status: 400, motivo: `Só é possível ${oQue} uma proposta ${permitidas} (esta está ${atual})` };
  }

  const emVoo = await pendenciaDeSituacaoEmAndamento(codemp, codpro);
  if (emVoo) {
    return { ok: false, status: 409, motivo: "Já existe uma alteração de situação em andamento para esta proposta" };
  }

  if (acao === "finalizar") {
    // RATs Digitada/Fechada + sessões em curso + sessões pendentes de RAT: regra única em domain/impedimentosDeFinalizar.ts (a mesma do envio).
    const impedimento = mensagemDosImpedimentos(await buscarImpedimentosDeFinalizar(codemp, codpro));
    if (impedimento) return { ok: false, status: 409, motivo: impedimento };
  }

  return { ok: true, proposta, destino: regra.destino, tipo: regra.tipo, obsSit: motivo };
}

async function pedirMudancaSituacao(req: Request, res: Response, acao: AcaoSituacao) {
  try {
    if (!acessoDe(res).podeMudarSituacao) {
      res.status(403).json({ error: "Somente o administrador altera a situação da proposta" });
      return;
    }
    const chave = lerChave(req, res);
    if (!chave) return;
    const r = req as AuthenticatedRequest;
    const lido = lerMotivo((req.body as { motivo?: unknown } | undefined)?.motivo, ACOES_SITUACAO[acao].motivo);
    if (!lido.ok) {
      res.status(400).json({ error: lido.erro });
      return;
    }
    const preparo = await prepararMudancaSituacao(chave, acao, lido.motivo);
    if (!preparo.ok) {
      res.status(preparo.status).json({ error: preparo.motivo });
      return;
    }

    // Só a pendência: `propostas.sitpro` muda quando o Senior confirmar (outboxSeniorProposta.ts), nunca aqui.
    const pendenciaId = await enfileirarSituacaoProposta({
      codemp: chave.codemp,
      codpro: chave.codpro,
      tipo: preparo.tipo,
      sitproDe: preparo.proposta.sitpro,
      sitproPara: preparo.destino,
      obsSit: preparo.obsSit,
      usuarioId: r.user!.userId,
    });

    await criarEventoAuditoria({
      origem: "tela",
      usuarioId: r.user!.userId,
      codemp: chave.codemp,
      codpro: chave.codpro,
      entidadeTipo: ENTIDADES_AUDITORIA.PROPOSTA,
      entidadeId: entidadeIdProposta(chave.codemp, chave.codpro),
      entidadeRotulo: `Proposta ${chave.codemp}/${chave.codpro}`,
      eventoTipo: EVENTOS_AUDITORIA.PROPOSTA_SITUACAO_SOLICITADA,
      alteracoes: null,
      metadata: { tipo: preparo.tipo, de: sitproLabel(preparo.proposta.sitpro), para: sitproLabel(preparo.destino), motivo: preparo.obsSit, pendenciaId },
      correlationId: r.correlationId!,
    });

    res.json({
      ok: true,
      pendenciaId,
      // A situação ATUAL (ainda não mudou); a tela mostra "Aguardando ERP" até o Senior confirmar.
      sitpro: preparo.proposta.sitpro,
      sitproLabel: sitproLabel(preparo.proposta.sitpro),
      destino: preparo.destino,
      destinoLabel: sitproLabel(preparo.destino),
      envioLigado: envioDeSituacaoLigado(),
    });
  } catch (erro) {
    erroInterno(res, erro, acao);
  }
}

// POST /propostas/:codemp/:codpro/finalizar — sitpro 7 -> 8 (nenhuma RAT Digitada ou Fechada). Sem motivo.
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/finalizar", (req, res) => pedirMudancaSituacao(req, res, "finalizar"));
// As demais levam { motivo } no corpo (obrigatório, até 200 caracteres), enviado ao Senior em obsSit:
// POST .../em-execucao — sitpro 4 ou 8 -> 7 | .../rejeitar — 4 -> 5 | .../cancelar — 4 -> 6 | .../declinar — 4 -> 9.
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/em-execucao", (req, res) => pedirMudancaSituacao(req, res, "em-execucao"));
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/rejeitar", (req, res) => pedirMudancaSituacao(req, res, "rejeitar"));
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/cancelar", (req, res) => pedirMudancaSituacao(req, res, "cancelar"));
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/declinar", (req, res) => pedirMudancaSituacao(req, res, "declinar"));

// GET /propostas/:codemp/:codpro/situacao — a situação de agora e a última pendência de mudança, para a tela acompanhar (polling) depois da ação.
gestaoPropostasRouter.get("/propostas/:codemp/:codpro/situacao", async (req, res) => {
  try {
    const chave = lerChave(req, res);
    if (!chave) return;
    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: chave }, select: { sitpro: true } });
    if (!proposta || !(await propostaNoEscopo(chave.codemp, chave.codpro, acessoDe(res).departamentos))) {
      res.status(404).json({ error: "Proposta não encontrada" });
      return;
    }
    const pendencia = await prisma.sincronizacaoPendenteProposta.findFirst({ where: chave, orderBy: { id: "desc" } });
    res.json({
      sitpro: proposta.sitpro,
      sitproLabel: sitproLabel(proposta.sitpro),
      sitproTone: sitproTone(proposta.sitpro),
      envioLigado: envioDeSituacaoLigado(),
      pendencia: pendencia && {
        id: pendencia.id,
        tipo: pendencia.tipo,
        status: pendencia.status,
        tentativas: pendencia.tentativas,
        // Enquanto o ERP não pode receber, o "erro" é só o aviso de espera (ver `aguardando`): a tela mostra "Aguardando ERP", não falha.
        ultimoErro: pendencia.ultimoErro,
        aguardando: pendencia.status === "pendente" && ehAvisoDeEspera(pendencia.ultimoErro),
        sitproPara: pendencia.sitproPara,
        sitproParaLabel: sitproLabel(pendencia.sitproPara),
        criadoEm: pendencia.criadoEm,
        processadoEm: pendencia.processadoEm,
      },
    });
  } catch (erro) {
    erroInterno(res, erro, "situacao");
  }
});

// ---------- Histórico da proposta (15/12/2026) ----------
// O que foi alinhado com o cliente ou passado ao suporte: registro com tipo (cadastro do admin), alvos do cronograma e consultores, e, no mesmo
// salvamento, a alteração de Status, Prioridade, Previsão de Entrega e Histórico da proposta (campos do CaxHub: o sync não os sobrescreve, ver
// CAMPOS_DO_CAXHUB). 100% CaxHub: nada é lido nem gravado na USU_TE777PROOB. Quem vê a tela registra, no recorte que já tem; registro salvo não se
// edita nem se exclui.

type RegistroComRelacoes = Prisma.PropostaHistoricoGetPayload<{ include: { tipo: true; alvos: true; consultores: true } }>;

function registroParaResposta(r: RegistroComRelacoes, alvosRemovidos: Set<string>) {
  return {
    id: r.id,
    tipo: { id: r.tipo.id, nome: r.tipo.nome },
    texto: r.texto,
    alteracoes: r.alteracoes,
    criadoPorNome: r.criadoPorNome,
    criadoEm: r.criadoEm,
    alvos: r.alvos.map((a) => ({
      id: a.id,
      tipoAlvo: a.tipoAlvo,
      rotulo: a.rotulo,
      // Nó apagado do cronograma (a FK virou nula) ou item que saiu da proposta: o rótulo copiado continua, a tela marca "removido".
      removido: a.tipoAlvo === "item" ? alvosRemovidos.has(`item:${a.seqite}`) : a.estruturaAtividadeId == null,
    })),
    consultores: r.consultores.map((c) => ({ codfor: c.codfor, nome: c.nome, responsabilidade: c.responsabilidade })),
  };
}

async function itensRemovidosDe({ codemp, codpro }: ChaveProposta, registros: RegistroComRelacoes[]): Promise<Set<string>> {
  const seqites = [...new Set(registros.flatMap((r) => r.alvos.filter((a) => a.tipoAlvo === "item" && a.seqite != null).map((a) => a.seqite as number)))];
  if (seqites.length === 0) return new Set();
  const vivos = await prisma.propostaItem.findMany({ where: { codemp, codpro, seqite: { in: seqites }, removidoEmSenior: null }, select: { seqite: true } });
  const vivosSet = new Set(vivos.map((i) => i.seqite));
  return new Set(seqites.filter((s) => !vivosSet.has(s)).map((s) => `item:${s}`));
}

const INCLUDE_REGISTRO = { tipo: true, alvos: { orderBy: { id: "asc" as const } }, consultores: { orderBy: { nome: "asc" as const } } };

/** Proposta existente e dentro do recorte da pessoa; senão responde 404 e devolve null. */
async function propostaDoHistorico(chave: ChaveProposta, res: Response) {
  const proposta = await prisma.proposta.findUnique({
    where: { codemp_codpro: chave },
    select: { stapro: true, pripro: true, preent: true, hispro: true, removidoEmSenior: true },
  });
  if (!proposta || !(await propostaNoEscopo(chave.codemp, chave.codpro, acessoDe(res).departamentos))) {
    res.status(404).json({ error: "Proposta não encontrada" });
    return null;
  }
  return proposta;
}

function camposDaProposta(bruto: { stapro: number | null; pripro: number | null; preent: Date | null; hispro: string | null }) {
  const p = normalizarCamposAtuais(bruto);
  return {
    stapro: p.stapro,
    staproLabel: staproLabel(p.stapro),
    pripro: p.pripro,
    priproLabel: priproLabel(p.pripro),
    preent: dataParaIso(p.preent),
    hispro: p.hispro,
  };
}

// GET /propostas/:codemp/:codpro/historico — a linha do tempo (mais novo primeiro) e os valores de agora dos 4 campos.
gestaoPropostasRouter.get("/propostas/:codemp/:codpro/historico", async (req, res) => {
  try {
    const chave = lerChave(req, res);
    if (!chave) return;
    const proposta = await propostaDoHistorico(chave, res);
    if (!proposta) return;
    const registros = await prisma.propostaHistorico.findMany({
      where: chave,
      include: INCLUDE_REGISTRO,
      orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    });
    const removidos = await itensRemovidosDe(chave, registros);
    res.json({ proposta: camposDaProposta(proposta), registros: registros.map((r) => registroParaResposta(r, removidos)) });
  } catch (erro) {
    erroInterno(res, erro, "historico-listar");
  }
});

const rotuloDoItem = (seqite: number, despro: string | null) => {
  const texto = (despro ?? "").replace(/\s+/g, " ").trim();
  return `Item ${seqite}${texto ? ` — ${texto.length > 120 ? `${texto.slice(0, 117)}...` : texto}` : ""}`;
};

// GET /propostas/:codemp/:codpro/historico/opcoes — o que o formulário oferece: tipos ativos, alvos do cronograma (lista achatada, a tela monta a árvore),
// consultores (os alocados na proposta primeiro) e os domínios de Status e Prioridade (sempre do backend, nunca lista fixa na tela).
gestaoPropostasRouter.get("/propostas/:codemp/:codpro/historico/opcoes", async (req, res) => {
  try {
    const chave = lerChave(req, res);
    if (!chave) return;
    if (!(await propostaDoHistorico(chave, res))) return;

    const [tipos, itens, nos, posicoes, alocacoes, consultoresBrutos] = await Promise.all([
      prisma.propostaHistoricoTipo.findMany({ where: { ativo: true }, orderBy: [{ ordem: "asc" }, { nome: "asc" }], select: { id: true, nome: true, descricao: true } }),
      prisma.propostaItem.findMany({ where: { ...chave, removidoEmSenior: null }, orderBy: { seqite: "asc" }, select: { seqite: true, despro: true } }),
      prisma.estruturaAtividade.findMany({ where: chave, orderBy: [{ ordem: "asc" }, { id: "asc" }], select: { id: true, parentId: true, seqite: true, tipo: true, nome: true, ordem: true } }),
      prisma.propostaItemPosicao.findMany({ where: chave, select: { seqite: true, parentId: true } }),
      prisma.atividadeConsultor.findMany({ where: { ...chave, sitreg: "A" }, select: { codfor: true }, distinct: ["codfor"] }),
      prisma.consultor.findMany({ where: { sitfor: "A", removidoEmSenior: null, codfor: { not: null } }, select: { codfor: true, nomcom: true, nomfor: true } }),
    ]);

    const seqitesVivos = new Set(itens.map((i) => i.seqite));
    const paiDoItem = new Map(posicoes.map((p) => [p.seqite, p.parentId]));
    const alvos = [
      ...itens.map((i) => ({
        chave: `item:${i.seqite}`,
        tipoAlvo: "item" as const,
        seqite: i.seqite,
        estruturaAtividadeId: null,
        parentKey: paiDoItem.has(i.seqite) ? `no:${paiDoItem.get(i.seqite)}` : null,
        rotulo: rotuloDoItem(i.seqite, i.despro),
        ordem: i.seqite,
      })),
      // Pasta raiz (seqite nulo) e nós ligados a um item vivo; o que pendura num item removido do Senior some, como no Cronograma.
      ...nos
        .filter((n) => n.seqite == null || seqitesVivos.has(n.seqite))
        .map((n) => ({
          chave: `no:${n.id}`,
          tipoAlvo: (n.seqite == null ? "pasta_raiz" : n.tipo === "atividade" ? "atividade" : "pasta") as "pasta_raiz" | "pasta" | "atividade",
          seqite: n.seqite,
          estruturaAtividadeId: n.id,
          parentKey: n.parentId != null ? `no:${n.parentId}` : n.seqite != null ? `item:${n.seqite}` : null,
          rotulo: n.nome,
          ordem: n.ordem,
        })),
    ];

    const alocados = new Set(alocacoes.map((a) => a.codfor));
    const porCodfor = new Map<number, { codfor: number; nome: string; alocadoNaProposta: boolean }>();
    for (const c of consultoresBrutos) {
      if (c.codfor == null || porCodfor.has(c.codfor)) continue;
      porCodfor.set(c.codfor, { codfor: c.codfor, nome: nomeConsultor(c), alocadoNaProposta: alocados.has(c.codfor) });
    }
    const consultores = [...porCodfor.values()].sort((a, b) => Number(b.alocadoNaProposta) - Number(a.alocadoNaProposta) || a.nome.localeCompare(b.nome, "pt-BR"));

    res.json({
      tipos,
      alvos,
      consultores,
      status: Object.entries(STAPRO_LABELS).map(([valor, label]) => ({ valor: Number(valor), label })),
      prioridades: Object.entries(PRIPRO_LABELS).map(([valor, label]) => ({ valor: Number(valor), label })),
      limites: { texto: LIMITE_TEXTO, responsabilidade: LIMITE_RESPONSABILIDADE, hispro: LIMITE_HISPRO },
    });
  } catch (erro) {
    erroInterno(res, erro, "historico-opcoes");
  }
});

// POST /propostas/:codemp/:codpro/historico — cria o registro e, se algum dos 4 campos mudou, altera a proposta, tudo numa transação só.
// Os rótulos de alvos e consultores são relidos do banco (nunca o que a tela mandou). Não há PUT nem DELETE: o histórico só cresce.
gestaoPropostasRouter.post("/propostas/:codemp/:codpro/historico", async (req, res) => {
  try {
    const chave = lerChave(req, res);
    if (!chave) return;
    const proposta = await propostaDoHistorico(chave, res);
    if (!proposta) return;

    const lido = lerRegistro(req.body);
    if (!lido.ok) {
      res.status(400).json({ error: lido.erro });
      return;
    }
    const pedido = lido.dados;

    const tipo = await prisma.propostaHistoricoTipo.findUnique({ where: { id: pedido.tipoId } });
    if (!tipo || !tipo.ativo) {
      res.status(400).json({ error: "Tipo de informação inválido ou inativo" });
      return;
    }

    // Alvos: precisam ser desta proposta e do tipo declarado.
    const idsDosNos = pedido.alvos.filter((a) => a.tipoAlvo !== "item").map((a) => a.estruturaAtividadeId as number);
    const nos = idsDosNos.length
      ? await prisma.estruturaAtividade.findMany({ where: { id: { in: idsDosNos }, ...chave }, select: { id: true, seqite: true, tipo: true, nome: true } })
      : [];
    const noPorId = new Map(nos.map((n) => [n.id, n]));
    const seqitesPedidos = pedido.alvos.filter((a) => a.tipoAlvo === "item").map((a) => a.seqite as number);
    const itens = seqitesPedidos.length
      ? await prisma.propostaItem.findMany({ where: { ...chave, seqite: { in: seqitesPedidos }, removidoEmSenior: null }, select: { seqite: true, despro: true } })
      : [];
    const itemPorSeqite = new Map(itens.map((i) => [i.seqite, i]));

    const alvosParaGravar: { tipoAlvo: string; seqite: number | null; estruturaAtividadeId: number | null; rotulo: string }[] = [];
    for (const a of pedido.alvos) {
      if (a.tipoAlvo === "item") {
        const item = itemPorSeqite.get(a.seqite as number);
        if (!item) {
          res.status(400).json({ error: "Há um item do cronograma que não pertence a esta proposta" });
          return;
        }
        alvosParaGravar.push({ tipoAlvo: "item", seqite: item.seqite, estruturaAtividadeId: null, rotulo: rotuloDoItem(item.seqite, item.despro).slice(0, 200) });
        continue;
      }
      const no = noPorId.get(a.estruturaAtividadeId as number);
      const tipoCerto = no && (a.tipoAlvo === "atividade" ? no.tipo === "atividade" : a.tipoAlvo === "pasta_raiz" ? no.tipo === "pasta" && no.seqite == null : no.tipo === "pasta" && no.seqite != null);
      if (!no || !tipoCerto) {
        res.status(400).json({ error: "Há um alvo do cronograma que não pertence a esta proposta" });
        return;
      }
      alvosParaGravar.push({ tipoAlvo: a.tipoAlvo, seqite: no.seqite, estruturaAtividadeId: no.id, rotulo: no.nome.slice(0, 200) });
    }

    // Consultores: cada codfor precisa existir no cadastro.
    const codfors = pedido.consultores.map((c) => c.codfor);
    const cadastro = codfors.length
      ? await prisma.consultor.findMany({ where: { codfor: { in: codfors }, removidoEmSenior: null }, select: { codfor: true, nomcom: true, nomfor: true } })
      : [];
    const nomePorCodfor = new Map(cadastro.filter((c) => c.codfor != null).map((c) => [c.codfor as number, nomeConsultor(c)]));
    if (codfors.some((c) => !nomePorCodfor.has(c))) {
      res.status(400).json({ error: "Há um consultor que não está no cadastro" });
      return;
    }

    const diff = diffCamposProposta(proposta, pedido.campos);
    const usuarioId = (req as AuthenticatedRequest).user!.userId;
    const usuario = await prisma.user.findUnique({ where: { id: usuarioId }, select: { nome: true } });
    const correlationId = (req as AuthenticatedRequest).correlationId ?? randomUUID();
    const entidadeId = entidadeIdProposta(chave.codemp, chave.codpro);
    const entidadeRotulo = `Proposta ${chave.codemp}/${chave.codpro}`;

    const criado = await prisma.$transaction(async (tx) => {
      const registro = await tx.propostaHistorico.create({
        data: {
          ...chave,
          tipoId: tipo.id,
          texto: pedido.texto,
          alteracoes: diff.algumaMudanca ? (diff.alteracoes as unknown as Prisma.InputJsonValue) : undefined,
          criadoPorId: usuarioId,
          criadoPorNome: (usuario?.nome ?? `Usuário ${usuarioId}`).slice(0, 150),
          alvos: { create: alvosParaGravar },
          consultores: { create: pedido.consultores.map((c) => ({ codfor: c.codfor, nome: (nomePorCodfor.get(c.codfor) as string).slice(0, 150), responsabilidade: c.responsabilidade })) },
        },
        include: INCLUDE_REGISTRO,
      });
      if (diff.algumaMudanca) {
        await tx.proposta.update({ where: { codemp_codpro: chave }, data: diff.novos });
        await criarEventoAuditoria(
          {
            origem: "tela",
            usuarioId,
            codemp: chave.codemp,
            codpro: chave.codpro,
            entidadeTipo: ENTIDADES_AUDITORIA.PROPOSTA,
            entidadeId,
            entidadeRotulo,
            eventoTipo: EVENTOS_AUDITORIA.PROPOSTA_ALTERADA,
            alteracoes: diff.alteracoes,
            metadata: { origemTela: "historico", historicoId: registro.id },
            correlationId,
          },
          tx,
        );
      }
      await criarEventoAuditoria(
        {
          origem: "tela",
          usuarioId,
          codemp: chave.codemp,
          codpro: chave.codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.PROPOSTA,
          entidadeId,
          entidadeRotulo,
          eventoTipo: EVENTOS_AUDITORIA.PROPOSTA_HISTORICO_REGISTRADO,
          alteracoes: null,
          metadata: { historicoId: registro.id, tipo: tipo.nome, alvos: alvosParaGravar.length, consultores: pedido.consultores.length },
          correlationId,
        },
        tx,
      );
      return registro;
    });

    const depois = await prisma.proposta.findUnique({ where: { codemp_codpro: chave }, select: { stapro: true, pripro: true, preent: true, hispro: true } });
    res.status(201).json({ registro: registroParaResposta(criado, new Set()), proposta: camposDaProposta(depois ?? proposta) });
  } catch (erro) {
    erroInterno(res, erro, "historico-registrar");
  }
});

// ---------- Cadastro dos tipos de registro (só admin) ----------
function exigirAdmin(req: Request, res: Response, next: NextFunction): void {
  if ((req as AuthenticatedRequest).user!.role !== "admin") {
    res.status(403).json({ error: "Sem permissão para acessar este recurso" });
    return;
  }
  next();
}

const CAMPOS_TIPO_HISTORICO: Record<string, string> = { nome: "Nome", descricao: "Descrição", ativo: "Ativo", ordem: "Ordem" };

function lerTipoHistorico(b: Record<string, unknown>): { ok: true; dados: { nome: string; descricao: string | null; ativo: boolean; ordem: number } } | { ok: false; erro: string } {
  const nome = typeof b.nome === "string" ? b.nome.trim() : "";
  if (nome === "") return { ok: false, erro: "Informe o nome do tipo" };
  if (nome.length > 80) return { ok: false, erro: "O nome aceita até 80 caracteres" };
  const descricao = typeof b.descricao === "string" ? b.descricao.trim() : "";
  if (descricao.length > 250) return { ok: false, erro: "A descrição aceita até 250 caracteres" };
  const ordem = b.ordem === undefined || b.ordem === null || b.ordem === "" ? 0 : Number(b.ordem);
  if (!Number.isInteger(ordem) || ordem < 0 || ordem > 9999) return { ok: false, erro: "A ordem deve ser um número inteiro entre 0 e 9999" };
  return { ok: true, dados: { nome, descricao: descricao === "" ? null : descricao, ativo: b.ativo === undefined ? true : b.ativo === true, ordem } };
}

function tipoParaResposta(t: { id: number; nome: string; descricao: string | null; ativo: boolean; ordem: number; _count: { registros: number } }) {
  return { id: t.id, nome: t.nome, descricao: t.descricao, ativo: t.ativo, ordem: t.ordem, emUso: t._count.registros };
}

const nomeDoTipoEmUso = (nome: string, ignorarId?: number) =>
  prisma.propostaHistoricoTipo.findFirst({ where: { nome: { equals: nome, mode: "insensitive" }, ...(ignorarId ? { id: { not: ignorarId } } : {}) }, select: { id: true } });

function auditarTipo(req: Request, eventoTipo: (typeof EVENTOS_AUDITORIA)[keyof typeof EVENTOS_AUDITORIA], tipo: { id: number; nome: string }, alteracoes: Record<string, DiffEntry> | null, tx: Pick<typeof prisma, "auditEvento">) {
  const r = req as AuthenticatedRequest;
  return criarEventoAuditoria(
    {
      origem: "tela",
      usuarioId: r.user!.userId,
      entidadeTipo: ENTIDADES_AUDITORIA.PROPOSTA_HISTORICO_TIPO,
      entidadeId: String(tipo.id),
      entidadeRotulo: `Tipo de registro ${tipo.nome}`,
      eventoTipo,
      alteracoes,
      correlationId: r.correlationId ?? randomUUID(),
    },
    tx,
  );
}

gestaoPropostasRouter.get("/historico-tipos", exigirAdmin, async (_req, res) => {
  try {
    const tipos = await prisma.propostaHistoricoTipo.findMany({ include: { _count: { select: { registros: true } } }, orderBy: [{ ordem: "asc" }, { nome: "asc" }] });
    res.json({ tipos: tipos.map(tipoParaResposta) });
  } catch (erro) {
    erroInterno(res, erro, "historico-tipos-listar");
  }
});

gestaoPropostasRouter.post("/historico-tipos", exigirAdmin, async (req, res) => {
  try {
    const lido = lerTipoHistorico((req.body ?? {}) as Record<string, unknown>);
    if (!lido.ok) {
      res.status(400).json({ error: lido.erro });
      return;
    }
    if (await nomeDoTipoEmUso(lido.dados.nome)) {
      res.status(409).json({ error: "Já existe um tipo com este nome" });
      return;
    }
    const criado = await prisma.$transaction(async (tx) => {
      const t = await tx.propostaHistoricoTipo.create({ data: { ...lido.dados, criadoPorId: (req as AuthenticatedRequest).user!.userId }, include: { _count: { select: { registros: true } } } });
      await auditarTipo(req, EVENTOS_AUDITORIA.PROPOSTA_HISTORICO_TIPO_CRIADO, t, diffCampos(CAMPOS_TIPO_HISTORICO, null, paraDiff({ ...lido.dados })).alteracoes, tx);
      return t;
    });
    res.status(201).json({ tipo: tipoParaResposta(criado) });
  } catch (erro) {
    erroInterno(res, erro, "historico-tipos-criar");
  }
});

gestaoPropostasRouter.put("/historico-tipos/:id", exigirAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const atual = Number.isInteger(id) ? await prisma.propostaHistoricoTipo.findUnique({ where: { id } }) : null;
    if (!atual) {
      res.status(404).json({ error: "Tipo não encontrado" });
      return;
    }
    const lido = lerTipoHistorico((req.body ?? {}) as Record<string, unknown>);
    if (!lido.ok) {
      res.status(400).json({ error: lido.erro });
      return;
    }
    if (await nomeDoTipoEmUso(lido.dados.nome, atual.id)) {
      res.status(409).json({ error: "Já existe um tipo com este nome" });
      return;
    }
    const diff = diffCampos(CAMPOS_TIPO_HISTORICO, paraDiff({ nome: atual.nome, descricao: atual.descricao, ativo: atual.ativo, ordem: atual.ordem }), paraDiff({ ...lido.dados }));
    const salvo = await prisma.$transaction(async (tx) => {
      const t = await tx.propostaHistoricoTipo.update({ where: { id: atual.id }, data: lido.dados, include: { _count: { select: { registros: true } } } });
      if (diff.algumaMudanca) await auditarTipo(req, EVENTOS_AUDITORIA.PROPOSTA_HISTORICO_TIPO_ALTERADO, t, diff.alteracoes, tx);
      return t;
    });
    res.json({ tipo: tipoParaResposta(salvo) });
  } catch (erro) {
    erroInterno(res, erro, "historico-tipos-alterar");
  }
});

gestaoPropostasRouter.delete("/historico-tipos/:id", exigirAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const atual = Number.isInteger(id) ? await prisma.propostaHistoricoTipo.findUnique({ where: { id }, include: { _count: { select: { registros: true } } } }) : null;
    if (!atual) {
      res.status(404).json({ error: "Tipo não encontrado" });
      return;
    }
    if (atual._count.registros > 0) {
      res.status(409).json({ error: "Este tipo já tem registros: inative em vez de excluir" });
      return;
    }
    await prisma.$transaction(async (tx) => {
      await tx.propostaHistoricoTipo.delete({ where: { id: atual.id } });
      await auditarTipo(req, EVENTOS_AUDITORIA.PROPOSTA_HISTORICO_TIPO_EXCLUIDO, atual, null, tx);
    });
    res.json({ ok: true });
  } catch (erro) {
    erroInterno(res, erro, "historico-tipos-excluir");
  }
});
