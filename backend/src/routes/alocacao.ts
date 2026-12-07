import { Router } from "express";
import { requireAuth, AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { registrarListaEmMemoria } from "./listaEmMemoria";
import type { ColunaMemoria } from "../consultas/listaEmMemoria";
import { ErroEntradaConsulta } from "../consultas/consultaColunas";
import { depexeLabel, modproLabel, sitproLabel, sitproTone, SITPRO_ALOCAVEL } from "../domain/propostasDominio";
import {
  resolverContextoConsultor,
  podeExecutarAcao,
  departamentosComTime,
  gerenciaDepartamento,
  AcaoProjeto,
  ContextoConsultor,
  podeAprovarConfiguracaoProposta,
} from "../domain/contextoProjeto";
import { truncarNomeEstrutura } from "../domain/estruturaAtividadeDominio";
import {
  AlocacaoReajustada,
  carregarArvoreDatas,
  chaveItem,
  chaveNo,
  limitesHerdados,
  montarOperacoesAjuste,
  normalizarDataEntrada,
  paraDate,
  paraIso,
  planejarAlteracao,
  validarNaFaixa,
} from "../domain/datasCronograma";
import { gerarPdfDaPagina, RelatorioPdfError } from "../lib/relatorioPdf";
import { enfileirar, processarFilaSincronizacao, reprocessar, reviverCriacaoInvalida } from "../sync/outboxSenior";
import { FILTRO_SEM_EDICAO_SUBSTITUIDA } from "../sync/regrasFilaSenior";
import { runPropostaSyncPorCodpro } from "../sync/propostaSync";
import { runPropostaItemSyncPorCodpro } from "../sync/propostaItemSync";
import { runAtividadeConsultorSyncPorCodpro } from "../sync/atividadeConsultorSync";
import { TIP_EVE_ALTERAR, TIP_EVE_EXCLUIR, TIP_EVE_INCLUIR } from "../soap/client";
import { criarEventoAuditoria, criarEventosDeData, diffCampos, paraDiff } from "../audit/registrarEvento";
import { CAMPOS_AUDITADOS_ALOCACAO, CAMPOS_AUDITADOS_ATIVIDADE_DATAS } from "../audit/camposAuditados";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA } from "../audit/taxonomia";
import { entidadeIdAtividade, entidadeIdProposta } from "../audit/identidadeEntidade";
import { filtroRatItemRealizado, calcularIntegracaoErp, integracaoErpLabel, integracaoErpTone, type IntegracaoErpStatus } from "../domain/ratDominio";
import {
  configBloqueioProposta,
  configBloqueioPropostasEmLote,
  resolverBloqueioComConfig,
} from "../domain/bloqueioApontamento";
import { formatarMinutos, saldoDaAtividade } from "../domain/tetoAtividade";
import { garantirDataPrevistaFimItem } from "../domain/encerramentoItem";
import { Prisma, AtividadeConsultor } from "@prisma/client";

// Área de alocação: o Líder Técnico (Gestor) distribui as horas de um item de proposta
// entre um ou mais consultores do próprio time (AtividadeConsultor = "Distribuição
// Atividades por Consultor" no Senior — já suporta N linhas por item, uma por consultor).
// Só admin e Líder Técnico têm acesso; Consultor/Comercial não enxergam essa tela.
export const alocacaoRouter = Router();
alocacaoRouter.use(requireAuth);

function parseIdsParam(value: unknown): number[] | null {
  if (typeof value !== "string" || value === "") return null;
  const ids = value
    .split(",")
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n));
  return ids.length > 0 ? ids : null;
}

function handleError(res: import("express").Response, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[alocacao:${label}]`, message);
  res.status(500).json({ error: message });
}

async function contextoDoUsuario(req: AuthenticatedRequest) {
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return null;
  const contexto = await resolverContextoConsultor(user.email);
  return { user, contexto, role: req.user!.role as string };
}

// Datas de uma alocação mudaram porque as da atividade mudaram (edição direta ou ajuste em
// cascata de um pai): audita cada mudança e reenvia ao Senior. Sempre DEPOIS do commit — o envio é
// imediato (ver enfileirar), então só pode sair com o dado já gravado.
async function auditarEEnviarDatasAlocacoes(alocacoes: AlocacaoReajustada[], usuarioId: number, correlationId: string) {
  for (const { antes, inicio, fim } of alocacoes) {
    await Promise.all(
      criarEventosDeData(
        CAMPOS_AUDITADOS_ATIVIDADE_DATAS,
        { dataPrevistaInicio: antes.dataPrevistaInicio, dataPrevistaFim: antes.dataPrevistaFim },
        { dataPrevistaInicio: inicio, dataPrevistaFim: fim },
        {
          origem: "tela",
          usuarioId,
          codemp: antes.codemp,
          codpro: antes.codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
          entidadeId: entidadeIdAtividade(antes.id),
          entidadeRotulo: `Alocação — Item ${antes.seqite} da Proposta ${antes.codemp}/${antes.codpro}`,
          correlationId,
        }
      )
    );
    await enfileirar(antes.id, "editar_atividade", {
      codemp: antes.codemp,
      codpro: antes.codpro,
      seqite: antes.seqite,
      codfor: antes.codfor,
      qtdhor: antes.qtdhor,
      fasid: antes.fasid,
      dataPrevistaInicio: inicio?.toISOString() ?? null,
      dataPrevistaFim: fim?.toISOString() ?? null,
      tipEve: TIP_EVE_ALTERAR,
    });
  }
}

// Departamentos que o usuário pode gerenciar nesta área — Líder Técnico só os que
// gerencia; qualquer outro papel, nenhum. Admin recebe a união dos depexe distintos das
// DUAS tabelas: o escopo padrão da tela olha Proposta.depexe e o de compartilhadas olha
// PropostaItem.depexe, então tirar só de uma delas deixaria admin sem enxergar propostas
// de um departamento que não aparece na outra.
// Todos os departamentos EM USO — a união dos depexe distintos das duas tabelas. É o que o
// admin enxerga. Função à parte porque tem um segundo consumidor: a exceção do Comercial em
// departamentosAlocaveisNoItem (ver lá).
async function departamentosEmUso(): Promise<number[]> {
  // `groupBy` (DISTINCT no banco) e não `findMany({ distinct })`: o `distinct` do Prisma traz TODAS as linhas
  // (~10,8 mil itens) e deduplica em memória — ~40 ms em toda requisição de admin desta tela.
  const [deItens, dePropostas] = await Promise.all([
    prisma.propostaItem.groupBy({ by: ["depexe"], where: { depexe: { not: null } } }),
    prisma.proposta.groupBy({ by: ["depexe"], where: { depexe: { not: null } } }),
  ]);
  return [...new Set([...deItens, ...dePropostas].map((d) => d.depexe as number))];
}

async function departamentosPermitidos(role: string, contexto: Awaited<ReturnType<typeof resolverContextoConsultor>>) {
  if (role === "admin") return departamentosEmUso();
  return contexto.departamentosGerenciados;
}

// ---------------------------------------------------------------------------------
// Escopo da tela de Alocação: quais propostas o gestor enxerga.
//
// São DOIS caminhos, e o campo consultado é diferente em cada um:
//
//   próprias      -> Proposta.depexe está nos meus departamentos. É a lista padrão.
//   compartilhada -> Proposta.depexe é de OUTRO departamento, mas algum PropostaItem
//                    dela está num dos meus. Só aparece com o filtro ligado.
//
// Os dois são disjuntos de propósito: uma proposta própria nunca é "compartilhada". A
// leitura inclusiva (qualquer proposta com item meu) foi medida e devolve exatamente a
// mesma lista do padrão para os gestores reais — o filtro não filtraria nada.
//
// Uma vez que a proposta entra, ela entra INTEIRA: todos os itens aparecem e os
// agregados somam a proposta toda, não só a fatia do meu departamento. Ver/alocar são
// coisas diferentes — a permissão de alocar continua por item (podeExecutarAcao com o
// depexe DO ITEM), então item de outro departamento aparece somente-leitura.
// ---------------------------------------------------------------------------------

type OrigemEscopo = "propria" | "compartilhada";

// Classifica uma proposta contra os departamentos informados. `null` = fora do escopo.
function origemDaProposta(
  propostaDepexe: number | null,
  depexesDosItens: Set<number>,
  permitidos: number[]
): OrigemEscopo | null {
  if (propostaDepexe != null && permitidos.includes(propostaDepexe)) return "propria";
  for (const dep of depexesDosItens) if (permitidos.includes(dep)) return "compartilhada";
  return null;
}

// Guarda de acesso das rotas de detalhe (itens, consultores, cronograma). Mesma regra da
// lista, para não haver proposta que aparece na listagem e dá 403 ao abrir.
async function podeVerProposta(permitidos: number[], codemp: number, codpro: number): Promise<boolean> {
  if (permitidos.length === 0) return false;
  const [proposta, itens] = await Promise.all([
    prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } }, select: { depexe: true } }),
    prisma.propostaItem.findMany({ where: { codemp, codpro, depexe: { not: null } }, distinct: ["depexe"], select: { depexe: true } }),
  ]);
  if (!proposta) return false;
  const depsItens = new Set(itens.map((i) => i.depexe as number));
  return origemDaProposta(proposta.depexe, depsItens, permitidos) != null;
}

// Ações no nível da proposta inteira (pasta raiz, agrupar/soltar item) não têm um único
// depexe pra checar contra podeExecutarAcao — uma pasta raiz pode reunir itens de
// departamentos diferentes. Vale a mesma regra de escopo da listagem: quem enxerga a
// proposta organiza a estrutura dela.
//
// Antes olhava só os itens, e isso virou um beco sem saída com o escopo novo: existem 6
// propostas cujo Proposta.depexe é de um departamento que não aparece em nenhum item
// dela (ex.: 1-8605, de Consultoria HCM, com todos os itens em Consultoria ERP). O dono
// passaria a vê-la como própria e não poderia fazer NADA nela.
//
// Organizar a estrutura não é alocar: distribuir horas para um consultor continua sendo
// decidido item a item por podeExecutarAcao, com o depexe DO ITEM.
// Exportada (02/09/2026) pra o router de solicitação de configuração da proposta
// (routes/solicitacoesConfigProposta.ts) usar a MESMA regra de "quem pode PEDIR" que esta
// tela usa pra tudo mais — mesmo precedente de solicitacoesApontamento.ts importando
// criarSessaoManualPendente de ./apontamentos.
export async function podeGerenciarProposta(
  role: string,
  contexto: Awaited<ReturnType<typeof resolverContextoConsultor>>,
  codemp: number,
  codpro: number
): Promise<boolean> {
  const permitidos = await departamentosPermitidos(role, contexto);
  return podeVerProposta(permitidos, codemp, codpro);
}

// Decisão sobre UM item da proposta — criar/editar/excluir estrutura e alocação. Ponto
// único: antes cada rota chamava podeExecutarAcao solta com o depexe do item, e a regra
// abaixo teria de ser repetida em nove lugares.
//
// Além do departamento DO ITEM, vale o departamento DA PROPOSTA (02/08/2026): quem
// gerencia o departamento dono da proposta alcança todos os itens dela, inclusive os de
// outro departamento. É como o Senior já se comporta — na proposta 1-8480 (Processo
// Interno) os itens de Desenvolvimento, Administrativo e HCM já vieram de lá com alocação
// do gestor da proposta, e o CaxHub mostrava essas linhas enquanto proibia criar novas.
//
// `gerenciaDepartamento` já resolve admin sozinha — não repetir a checagem de papel aqui.
function podeMexerNoItem(
  role: string,
  contexto: ContextoConsultor,
  acao: AcaoProjeto,
  itemDepexe: number | null,
  propostaDepexe: number | null,
  codfor = 0
): boolean {
  if (itemDepexe == null) return false;
  if (podeExecutarAcao(role, contexto, acao, { depexe: itemDepexe, codfor })) return true;
  return propostaDepexe != null && gerenciaDepartamento(role, contexto, propostaDepexe);
}

async function depexeDaProposta(codemp: number, codpro: number): Promise<number | null> {
  const p = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } }, select: { depexe: true } });
  return p?.depexe ?? null;
}

// Departamentos de onde se pode tirar consultor para um item: o do item mais os que o
// usuário gerencia. Fonte única do seletor do modal (que só oferece estes), da validação
// de `consultores-elegiveis` e da checagem de time das duas rotas de criação — se
// divergissem, o modal voltaria a oferecer nome que o salvar recusa.
//
// Só entram departamentos COM time: um departamento vazio no seletor abriria uma lista sem
// ninguém, e na checagem de criação não muda nada (não há quem casar).
async function departamentosAlocaveisNoItem(
  role: string,
  contexto: ContextoConsultor,
  itemDepexe: number | null
): Promise<number[]> {
  const comTime = new Set(await departamentosComTime());

  // Dono do item pode escolher de qualquer departamento pra alocar (24/08/2026, a pedido do
  // Vitor): quem gerencia o departamento DO ITEM não fica preso a alocar só gente do próprio
  // time — pode trazer consultor de qualquer área pra trabalhar no item que é seu. Antes essa
  // liberdade só existia hardcoded pro Comercial (proposta nasce lá mas executa em outro
  // lugar); generalizada, o Comercial passa a ser só mais um caso desta mesma condição.
  //
  // Vale SÓ aqui, na escolha de QUEM alocar. A visibilidade de propostas segue por
  // departamentosPermitidos e não muda. Em QUAIS itens ele pode mexer também não muda — isso é
  // podeMexerNoItem (que usa um conceito diferente: departamento DA PROPOSTA, não do item).
  const gerenciaOItem = itemDepexe != null && contexto.departamentosGerenciados.includes(itemDepexe);
  const permitidos =
    role === "admin" || gerenciaOItem ? await departamentosEmUso() : await departamentosPermitidos(role, contexto);

  const candidatos = new Set<number>(permitidos);
  if (itemDepexe != null) candidatos.add(itemDepexe);
  return [...candidatos].filter((d) => comTime.has(d));
}

// codusu de quem pode ser alocado no item. Trabalha em codusu (e não codfor) porque é o
// que DepartamentoTime guarda; a conversão BigInt->Number é obrigatória, os dois campos
// têm tipos diferentes no schema.
async function codususAlocaveisNoItem(
  role: string,
  contexto: ContextoConsultor,
  codemp: number,
  itemDepexe: number | null
): Promise<Set<number>> {
  const depexes = await departamentosAlocaveisNoItem(role, contexto, itemDepexe);
  if (depexes.length === 0) return new Set();
  const time = await prisma.departamentoTime.findMany({
    where: { codemp, depexe: { in: depexes }, sitreg: "A" },
    select: { codusu: true },
  });
  return new Set(time.map((t) => Number(t.codusu)));
}

// Controle sempre por proposta (uma proposta pode ter muitos itens — misturar tudo
// num feed único de itens fica ruim de gerenciar). Esta lista é o ponto de entrada:
// uma linha por proposta, com Total/Alocado/Saldo agregados sobre a proposta INTEIRA,
// incluindo itens de outros departamentos (ver o bloco de escopo no topo do arquivo).
//
// Desde 03/11/2026 (lista em memória, registrarListaEmMemoria): o escopo de departamento, os KPIs e os filtros do topo continuam todos aqui;
// funil, ordem, página, resumo do rodapé e colunas calculadas são aplicados sobre as linhas que a rota monta.
const COLUNAS_PROPOSTAS_ALOCACAO: ColunaMemoria[] = [
  { nome: "codpro", tipo: "inteiro", obrigatoria: true },
  { nome: "numprj", tipo: "inteiro" },
  { nome: "cliente", tipo: "texto", obrigatoria: true },
  { nome: "despro", tipo: "texto", semValores: true },
  { nome: "sitproLabel", tipo: "texto", obrigatoria: true },
  { nome: "datret", tipo: "data", utc: true },
  { nome: "depexeLabel", tipo: "texto", obrigatoria: true },
  // Departamentos de Custo/Receita DISTINTOS dos itens da proposta, "A, B" (05/11/2026); texto para filtrar/ordenar, sem aba Valores (lista composta).
  { nome: "depcusrecLabel", tipo: "texto", semValores: true },
  { nome: "modproLabel", tipo: "texto", obrigatoria: true },
  { nome: "totalItens", tipo: "inteiro", obrigatoria: true },
  { nome: "qtdhorTotal", tipo: "decimal", obrigatoria: true },
  { nome: "horasAlocadas", tipo: "decimal", obrigatoria: true },
  { nome: "saldo", tipo: "decimal", obrigatoria: true },
];

// Dep. Custo/Rec. dos itens de uma proposta: os rótulos dos departamentos distintos, em ordem de código.
function rotulosDepcusrec(codigos: Iterable<number>): string[] {
  return [...new Set(codigos)].sort((x, y) => x - y).map((d) => depexeLabel(d));
}
function depcusrecDistintos(itens: { depcusrec: number | null }[]): string[] {
  return rotulosDepcusrec(itens.map((i) => i.depcusrec).filter((d): d is number => d != null));
}

registrarListaEmMemoria(
  alocacaoRouter,
  "/propostas",
  async (reqBruto) => {
    const req = reqBruto as AuthenticatedRequest;
    const ctx = await contextoDoUsuario(req);
    if (!ctx) throw new ErroEntradaConsulta("Usuário não encontrado", 404);
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);
    if (permitidos.length === 0) throw new ErroEntradaConsulta("Sem departamentos para gerenciar", 403);

    const depexeFiltro = parseIdsParam(req.query.depexe);
    const depexesConsultados =
      depexeFiltro != null ? depexeFiltro.filter((d) => permitidos.includes(d)) : permitidos;

    const busca = typeof req.query.busca === "string" ? req.query.busca.trim().toLowerCase() : "";
    const codforFiltro = parseIdsParam(req.query.codfor);
    const modproFiltro = parseIdsParam(req.query.modpro);
    const apenasComSaldo = req.query.apenasComSaldo === "true";
    const situacoesValidas = [
      "semAlocacao",
      "saldoPendente",
      "totalmenteAlocadas",
      "compartilhadasEmAberto",
      "horasDivergentes",
    ] as const;
    const situacao = situacoesValidas.includes(req.query.situacao as any)
      ? (req.query.situacao as (typeof situacoesValidas)[number])
      : null;

    // Parte das PROPOSTAS alocáveis, não dos itens: o escopo padrão agora é
    // Proposta.depexe. São ~260 linhas na base inteira, então carregar todas e
    // classificar em memória é mais simples (e mais barato) que duas queries com OR
    // gigante — mesmo padrão já usado nas outras rotas deste arquivo.
    const propostas = await prisma.proposta.findMany({
      where: { sitpro: { in: SITPRO_ALOCAVEL } },
      include: { cliente: true },
    });
    const propostaPorChave = new Map(propostas.map((p) => [`${p.codemp}-${p.codpro}`, p]));

    // TODOS os itens dessas propostas, sem recorte de departamento: quem decide se a
    // proposta entra é o classificador abaixo; uma vez dentro, ela entra inteira.
    //
    // `IN` por codemp/codpro (superconjunto) + filtro exato pela chave em memória, e não um `OR` com uma
    // cláusula por proposta/item: o planejamento do Postgres explode com centenas de cláusulas (medido em
    // 07/10/2026: ~325 ms só de planejamento para as 937 trincas de item, contra ~2 ms com `IN`). Mesmo
    // motivo e mesma solução de `carregarAtividadesVisiveisImpl` (routes/atividades.ts).
    const itensCandidatos = propostas.length
      ? await prisma.propostaItem.findMany({
          where: {
            codemp: { in: [...new Set(propostas.map((p) => p.codemp))] },
            codpro: { in: [...new Set(propostas.map((p) => p.codpro))] },
          },
        })
      : [];
    const itens = itensCandidatos.filter((i) => propostaPorChave.has(`${i.codemp}-${i.codpro}`));

    const depexesPorProposta = new Map<string, Set<number>>();
    for (const item of itens) {
      if (item.depexe == null) continue;
      const chave = `${item.codemp}-${item.codpro}`;
      if (!depexesPorProposta.has(chave)) depexesPorProposta.set(chave, new Set());
      depexesPorProposta.get(chave)!.add(item.depexe);
    }

    const origemPorProposta = new Map<string, OrigemEscopo>();
    for (const p of propostas) {
      const chave = `${p.codemp}-${p.codpro}`;
      const origem = origemDaProposta(p.depexe, depexesPorProposta.get(chave) ?? new Set(), depexesConsultados);
      if (origem) origemPorProposta.set(chave, origem);
    }

    if (origemPorProposta.size === 0) {
      const kpiZerado = { quantidade: 0, horas: 0 };
      return {
        colunas: COLUNAS_PROPOSTAS_ALOCACAO,
        linhas: [],
        extras: {
          kpis: {
          totalNoEscopo: 0,
          semAlocacao: kpiZerado,
          saldoPendente: kpiZerado,
          totalmenteAlocadas: kpiZerado,
          compartilhadasEmAberto: kpiZerado,
          horasDivergentes: kpiZerado,
          },
        },
      };
    }

    // Alocações e estrutura só das propostas que entraram no escopo de quem está olhando: o gestor do
    // Administrativo enxerga 1 de 284 e não precisa somar as outras 283. A classificação acima precisou dos
    // itens de todas as propostas alocáveis (um item meu faz a proposta de outro departamento entrar), mas a
    // soma abaixo, não.
    const itensDoEscopo = itens.filter((i) => origemPorProposta.has(`${i.codemp}-${i.codpro}`));
    const chavesItensDoEscopo = new Set(itensDoEscopo.map((i) => `${i.codemp}-${i.codpro}-${i.seqite}`));
    const alocacoes = (
      await prisma.atividadeConsultor.findMany({
        where: {
          sitreg: "A",
          codemp: { in: [...new Set(itensDoEscopo.map((i) => i.codemp))] },
          codpro: { in: [...new Set(itensDoEscopo.map((i) => i.codpro))] },
        },
        // Só o que a soma e o filtro por consultor leem: o `select *` da tabela custava 100–150 ms para 3 mil linhas.
        select: { codemp: true, codpro: true, seqite: true, qtdhor: true, codfor: true, estruturaAtividadeId: true },
      })
    ).filter((a) => chavesItensDoEscopo.has(`${a.codemp}-${a.codpro}-${a.seqite}`));
    const alocadoPorItem = new Map<string, number>();
    const alocadoPorEstrutura = new Map<number, number>();
    for (const a of alocacoes) {
      const chave = `${a.codemp}-${a.codpro}-${a.seqite}`;
      alocadoPorItem.set(chave, (alocadoPorItem.get(chave) ?? 0) + (a.qtdhor ?? 0));
      if (a.estruturaAtividadeId != null) {
        alocadoPorEstrutura.set(a.estruturaAtividadeId, (alocadoPorEstrutura.get(a.estruturaAtividadeId) ?? 0) + (a.qtdhor ?? 0));
      }
    }

    // Detecta o bug conhecido de sincronização (ver backend/src/sync/atividadeConsultorSync.ts):
    // o sync de entrada sobrescreve qtdhor com o valor do Senior sem cascatear pra
    // EstruturaAtividade.duracaoHoras, desfazendo a correção que PATCH /estrutura/:id faz no
    // sentido contrário quando a fila de saída ainda não confirmou ou quando o Senior recusa a
    // edição. `duracaoHoras == null` fica de fora de propósito (mesma leitura da SQL original:
    // NULL não é "divergente", é "nunca definido").
    const nosComResponsavel = itensDoEscopo.length
      ? (
          await prisma.estruturaAtividade.findMany({
            where: {
              tipo: "atividade",
              responsavelCodfor: { not: null },
              codemp: { in: [...new Set(itensDoEscopo.map((i) => i.codemp))] },
              codpro: { in: [...new Set(itensDoEscopo.map((i) => i.codpro))] },
            },
            select: { id: true, codemp: true, codpro: true, seqite: true, duracaoHoras: true },
          })
        ).filter((no) => chavesItensDoEscopo.has(`${no.codemp}-${no.codpro}-${no.seqite}`))
      : [];
    const divergenciaSomaPorProposta = new Map<string, number>();
    for (const no of nosComResponsavel) {
      const horasAlocadas = alocadoPorEstrutura.get(no.id) ?? 0;
      if (no.duracaoHoras != null && no.duracaoHoras !== horasAlocadas) {
        const chave = `${no.codemp}-${no.codpro}`;
        divergenciaSomaPorProposta.set(chave, (divergenciaSomaPorProposta.get(chave) ?? 0) + Math.abs(no.duracaoHoras - horasAlocadas));
      }
    }

    interface Agregado {
      codemp: number;
      codpro: number;
      numprj: number;
      cliente: string;
      despro: string | null;
      sitpro: number | null;
      // "Data de Retorno" no Senior — não existe campo de "data de aprovação" na tabela
      // (confirmado no dicionário: USU_TE077PRO só tem DatPro/DatEnv/DatRet/DatVal como
      // datas de marco). Nesta tela só entram propostas Aprovada/Em Execução
      // (SITPRO_ALOCAVEL), então datret já é a data da decisão real pra toda linha aqui.
      datret: Date | null;
      propostaDepexe: number | null;
      propostaModpro: number | null;
      origem: OrigemEscopo;
      totalItens: number;
      qtdhorTotal: number;
      horasAlocadas: number;
      // Soma de |duracaoHoras - qtdhor| dos nós divergentes desta proposta — 0 quando não
      // há divergência. Ver comentário acima de `divergenciaSomaPorProposta`.
      horasDivergentesSoma: number;
      // Departamentos de Custo/Receita distintos dos itens (PropostaItem.depcusrec), como código.
      depcusrecs: Set<number>;
    }
    // Semeia pelas PROPOSTAS do escopo (não pelos itens) — só assim a proposta existe
    // no mapa antes de se saber se ela tem item, o que torna a exclusão das vazias uma
    // decisão explícita lá embaixo em vez de efeito colateral do laço.
    const porProposta = new Map<string, Agregado>();
    for (const [chaveProposta, origem] of origemPorProposta) {
      const proposta = propostaPorChave.get(chaveProposta)!;
      porProposta.set(chaveProposta, {
        codemp: proposta.codemp,
        codpro: proposta.codpro,
        numprj: proposta.numprj,
        cliente: `${proposta.cliente.codcli} - ${proposta.cliente.nomcli}`,
        despro: proposta.despro,
        sitpro: proposta.sitpro,
        datret: proposta.datret,
        propostaDepexe: proposta.depexe,
        propostaModpro: proposta.modpro,
        origem,
        totalItens: 0,
        qtdhorTotal: 0,
        horasAlocadas: 0,
        horasDivergentesSoma: divergenciaSomaPorProposta.get(chaveProposta) ?? 0,
        depcusrecs: new Set<number>(),
      });
    }
    // Sem recorte por item.depexe: se a proposta está no escopo, TODOS os itens dela
    // entram no agregado — Total/Alocado/Saldo passam a ser os da proposta inteira, e
    // não mais a fatia do departamento de quem está olhando.
    for (const item of itens) {
      const agregado = porProposta.get(`${item.codemp}-${item.codpro}`);
      if (!agregado) continue;
      agregado.totalItens += 1;
      if (item.depcusrec != null) agregado.depcusrecs.add(item.depcusrec);
      agregado.qtdhorTotal += item.qtdhor ?? 0;
      agregado.horasAlocadas += alocadoPorItem.get(`${item.codemp}-${item.codpro}-${item.seqite}`) ?? 0;
    }
    // Proposta sem item nenhum sai da lista: não há o que alocar nela, e ela só ocuparia
    // linha com tudo zerado. São 11 na base local — todas recém-aprovadas, ainda sem
    // itens sincronizados do Senior.
    for (const [chave, agregado] of porProposta) {
      if (agregado.totalItens === 0) porProposta.delete(chave);
    }

    // KPIs sempre por proposta (nunca por item) e sempre com quantidade + total de horas
    // juntos no mesmo card — refletem o escopo de departamento(s) selecionado, mas não os
    // filtros transitórios de busca/saldo/consultor/modalidade da tabela abaixo, pra não
    // ficarem pulando enquanto o usuário digita ou alterna um toggle.
    const todasPropostas = [...porProposta.values()];
    // "Sem alocação" e "Saldo pendente" são mutuamente exclusivas: a primeira é quem
    // não teve NENHUMA hora alocada ainda; a segunda é quem já teve alguma alocação
    // mas ainda não fechou o total (senão uma proposta zerada contava nas duas).
    const semAlocacao = todasPropostas.filter((a) => a.horasAlocadas === 0);
    const comSaldoPendente = todasPropostas.filter(
      (a) => a.horasAlocadas > 0 && a.qtdhorTotal - a.horasAlocadas > 0
    );
    const totalmenteAlocadas = todasPropostas.filter(
      (a) => a.qtdhorTotal > 0 && a.qtdhorTotal - a.horasAlocadas <= 0
    );
    // "Compartilhada" agora vem da classificação de escopo, não de recomparar o depexe:
    // é proposta de OUTRO departamento que entrou porque tem item no meu. Antes o corte
    // usava departamentosGerenciados, que para admin é vazio — e com isso as 248
    // propostas dele caíam todas neste KPI.
    const compartilhadasEmAberto = todasPropostas.filter(
      (a) => a.origem === "compartilhada" && a.qtdhorTotal - a.horasAlocadas > 0
    );
    // Não é mutuamente exclusiva com as outras 3 — uma proposta pode estar "com saldo
    // pendente" E "com horas divergentes" ao mesmo tempo. É só mais uma lente, igual às
    // outras (ver comentário de `divergenciaSomaPorProposta` acima).
    const horasDivergentes = todasPropostas.filter((a) => a.horasDivergentesSoma > 0);
    const somaHoras = (lista: Agregado[], campo: (a: Agregado) => number) =>
      lista.reduce((soma, a) => soma + campo(a), 0);
    const kpis = {
      totalNoEscopo: todasPropostas.length,
      semAlocacao: { quantidade: semAlocacao.length, horas: somaHoras(semAlocacao, (a) => a.qtdhorTotal) },
      saldoPendente: {
        quantidade: comSaldoPendente.length,
        horas: somaHoras(comSaldoPendente, (a) => a.qtdhorTotal - a.horasAlocadas),
      },
      totalmenteAlocadas: {
        quantidade: totalmenteAlocadas.length,
        horas: somaHoras(totalmenteAlocadas, (a) => a.horasAlocadas),
      },
      compartilhadasEmAberto: {
        quantidade: compartilhadasEmAberto.length,
        horas: somaHoras(compartilhadasEmAberto, (a) => a.qtdhorTotal - a.horasAlocadas),
      },
      horasDivergentes: {
        quantidade: horasDivergentes.length,
        horas: somaHoras(horasDivergentes, (a) => a.horasDivergentesSoma),
      },
    };

    // Um KPI clicado vira o único critério de "situação" da tabela (substitui o
    // checkbox de saldo, que só vale quando nenhum KPI está ativo) — reaproveita
    // exatamente as mesmas listas já calculadas acima pros cards. "Compartilhadas com meu
    // departamento" só existe via o KPI "compartilhadasEmAberto" — não tem mais checkbox
    // manual equivalente; sem KPI ativo a lista mostra só as PRÓPRIAS.
    const porSituacao: Record<(typeof situacoesValidas)[number], Agregado[]> = {
      semAlocacao,
      saldoPendente: comSaldoPendente,
      totalmenteAlocadas,
      compartilhadasEmAberto,
      horasDivergentes,
    };
    const baseFiltrada = situacao
      ? porSituacao[situacao]
      : todasPropostas.filter((a) => a.origem === "propria").filter((a) => !apenasComSaldo || a.qtdhorTotal - a.horasAlocadas > 0);

    // Modalidade da proposta (USU_ModPro) — mesmo domínio de MODPRO_LABELS. Compõe com
    // situação/KPI ativo, não substitui.
    const baseFiltradaPorModpro =
      modproFiltro != null && modproFiltro.length > 0
        ? baseFiltrada.filter((a) => a.propostaModpro != null && modproFiltro.includes(a.propostaModpro))
        : baseFiltrada;

    let linhas = baseFiltradaPorModpro.map((a) => ({
      codemp: a.codemp,
      codpro: a.codpro,
      numprj: a.numprj,
      cliente: a.cliente,
      despro: a.despro,
      sitpro: a.sitpro,
      sitproLabel: sitproLabel(a.sitpro),
      sitproTone: sitproTone(a.sitpro),
      datret: a.datret,
      // Sempre o departamento "dono" da proposta no Senior — não os departamentos
      // dos itens (que podem ser só os visíveis pro usuário, e confundiriam numa
      // proposta compartilhada mostrando o depto de quem está vendo, não o real).
      depexeLabel: depexeLabel(a.propostaDepexe),
      modproLabel: modproLabel(a.propostaModpro),
      // Dep. Custo/Rec. dos ITENS (o do cabeçalho acima é o da proposta): os distintos, em ordem de código, e o mesmo texto para filtro/ordem.
      depcusrecLista: rotulosDepcusrec(a.depcusrecs),
      depcusrecLabel: rotulosDepcusrec(a.depcusrecs).join(", "),
      totalItens: a.totalItens,
      qtdhorTotal: a.qtdhorTotal,
      horasAlocadas: a.horasAlocadas,
      saldo: a.qtdhorTotal - a.horasAlocadas,
      alocavel: true,
    }));

    if (busca) {
      linhas = linhas.filter((l) => l.cliente.toLowerCase().includes(busca) || String(l.codpro).includes(busca));
    }
    if (apenasComSaldo) {
      linhas = linhas.filter((l) => l.saldo > 0);
    }
    // Filtro de consultor: "já tem alocação ativa nesta proposta" — reaproveita o mesmo
    // `alocacoes` já carregado acima pra somar horasAlocadas, sem query nova. OU entre os
    // selecionados (proposta entra se qualquer um deles estiver alocado nela). Transitório
    // da tabela, como busca/apenasComSaldo — não muda os KPIs do topo.
    if (codforFiltro != null && codforFiltro.length > 0) {
      const propostasComConsultor = new Set<string>();
      for (const a of alocacoes) {
        if (codforFiltro.includes(a.codfor)) propostasComConsultor.add(`${a.codemp}-${a.codpro}`);
      }
      linhas = linhas.filter((l) => propostasComConsultor.has(`${l.codemp}-${l.codpro}`));
    }
    // Busca por NÚMERO EXATO de uma proposta fora de SITPRO_ALOCAVEL (Executada, Rejeitada,
    // Cancelada...): a lista normal só carrega 4/7, então ela sumia — e o motivo típico de
    // procurá-la é justamente a situação ter mudado no Senior e o espelho local estar velho.
    // Entra marcada `alocavel: false` (o frontend deixa só o Sync. ERP habilitado). Só por
    // número exato, pra não despejar as milhares de propostas encerradas na lista; respeita o
    // mesmo escopo de departamento da lista; fica de fora de KPIs e dos filtros de
    // saldo/situação/modalidade/consultor (descrevem o estado da alocação, que não se aplica).
    if (/^\d{1,9}$/.test(busca)) {
      const foraDoRecorte = await prisma.proposta.findMany({
        where: { codpro: Number(busca), OR: [{ sitpro: null }, { sitpro: { notIn: SITPRO_ALOCAVEL } }] },
        include: { cliente: true },
      });
      if (foraDoRecorte.length > 0) {
        const chavesForaDoRecorte = new Set(foraDoRecorte.map((p) => `${p.codemp}-${p.codpro}`));
        const itensFora = (
          await prisma.propostaItem.findMany({
            where: {
              codemp: { in: [...new Set(foraDoRecorte.map((p) => p.codemp))] },
              codpro: { in: [...new Set(foraDoRecorte.map((p) => p.codpro))] },
            },
          })
        ).filter((i) => chavesForaDoRecorte.has(`${i.codemp}-${i.codpro}`));
        const chavesItensFora = new Set(itensFora.map((i) => `${i.codemp}-${i.codpro}-${i.seqite}`));
        const alocacoesFora = itensFora.length
          ? (
              await prisma.atividadeConsultor.findMany({
                where: {
                  sitreg: "A",
                  codemp: { in: [...new Set(itensFora.map((i) => i.codemp))] },
                  codpro: { in: [...new Set(itensFora.map((i) => i.codpro))] },
                },
                select: { codemp: true, codpro: true, seqite: true, qtdhor: true },
              })
            ).filter((a) => chavesItensFora.has(`${a.codemp}-${a.codpro}-${a.seqite}`))
          : [];
        for (const p of foraDoRecorte) {
          const itensDaProposta = itensFora.filter((i) => i.codemp === p.codemp && i.codpro === p.codpro);
          const depsItens = new Set(itensDaProposta.map((i) => i.depexe).filter((d): d is number => d != null));
          if (!origemDaProposta(p.depexe, depsItens, depexesConsultados)) continue;
          const qtdhorTotal = itensDaProposta.reduce((soma, i) => soma + (i.qtdhor ?? 0), 0);
          const horasAlocadas = alocacoesFora
            .filter((a) => a.codemp === p.codemp && a.codpro === p.codpro)
            .reduce((soma, a) => soma + (a.qtdhor ?? 0), 0);
          linhas.push({
            codemp: p.codemp,
            codpro: p.codpro,
            numprj: p.numprj,
            cliente: `${p.cliente.codcli} - ${p.cliente.nomcli}`,
            despro: p.despro,
            sitpro: p.sitpro,
            sitproLabel: sitproLabel(p.sitpro),
            sitproTone: sitproTone(p.sitpro),
            datret: p.datret,
            depexeLabel: depexeLabel(p.depexe),
            modproLabel: modproLabel(p.modpro),
            depcusrecLista: depcusrecDistintos(itensDaProposta),
            depcusrecLabel: depcusrecDistintos(itensDaProposta).join(", "),
            totalItens: itensDaProposta.length,
            qtdhorTotal,
            horasAlocadas,
            saldo: qtdhorTotal - horasAlocadas,
            alocavel: false,
          });
        }
      }
    }
    linhas.sort((a, b) => b.codpro - a.codpro);

    return { colunas: COLUNAS_PROPOSTAS_ALOCACAO, linhas, totais: ["qtdhorTotal", "horasAlocadas", "saldo"], pageSizePadrao: 25, extras: { kpis } };
  },
  "alocacao-propostas",
);

// Resumo por consultor de uma proposta — usado no accordion da lista de propostas,
// pra responder "quanto cada consultor já tem alocado nessa proposta" sem precisar
// abrir o detalhe e somar item por item. Não inclui horas em RAT (apontamento real de
// horas trabalhadas) porque essa tabela do Senior ainda não é sincronizada no CaxHub.
alocacaoRouter.get("/propostas/:codemp/:codpro/consultores", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);
    if (!(await podeVerProposta(permitidos, codemp, codpro))) {
      res.json({ consultores: [] });
      return;
    }

    // Todos os itens da proposta, sem recorte de departamento: o resumo por consultor do
    // accordion tem que bater com o Alocado da linha, que agora é o da proposta inteira.
    // `removidoEmSenior: null` — item sumido do Senior não entra na soma (mesmo padrão de
    // routes/pedidos.ts).
    const itens = await prisma.propostaItem.findMany({
      where: { codemp, codpro, removidoEmSenior: null },
      select: { codemp: true, codpro: true, seqite: true },
    });
    if (itens.length === 0) {
      res.json({ consultores: [] });
      return;
    }

    const alocacoes = await prisma.atividadeConsultor.findMany({
      where: { sitreg: "A", OR: itens.map((i) => ({ codemp: i.codemp, codpro: i.codpro, seqite: i.seqite })) },
    });

    // "Horas realizadas" por consultor — mesmo cálculo de horasRealizadasDaAlocacao mais
    // abaixo neste arquivo (árvore do cronograma) e de horasRealizadasDaAtividade em
    // atividades.ts: sessões de execução ainda não confirmadas (nem excluídas — ver
    // excluidaEm no schema) + RatItem já confirmados/sincronizados, exceto o de uma RAT
    // cancelada (nunca as duas fontes ao mesmo tempo pra mesma sessão), somado por TODAS as
    // alocações do consultor nesta proposta (pode ter mais de um item). Corrigido em
    // 16/09/2026: as duas exclusões (sessão excluída, RAT cancelada) já valiam na árvore do
    // cronograma há tempos, mas essa cópia aqui tinha ficado pra trás.
    // `> 0n`, não só `!= null`: seqati=0 não é um seqAti real (AtividadeConsultor.seqati é
    // @unique, então só pode existir 1 linha zerada no sistema inteiro, mas essa 1 linha já
    // basta pra "roubar" a soma de TODO RatItem de seqati=0 do banco pra si — casos reais
    // documentados em audit/taxonomia.ts, RAT_ITEM_SEQATI_CORRIGIDO).
    const seqatisValidos = [...new Set(alocacoes.map((a) => a.seqati).filter((s): s is bigint => s != null && s > 0n))];
    const ratItemsComHoras =
      seqatisValidos.length > 0
        ? await prisma.ratItem.findMany({
            where: {
              seqati: { in: seqatisValidos },
              horini: { not: null },
              horfim: { not: null },
              ...filtroRatItemRealizado(),
            },
            select: { seqati: true, horini: true, horfim: true },
          })
        : [];
    const minutosRealizadosPorSeqati = new Map<bigint, number>();
    for (const item of ratItemsComHoras) {
      if (item.seqati == null || item.horini == null || item.horfim == null) continue;
      minutosRealizadosPorSeqati.set(item.seqati, (minutosRealizadosPorSeqati.get(item.seqati) ?? 0) + (item.horfim - item.horini));
    }
    const sessoesNaoConfirmadas =
      alocacoes.length > 0
        ? await prisma.atividadeSessaoExecucao.findMany({
            where: { atividadeId: { in: alocacoes.map((a) => a.id) }, confirmada: false, fim: { not: null }, excluidaEm: null },
            select: { atividadeId: true, inicio: true, fim: true },
          })
        : [];
    const msRealizadosPorAtividadeId = new Map<number, number>();
    for (const s of sessoesNaoConfirmadas) {
      if (s.fim == null) continue;
      msRealizadosPorAtividadeId.set(s.atividadeId, (msRealizadosPorAtividadeId.get(s.atividadeId) ?? 0) + (s.fim.getTime() - s.inicio.getTime()));
    }

    const horasPorCodfor = new Map<number, number>();
    const excedentesPorCodfor = new Map<number, number>();
    const realizadoPorCodfor = new Map<number, number>();
    for (const a of alocacoes) {
      horasPorCodfor.set(a.codfor, (horasPorCodfor.get(a.codfor) ?? 0) + (a.qtdhor ?? 0));
      excedentesPorCodfor.set(a.codfor, (excedentesPorCodfor.get(a.codfor) ?? 0) + a.horasExcedentes);
      const realizadoDaAlocacao =
        (a.seqati != null && a.seqati > 0n ? minutosRealizadosPorSeqati.get(a.seqati) ?? 0 : 0) +
        Math.round((msRealizadosPorAtividadeId.get(a.id) ?? 0) / 60000);
      realizadoPorCodfor.set(a.codfor, (realizadoPorCodfor.get(a.codfor) ?? 0) + realizadoDaAlocacao);
    }

    const codforUnicos = [...horasPorCodfor.keys()];
    const consultores =
      codforUnicos.length > 0 ? await prisma.consultor.findMany({ where: { codfor: { in: codforUnicos } } }) : [];
    const consultorPorCodfor = new Map(consultores.map((c) => [c.codfor, c]));

    const linhas = codforUnicos
      .map((codfor) => {
        const consultor = consultorPorCodfor.get(codfor);
        const horasAlocadas = horasPorCodfor.get(codfor) ?? 0;
        const horasExcedentes = excedentesPorCodfor.get(codfor) ?? 0;
        const horasRealizadas = realizadoPorCodfor.get(codfor) ?? 0;
        return {
          codfor,
          nome: consultor?.nomcom ?? consultor?.nomfor ?? `Fornecedor ${codfor}`,
          depexeLabel: consultor?.depexedes ?? depexeLabel(consultor?.depexe ?? null),
          horasAlocadas,
          horasExcedentes,
          horasRealizadas,
          // Mesma fórmula de tetoDaAtividade (domain/tetoAtividade.ts): o teto de
          // apontamento é qtdhor + horasExcedentes, não só qtdhor — senão o saldo mostraria
          // "estourado" pra quem já tem folga autorizada pelo gestor.
          saldo: horasAlocadas + horasExcedentes - horasRealizadas,
        };
      })
      .sort((a, b) => b.horasAlocadas - a.horasAlocadas);

    res.json({ consultores: linhas });
  } catch (error) {
    handleError(res, error, "proposta-consultores");
  }
});

// Detalhe de uma proposta: TODOS os itens dela, de qualquer departamento, já com as
// alocações de cada um — a "aba 2" (item x consultor x fase) fica embutida por item
// em vez de ser uma grade solta que obriga cruzar pelo número de sequência. Item fora
// dos meus departamentos vem com podeAlocar/podeEditar false: aparece, não se mexe.
alocacaoRouter.get("/propostas/:codemp/:codpro/itens", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);

    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } }, include: { cliente: true } });
    if (!proposta || proposta.sitpro == null || !SITPRO_ALOCAVEL.includes(proposta.sitpro)) {
      res.status(404).json({ error: "Proposta não encontrada ou não alocável" });
      return;
    }

    // Proposta no escopo entra inteira: todos os itens, inclusive os de outro
    // departamento. Ver e alocar seguem sendo coisas diferentes — `podeAlocar` abaixo é
    // decidido item a item (pelo depexe do item OU pelo da proposta, ver podeMexerNoItem).
    if (!(await podeVerProposta(permitidos, codemp, codpro))) {
      res.status(403).json({ error: "Sem acesso a esta proposta" });
      return;
    }
    // `removidoEmSenior: null` — item sumido do Senior não aparece na aba (mesmo padrão de
    // routes/pedidos.ts).
    const itens = await prisma.propostaItem.findMany({
      where: { codemp, codpro, removidoEmSenior: null },
      orderBy: { seqite: "asc" },
    });
    if (itens.length === 0) {
      res.status(404).json({ error: "Proposta sem itens" });
      return;
    }

    const alocacoes = await prisma.atividadeConsultor.findMany({
      where: { sitreg: "A", OR: itens.map((i) => ({ codemp: i.codemp, codpro: i.codpro, seqite: i.seqite })) },
      include: { fase: true },
    });
    const codforUnicos = [...new Set(alocacoes.map((a) => a.codfor))];
    const consultores =
      codforUnicos.length > 0 ? await prisma.consultor.findMany({ where: { codfor: { in: codforUnicos } } }) : [];
    const consultorPorCodfor = new Map(consultores.map((c) => [c.codfor, c]));

    const alocacoesPorItem = new Map<number, typeof alocacoes>();
    for (const a of alocacoes) {
      if (!alocacoesPorItem.has(a.seqite)) alocacoesPorItem.set(a.seqite, []);
      alocacoesPorItem.get(a.seqite)!.push(a);
    }

    res.json({
      proposta: {
        codemp: proposta.codemp,
        codpro: proposta.codpro,
        numprj: proposta.numprj,
        cliente: `${proposta.cliente.codcli} - ${proposta.cliente.nomcli}`,
        sitpro: proposta.sitpro,
        sitproLabel: sitproLabel(proposta.sitpro),
        sitproTone: sitproTone(proposta.sitpro),
      },
      itens: itens.map((item) => {
        const alocacoesDoItem = alocacoesPorItem.get(item.seqite) ?? [];
        const horasAlocadas = alocacoesDoItem.reduce((soma, a) => soma + (a.qtdhor ?? 0), 0);
        const saldo = item.qtdhor != null ? item.qtdhor - horasAlocadas : null;
        return {
          seqite: item.seqite,
          codser: item.codser,
          despro: item.despro,
          depexe: item.depexe,
          depexeLabel: depexeLabel(item.depexe),
          qtdhorItem: item.qtdhor,
          horasAlocadas,
          saldo,
          podeAlocar: podeMexerNoItem(role, contexto, "criar", item.depexe, proposta.depexe),
          alocacoes: alocacoesDoItem.map((a) => {
            const consultor = consultorPorCodfor.get(a.codfor);
            return {
              id: a.id,
              codfor: a.codfor,
              consultorNome: consultor?.nomcom ?? consultor?.nomfor ?? `Fornecedor ${a.codfor}`,
              qtdhor: a.qtdhor,
              horasExcedentes: a.horasExcedentes,
              fasid: a.fasid,
              faseDes: a.fase.fasdes,
              dataPrevistaInicio: a.dataPrevistaInicio,
              dataPrevistaFim: a.dataPrevistaFim,
              seqati: a.seqati != null ? a.seqati.toString() : null,
            };
          }),
        };
      }),
    });
  } catch (error) {
    handleError(res, error, "proposta-itens");
  }
});

// POST /propostas/:codemp/:codpro/sincronizar — "Sync. ERP": busca de novo no Senior os
// dados desta proposta, dos itens dela e das atividades de consultor (quem está alocado, quantas
// horas — 14/09/2026, antes só atualizava no job noturno) dela, sem esperar o job noturno. Dois
// pontos de entrada hoje: a linha já existente na lista de Alocação (proposta já local), e o
// campo de "Nº da proposta" (28/08/2026) que aceita um número AVULSO, que o CaxHub pode nunca
// ter visto.
//
// `runPropostaSyncPorCodpro`/`runPropostaItemSyncPorCodpro`/`runAtividadeConsultorSyncPorCodpro`
// fazem upsert de verdade — criam a proposta/itens/atividades se não existirem — então
// funcionam pros dois casos sem mudança. O que
// muda é a ORDEM da checagem de acesso: só dá pra saber o depexe da proposta DEPOIS de
// trazê-la do Senior (pra uma proposta nova, não tem nada local pra checar antes). Por isso
// o guard roda depois do sync agora, não antes — bloqueia a RESPOSTA se a proposta não for
// de um departamento permitido, mas a chamada ao Senior em si já aconteceu. Pro caso já
// existente (proposta já local) o resultado é idêntico a antes, só a ordem mudou.
alocacaoRouter.post("/propostas/:codemp/:codpro/sincronizar", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);

    let encontrada: boolean;
    let totalItens: number;
    let totalAtividades: number;
    try {
      encontrada = await runPropostaSyncPorCodpro(codemp, codpro);
      totalItens = await runPropostaItemSyncPorCodpro(codemp, codpro);
      // Atividades dos consultores (quem está alocado em cada item, quantas horas) desta
      // proposta — antes só atualizava no job noturno; "Sync. ERP" passou a trazer junto
      // (14/09/2026, pedido do Vitor), sem precisar esperar o job.
      totalAtividades = await runAtividadeConsultorSyncPorCodpro(codemp, codpro);
    } catch (syncError) {
      const message = syncError instanceof Error ? syncError.message : String(syncError);
      res.status(502).json({ error: `Falha ao sincronizar com o ERP: ${message}` });
      return;
    }

    // Só checa acesso quando a proposta realmente existe no Senior (`encontrada`) — sem
    // isso, uma proposta que não existe em lugar nenhum (número avulso digitado errado,
    // por exemplo) faria `podeVerProposta` achar `null` e devolver 403 "Sem acesso", uma
    // mensagem enganosa pro que é, na verdade, "não encontrada" (bug pego na verificação
    // manual antes de fechar esta entrega, 28/08/2026).
    if (encontrada && !(await podeVerProposta(permitidos, codemp, codpro))) {
      res.status(403).json({ error: "Sem acesso a esta proposta" });
      return;
    }

    res.json({ ok: true, encontrada, totalItens, totalAtividades });
  } catch (error) {
    handleError(res, error, "proposta-sincronizar");
  }
});

// Departamentos que o seletor do modal de alocação oferece. Depende do ITEM, não só do
// usuário: é o departamento do item mais os que o usuário gerencia — exatamente o conjunto
// que as rotas de criação aceitam (ver departamentosAlocaveisNoItem). Oferecer mais que
// isso é o defeito que o seletor tinha ao nascer: a tela deixava escolher e o salvar
// recusava com 400.
alocacaoRouter.get("/itens/:codemp/:codpro/:seqite/departamentos-alocaveis", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    const seqite = Number(req.params.seqite);
    if (![codemp, codpro, seqite].every(Number.isFinite)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);
    if (permitidos.length === 0) {
      res.status(403).json({ error: "Sem departamentos para gerenciar" });
      return;
    }

    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }
    // Item sumido do Senior (ver varrerRemovidos.ts) não oferece departamento pra alocar.
    if (item.removidoEmSenior != null) {
      res.status(400).json({ error: "Este item foi removido do Senior — não é possível alocar consultor nele" });
      return;
    }

    const depexes = await departamentosAlocaveisNoItem(role, contexto, item.depexe);
    res.json({
      departamentos: depexes
        .map((depexe) => ({ depexe, label: depexeLabel(depexe) }))
        .sort((a, b) => a.label.localeCompare(b.label, "pt-BR")),
    });
  } catch (error) {
    handleError(res, error, "departamentos-alocaveis");
  }
});

alocacaoRouter.get("/consultores-elegiveis", async (req: AuthenticatedRequest, res) => {
  try {
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const depexe = Number(req.query.depexe);
    const codemp = Number(req.query.codemp);
    const codpro = Number(req.query.codpro);
    const seqite = Number(req.query.seqite);
    if (![depexe, codemp, codpro, seqite].every(Number.isFinite)) {
      res.status(400).json({ error: "depexe, codemp, codpro e seqite são obrigatórios" });
      return;
    }
    const permitidos = await departamentosPermitidos(role, contexto);
    if (permitidos.length === 0) {
      res.status(403).json({ error: "Sem departamentos para gerenciar" });
      return;
    }

    // Valida o departamento consultado contra o MESMO conjunto que a criação aceita. Sem
    // isto a rota volta a oferecer nomes que o `alocar-lote` recusa — e o usuário só
    // descobre no botão de salvar.
    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }
    // Item sumido do Senior (ver varrerRemovidos.ts) não lista consultor elegível.
    if (item.removidoEmSenior != null) {
      res.status(400).json({ error: "Este item foi removido do Senior — não é possível alocar consultor nele" });
      return;
    }
    const alocaveis = await departamentosAlocaveisNoItem(role, contexto, item.depexe);
    if (!alocaveis.includes(depexe)) {
      res.status(403).json({ error: "Não é possível alocar consultores deste departamento neste item" });
      return;
    }

    const integrantes = await prisma.departamentoTime.findMany({ where: { codemp, depexe, sitreg: "A" } });
    const codusuList = integrantes.map((i) => Number(i.codusu));
    const consultoresDoTime =
      codusuList.length > 0
        ? await prisma.consultor.findMany({
            where: { codemp, codusu: { in: codusuList }, codfor: { not: null }, sitfor: "A" },
            include: { usuariosCaxHub: { select: { fotoUrl: true } } },
          })
        : [];

    res.json({
      consultores: consultoresDoTime
        .map((c) => ({
          codfor: c.codfor as number,
          nome: c.nomcom ?? c.nomfor ?? `Fornecedor ${c.codfor}`,
          fotoUrl: c.usuariosCaxHub[0]?.fotoUrl ?? null,
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
    });
  } catch (error) {
    handleError(res, error, "consultores-elegiveis");
  }
});

alocacaoRouter.get("/fases", async (_req, res) => {
  try {
    const fases = await prisma.faseProposta.findMany({ orderBy: { fasid: "asc" } });
    res.json({ fases: fases.map((f) => ({ fasid: f.fasid, fasdes: f.fasdes })) });
  } catch (error) {
    handleError(res, error, "fases");
  }
});

// Modo de alocação da proposta: "item" (direto no item, fluxo de sempre) ou "estrutura"
// (EAP — pastas + atividades-folha, ver EstruturaAtividade). Propostas que já tinham
// alocação antes dessa funcionalidade existir (sincronizadas do Senior ou criadas antes
// do gate) resolvem pra "item" automaticamente — sem interromper quem já vinha usando
// o fluxo direto, e sem precisar de uma migração retroativa de dado.
async function resolverModoAlocacao(codemp: number, codpro: number): Promise<"item" | "estrutura" | null> {
  const config = await prisma.propostaModoAlocacao.findUnique({ where: { codemp_codpro: { codemp, codpro } } });
  if (config) return config.modo as "item" | "estrutura";
  // Sem config explícita: sempre "estrutura" — o modo "item" só existe hoje pra
  // propostas com PropostaModoAlocacao="item" explícita (legado migrado em massa via
  // backend/prisma/migrarLegadoParaEstrutura.ts; o que sobrou sem config é só proposta
  // sem nenhuma alocação ainda, ou proposta fora do recorte alocável — SITPRO_ALOCAVEL
  // já bloqueia as duas telas antes de chegar aqui de qualquer forma).
  return "estrutura";
}

alocacaoRouter.get("/propostas/:codemp/:codpro/modo", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }
    const modo = await resolverModoAlocacao(codemp, codpro);
    res.json({ modo });
  } catch (error) {
    handleError(res, error, "modo-alocacao");
  }
});

alocacaoRouter.post("/propostas/:codemp/:codpro/modo", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    const modo = req.body?.modo;
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }
    if (modo !== "item" && modo !== "estrutura") {
      res.status(400).json({ error: "modo deve ser 'item' ou 'estrutura'" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const atual = await resolverModoAlocacao(codemp, codpro);
    if (atual) {
      res.status(409).json({ error: `Modo já definido para esta proposta (${atual}) — não é possível trocar depois da primeira alocação` });
      return;
    }

    await prisma.propostaModoAlocacao.create({
      data: { codemp, codpro, modo, definidoPor: ctx.contexto.consultor?.codusu ?? null },
    });

    res.status(201).json({ modo });
  } catch (error) {
    handleError(res, error, "definir-modo-alocacao");
  }
});

// Fecha (ou reabre) o bypass "confirmarExcedente" da edição de duração pelo Cronograma —
// ver comentário do campo em schema.prisma (PropostaModoAlocacao.bloqueiaExcedenteEstrutura).
// Ausência de linha na tabela (proposta sem nenhuma config ainda) equivale a `true` — mesmo
// default do schema: trava ligada é o padrão seguro, quem quiser o bypass antigo desliga
// explicitamente pelo toggle do Cronograma.
async function propostaBloqueiaExcedenteEstrutura(codemp: number, codpro: number): Promise<boolean> {
  const config = await prisma.propostaModoAlocacao.findUnique({ where: { codemp_codpro: { codemp, codpro } } });
  return config?.bloqueiaExcedenteEstrutura ?? true;
}

alocacaoRouter.patch("/propostas/:codemp/:codpro/configuracao-alocacao", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }
    // Os 3 campos são opcionais e independentes — o corpo pode mandar só o que mudou (ex.: só
    // bloqueiaApontamento) sem precisar reenviar os outros dois.
    const { bloqueiaExcedenteEstrutura, bloqueiaApontamento, bloqueiaExcedente } = req.body ?? {};
    for (const [nome, valor] of Object.entries({ bloqueiaExcedenteEstrutura, bloqueiaApontamento, bloqueiaExcedente })) {
      if (valor !== undefined && typeof valor !== "boolean") {
        res.status(400).json({ error: `${nome} deve ser true ou false` });
        return;
      }
    }
    if (bloqueiaExcedenteEstrutura === undefined && bloqueiaApontamento === undefined && bloqueiaExcedente === undefined) {
      res.status(400).json({ error: "Nenhum campo de configuração informado" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role, user } = ctx;
    // Mudar bloqueiaExcedenteEstrutura/bloqueiaExcedente virou decisão de alçada (02/09/2026):
    // quem só gerencia a proposta PEDE, por POST /solicitacoes-config-proposta, e admin/gestor
    // do Comercial/gestor da Diretoria decide. bloqueiaApontamento FICOU DE FORA dessa regra
    // (03/09/2026, a pedido do Vitor): não impacta orçamento, e o gestor da área que já
    // gerencia a proposta pode ligar/desligar direto, como sempre foi.
    if (bloqueiaApontamento !== undefined && !(await podeGerenciarProposta(role, contexto, codemp, codpro))) {
      res.status(403).json({ error: "Sem permissão para gerenciar esta proposta" });
      return;
    }
    if (
      (bloqueiaExcedenteEstrutura !== undefined || bloqueiaExcedente !== undefined) &&
      !podeAprovarConfiguracaoProposta(role, contexto)
    ) {
      res.status(403).json({
        error: "Mudar esta configuração exige aprovação — solicite a mudança para admin, gestor do Comercial ou da Diretoria",
      });
      return;
    }

    // Com pedido pendente pro mesmo campo, o caminho é decidir o pedido (em Aprovações), não
    // mudar por fora: senão a decisão depois aplicaria de novo, com o "de" já errado.
    const camposEnviados = Object.entries({ bloqueiaExcedenteEstrutura, bloqueiaApontamento, bloqueiaExcedente })
      .filter(([, valor]) => valor !== undefined)
      .map(([nome]) => nome);
    const pendente = await prisma.solicitacaoConfiguracaoProposta.findFirst({
      where: { codemp, codpro, status: "pendente", campo: { in: camposEnviados } },
      select: { campo: true },
    });
    if (pendente) {
      res.status(409).json({
        error: `Existe uma solicitação pendente para "${pendente.campo}" nesta proposta — decida o pedido em Aprovações antes de mudar por aqui`,
      });
      return;
    }

    // Valores efetivos ANTES da troca (mesma resolução "sem linha = default" usada na
    // validação/leitura) — é o "de" dos eventos de auditoria abaixo.
    const configAntes = {
      bloqueiaExcedenteEstrutura: await propostaBloqueiaExcedenteEstrutura(codemp, codpro),
      ...(await configBloqueioProposta(codemp, codpro)),
    };

    // Upsert dedicado — não reaproveita o POST .../modo (imutável depois da 1ª alocação).
    // Cria a linha com o modo já resolvido (esta tela só existe em modo "estrutura") se
    // ainda não existir nenhuma, ou só atualiza os campos enviados sem tocar no modo já gravado.
    const modoAtual = (await resolverModoAlocacao(codemp, codpro)) ?? "estrutura";
    const dadosFinais = {
      bloqueiaExcedenteEstrutura: bloqueiaExcedenteEstrutura ?? configAntes.bloqueiaExcedenteEstrutura,
      bloqueiaApontamento: bloqueiaApontamento ?? configAntes.bloqueiaApontamento,
      bloqueiaExcedente: bloqueiaExcedente ?? configAntes.bloqueiaExcedente,
    };
    const operacoes: Prisma.PrismaPromise<unknown>[] = [
      prisma.propostaModoAlocacao.upsert({
        where: { codemp_codpro: { codemp, codpro } },
        create: { codemp, codpro, modo: modoAtual, ...dadosFinais, definidoPor: contexto.consultor?.codusu ?? null },
        update: dadosFinais,
      }),
    ];

    // Cada campo muda uma regra de negócio distinta — evento PRÓPRIO por campo (não
    // PROPOSTA_ALTERADA genérico) e com tone dedicado no frontend (auditoriaVisual.tsx), pra
    // dar destaque na linha do tempo. Só grava se realmente mudou (idempotência: reenviar o
    // mesmo valor não polui o histórico).
    const entidadeComum = {
      origem: "tela" as const,
      usuarioId: user.id,
      codemp,
      codpro,
      entidadeTipo: ENTIDADES_AUDITORIA.PROPOSTA,
      entidadeId: entidadeIdProposta(codemp, codpro),
      entidadeRotulo: `Proposta ${codemp}/${codpro}`,
      correlationId: req.correlationId!,
    };
    if (bloqueiaExcedenteEstrutura !== undefined && configAntes.bloqueiaExcedenteEstrutura !== bloqueiaExcedenteEstrutura) {
      operacoes.push(
        criarEventoAuditoria({
          ...entidadeComum,
          eventoTipo: EVENTOS_AUDITORIA.PROPOSTA_BLOQUEIO_EXCEDENTE_ALTERADO,
          alteracoes: {
            bloqueiaExcedenteEstrutura: {
              de: configAntes.bloqueiaExcedenteEstrutura,
              para: bloqueiaExcedenteEstrutura,
              rotulo: "Trava de excedente na estrutura",
            },
          },
          metadata: {
            bloqueio_de: configAntes.bloqueiaExcedenteEstrutura ? "Ligado" : "Desligado",
            bloqueio_para: bloqueiaExcedenteEstrutura ? "Ligado" : "Desligado",
          },
        })
      );
    }
    if (bloqueiaApontamento !== undefined && configAntes.bloqueiaApontamento !== bloqueiaApontamento) {
      operacoes.push(
        criarEventoAuditoria({
          ...entidadeComum,
          eventoTipo: EVENTOS_AUDITORIA.PROPOSTA_BLOQUEIO_APONTAMENTO_ALTERADO,
          alteracoes: {
            bloqueiaApontamento: { de: configAntes.bloqueiaApontamento, para: bloqueiaApontamento, rotulo: "Bloquear apontamentos" },
          },
          metadata: {
            bloqueio_de: configAntes.bloqueiaApontamento ? "Ligado" : "Desligado",
            bloqueio_para: bloqueiaApontamento ? "Ligado" : "Desligado",
          },
        })
      );
    }
    if (bloqueiaExcedente !== undefined && configAntes.bloqueiaExcedente !== bloqueiaExcedente) {
      operacoes.push(
        criarEventoAuditoria({
          ...entidadeComum,
          eventoTipo: EVENTOS_AUDITORIA.PROPOSTA_BLOQUEIO_HORAS_EXCEDENTES_ALTERADO,
          alteracoes: {
            bloqueiaExcedente: { de: configAntes.bloqueiaExcedente, para: bloqueiaExcedente, rotulo: "Bloquear horas excedentes" },
          },
          metadata: {
            bloqueio_de: configAntes.bloqueiaExcedente ? "Ligado" : "Desligado",
            bloqueio_para: bloqueiaExcedente ? "Ligado" : "Desligado",
          },
        })
      );
    }
    await prisma.$transaction(operacoes);

    res.json(dadosFinais);
  } catch (error) {
    handleError(res, error, "configuracao-alocacao");
  }
});

function formatHorasSimples(minutos: number): string {
  const totalMinutos = Math.round(minutos);
  const horas = Math.trunc(totalMinutos / 60);
  const resto = Math.abs(totalMinutos % 60);
  return `${horas}:${String(resto).padStart(2, "0")} h`;
}

async function validarSaldo(
  codemp: number,
  codpro: number,
  seqite: number,
  qtdhorNovo: number,
  opts?: { ignorarAtividadeId?: number; estruturaAtividadeId?: number }
): Promise<{ ok: true } | { ok: false; erro: string }> {
  // Modo "estrutura": o teto é a duração do nó-folha da EAP, não o item inteiro — o
  // teto do item já foi garantido quando o nó foi criado/editado (ver validarSomaEstrutura).
  if (opts?.estruturaAtividadeId != null) {
    const no = await prisma.estruturaAtividade.findUnique({ where: { id: opts.estruturaAtividadeId } });
    if (!no) return { ok: false, erro: "Atividade da estrutura não encontrada" };
    if (no.tipo !== "atividade") return { ok: false, erro: "Só é possível alocar consultor em atividades-folha, não em pastas" };
    if (no.duracaoHoras == null) return { ok: false, erro: "Atividade sem duração definida" };

    const existentesNo = await prisma.atividadeConsultor.findMany({
      where: { estruturaAtividadeId: opts.estruturaAtividadeId, sitreg: "A" },
    });
    const somaAtualNo = existentesNo
      .filter((a) => a.id !== opts.ignorarAtividadeId)
      .reduce((soma, a) => soma + (a.qtdhor ?? 0), 0);
    if (somaAtualNo + qtdhorNovo > no.duracaoHoras) {
      return {
        ok: false,
        erro: `Horas excedem o saldo da atividade (disponível: ${formatHorasSimples(no.duracaoHoras - somaAtualNo)}, tentando alocar: ${formatHorasSimples(qtdhorNovo)})`,
      };
    }
    return { ok: true };
  }

  const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
  if (!item) return { ok: false, erro: "Item de proposta não encontrado" };
  // Item sumido do Senior (ver varrerRemovidos.ts) não recebe alocação nova.
  if (item.removidoEmSenior != null) return { ok: false, erro: "Este item foi removido do Senior — não é possível alocar horas nele" };
  if (item.qtdhor == null) return { ok: false, erro: "Item sem horas definidas na proposta" };

  const existentes = await prisma.atividadeConsultor.findMany({
    where: { codemp, codpro, seqite, sitreg: "A" },
  });
  const somaAtual = existentes
    .filter((a) => a.id !== opts?.ignorarAtividadeId)
    .reduce((soma, a) => soma + (a.qtdhor ?? 0), 0);

  if (somaAtual + qtdhorNovo > item.qtdhor) {
    return {
      ok: false,
      erro: `Horas excedem o saldo do item (disponível: ${formatHorasSimples(item.qtdhor - somaAtual)}, tentando alocar: ${formatHorasSimples(qtdhorNovo)})`,
    };
  }
  return { ok: true };
}

// Checagem 2 da EAP: soma da duração de todas as atividades-folha da árvore não pode
// passar do total de horas do item — roda ao criar/editar um nó, não ao alocar
// consultor (isso é a checagem 1, dentro de validarSaldo acima).
async function validarSomaEstrutura(
  codemp: number,
  codpro: number,
  seqite: number,
  ignorarNoId: number | null,
  duracaoNova: number
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
  if (!item) return { ok: false, erro: "Item de proposta não encontrado" };
  // Item sumido do Senior (ver varrerRemovidos.ts) não recebe atividade nova na EAP.
  if (item.removidoEmSenior != null) return { ok: false, erro: "Este item foi removido do Senior — não é possível alocar horas nele" };
  if (item.qtdhor == null) return { ok: false, erro: "Item sem horas definidas na proposta" };

  const folhas = await prisma.estruturaAtividade.findMany({ where: { codemp, codpro, seqite, tipo: "atividade" } });
  const somaAtual = folhas
    .filter((n) => n.id !== ignorarNoId)
    .reduce((soma, n) => soma + (n.duracaoHoras ?? 0), 0);

  if (somaAtual + duracaoNova > item.qtdhor) {
    return {
      ok: false,
      erro: `Duração excede o saldo do item (disponível: ${formatHorasSimples(item.qtdhor - somaAtual)}, tentando usar: ${formatHorasSimples(duracaoNova)})`,
    };
  }
  return { ok: true };
}

// EAP (Estrutura Analítica de Projeto) — pastas + atividades-folha dentro de um item,
// só existe pra propostas em modo "estrutura" (ver resolverModoAlocacao acima).
// Cronograma exclusivo da proposta inteira (não por item) — todos os itens da proposta
// entram como âncora da lista, e cada um carrega sua própria árvore de pastas/atividades
// (EstruturaAtividade). Uma atividade sempre pertence à árvore de UM item (seqite), então
// "só pode ser adicionada abaixo da pasta do item" já é garantido pela própria FK —
// aqui só juntamos tudo numa resposta só, pra tela ficar numa página única.
alocacaoRouter.get("/propostas/:codemp/:codpro/cronograma", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);

    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } }, include: { cliente: true } });
    if (!proposta || proposta.sitpro == null || !SITPRO_ALOCAVEL.includes(proposta.sitpro)) {
      res.status(404).json({ error: "Proposta não encontrada ou não alocável" });
      return;
    }

    // Mesma regra da lista e do /itens: proposta no escopo aparece com todos os itens.
    if (!(await podeVerProposta(permitidos, codemp, codpro))) {
      res.status(403).json({ error: "Sem acesso a esta proposta" });
      return;
    }
    // `removidoEmSenior: null` — item que sumiu do Senior (ver varrerRemovidos.ts) some
    // do Cronograma inteiro, subárvore (EstruturaAtividade/AtividadeConsultor) incluída,
    // já que `seqites` abaixo é a base de tudo que a tela monta. Mesmo padrão de
    // `routes/pedidos.ts` (registro removido não alimenta lista/soma) — bug real achado
    // 16-17/09/2026 na Proposta 8659 (itens já excluídos continuavam na árvore).
    const itens = await prisma.propostaItem.findMany({
      where: { codemp, codpro, removidoEmSenior: null },
      orderBy: { seqite: "asc" },
    });
    if (itens.length === 0) {
      res.status(404).json({ error: "Proposta sem itens" });
      return;
    }

    const seqites = itens.map((i) => i.seqite);
    // Nós ligados a um item (seqite preenchido) — filtro redundante em runtime (a query
    // já garante isso), só pra o TS parar de tratar seqite como number|null daqui pra
    // frente (o campo virou opcional no schema pra existirem pastas raiz, ver abaixo).
    const nos = (
      await prisma.estruturaAtividade.findMany({
        where: { codemp, codpro, seqite: { in: seqites } },
        orderBy: { ordem: "asc" },
      })
    ).filter((n): n is typeof n & { seqite: number } => n.seqite != null);

    // Pastas raiz da proposta (seqite null) — agrupam itens entre si, ver
    // PropostaItemPosicao. Entram na mesma lista achatada que os nós normais pro
    // frontend montar uma árvore só; carregam junto a posição de cada item (pra saber
    // dentro de qual pasta raiz — ou solto, se não houver linha em PropostaItemPosicao).
    const pastasRaiz = await prisma.estruturaAtividade.findMany({
      where: { codemp, codpro, seqite: null },
      orderBy: { ordem: "asc" },
    });
    const posicoesItens = await prisma.propostaItemPosicao.findMany({ where: { codemp, codpro, seqite: { in: seqites } } });
    const posicaoPorSeqite = new Map(posicoesItens.map((p) => [p.seqite, p.parentId]));
    // Período e observação do item (PropostaItem é espelho do Senior, não guarda isso).
    const planejamentosItens = await prisma.propostaItemPlanejamento.findMany({ where: { codemp, codpro, seqite: { in: seqites } } });
    const planejamentoPorSeqite = new Map(planejamentosItens.map((p) => [p.seqite, p]));

    const todosOsNos = [...nos, ...pastasRaiz];
    const nosIds = todosOsNos.map((n) => n.id);
    const alocacoes =
      nosIds.length > 0
        ? await prisma.atividadeConsultor.findMany({
            where: { estruturaAtividadeId: { in: nosIds }, sitreg: "A" },
            include: { fase: true },
          })
        : [];
    const codforUnicos = [
      ...new Set([...alocacoes.map((a) => a.codfor), ...todosOsNos.map((n) => n.responsavelCodfor).filter((c): c is number => c != null)]),
    ];
    const consultores =
      codforUnicos.length > 0 ? await prisma.consultor.findMany({ where: { codfor: { in: codforUnicos } } }) : [];
    const consultorPorCodfor = new Map(consultores.map((c) => [c.codfor, c]));
    const alocacoesPorNo = new Map<number, typeof alocacoes>();
    for (const a of alocacoes) {
      if (a.estruturaAtividadeId == null) continue;
      if (!alocacoesPorNo.has(a.estruturaAtividadeId)) alocacoesPorNo.set(a.estruturaAtividadeId, []);
      alocacoesPorNo.get(a.estruturaAtividadeId)!.push(a);
    }
    const nomePorId = new Map(todosOsNos.map((n) => [n.id, n.nome]));
    // Departamento do item de cada alocação — a alocação carrega o próprio `seqite`
    // (AtividadeConsultor.seqite), então não depende de descer pelo nó/pasta pra achar o
    // item dono. Usado só pra decidir podeAutorizarExcedente por alocação, abaixo.
    const depexePorSeqite = new Map(itens.map((i) => [i.seqite, i.depexe]));
    // Pendência de sincronização mais recente por alocação — uma query só pra todas de uma
    // vez (nunca por nó dentro do loop de mapNo, custo N+1). `SincronizacaoPendente.atividadeId`
    // já é FK direta pra AtividadeConsultor.id (mais simples que o casamento via payload que
    // RAT precisa fazer). Só os tipos com write-back real de alocação — `remover_atividade`
    // fica de fora (não há write-back de exclusão a confirmar pro indicador "chegou no
    // Senior"; a alocação já foi soft-deletada de qualquer forma).
    const pendenciasAlocacao =
      alocacoes.length > 0
        ? await prisma.sincronizacaoPendente.findMany({
            where: {
              atividadeId: { in: alocacoes.map((a) => a.id) },
              tipo: { in: ["criar_atividade", "editar_atividade"] },
              ...FILTRO_SEM_EDICAO_SUBSTITUIDA,
            },
            select: { atividadeId: true, status: true, ultimoErro: true },
            orderBy: { id: "desc" },
          })
        : [];
    const pendenciaPorAtividadeId = new Map<number, { status: string; ultimoErro: string | null }>();
    for (const p of pendenciasAlocacao) {
      if (!pendenciaPorAtividadeId.has(p.atividadeId)) {
        pendenciaPorAtividadeId.set(p.atividadeId, { status: p.status, ultimoErro: p.ultimoErro });
      }
    }
    const nosPorSeqite = new Map<number, typeof nos>();
    for (const n of nos) {
      if (!nosPorSeqite.has(n.seqite)) nosPorSeqite.set(n.seqite, []);
      nosPorSeqite.get(n.seqite)!.push(n);
    }

    // "Horas realizadas" por alocação — mesmo cálculo de carregarAtividadesVisiveis em
    // atividades.ts: sessões de execução ainda não confirmadas (nem excluídas — ver
    // excluidaEm no schema) + RatItem já confirmados/sincronizados (nunca as duas fontes ao
    // mesmo tempo pra mesma sessão), EXCETO o de uma RAT cancelada (sitrat=5) — RAT
    // cancelada não é trabalho realizado.
    // `> 0n`, não só `!= null`: ver comentário equivalente na rota /consultores, mais acima
    // neste arquivo — seqati=0 não é um seqAti real, e sem essa guarda uma única alocação
    // zerada rouba pra si a soma de todo RatItem de seqati=0 do banco inteiro.
    const seqatisValidos = [...new Set(alocacoes.map((a) => a.seqati).filter((s): s is bigint => s != null && s > 0n))];
    const ratItemsComHoras =
      seqatisValidos.length > 0
        ? await prisma.ratItem.findMany({
            where: {
              seqati: { in: seqatisValidos },
              horini: { not: null },
              horfim: { not: null },
              ...filtroRatItemRealizado(),
            },
            select: { seqati: true, horini: true, horfim: true },
          })
        : [];
    const minutosRealizadosPorSeqati = new Map<bigint, number>();
    for (const item of ratItemsComHoras) {
      if (item.seqati == null || item.horini == null || item.horfim == null) continue;
      minutosRealizadosPorSeqati.set(item.seqati, (minutosRealizadosPorSeqati.get(item.seqati) ?? 0) + (item.horfim - item.horini));
    }
    const sessoesNaoConfirmadas =
      alocacoes.length > 0
        ? await prisma.atividadeSessaoExecucao.findMany({
            where: { atividadeId: { in: alocacoes.map((a) => a.id) }, confirmada: false, fim: { not: null }, excluidaEm: null },
            select: { atividadeId: true, inicio: true, fim: true },
          })
        : [];
    // Mesmo cuidado de domain/tetoAtividade.ts: soma em milissegundos e arredonda uma vez
    // por atividade, senao sessao de menos de 30s conta zero.
    const msRealizadosPorAtividadeId = new Map<number, number>();
    for (const s of sessoesNaoConfirmadas) {
      if (s.fim == null) continue;
      msRealizadosPorAtividadeId.set(s.atividadeId, (msRealizadosPorAtividadeId.get(s.atividadeId) ?? 0) + (s.fim.getTime() - s.inicio.getTime()));
    }
    const minutosRealizadosPorAtividadeId = new Map<number, number>();
    for (const [id, ms] of msRealizadosPorAtividadeId) minutosRealizadosPorAtividadeId.set(id, Math.round(ms / 60000));
    function horasRealizadasDaAlocacao(a: (typeof alocacoes)[number]): number {
      return (
        (a.seqati != null && a.seqati > 0n ? minutosRealizadosPorSeqati.get(a.seqati) ?? 0 : 0) +
        (minutosRealizadosPorAtividadeId.get(a.id) ?? 0)
      );
    }

    // 1 query só pra proposta inteira (nunca por nó/alocação dentro do loop de mapNo) — ver
    // domain/bloqueioApontamento.ts.
    const cfgBloqueioProposta = await configBloqueioProposta(codemp, codpro);

    function mapNo(n: (typeof todosOsNos)[number]) {
      const alocacoesDoNo = alocacoesPorNo.get(n.id) ?? [];
      const horasAlocadas = alocacoesDoNo.reduce((soma, a) => soma + (a.qtdhor ?? 0), 0);
      const horasRealizadas = alocacoesDoNo.reduce((soma, a) => soma + horasRealizadasDaAlocacao(a), 0);
      // Soma das AtividadeConsultor.horasExcedentes do nó — deliberadamente fora do cálculo
      // de `saldo` acima (excedente não conta contra o contratado do item, é o que autoriza
      // estourar; ver comentário do campo no schema). Só exibição (pedido de mostrar o
      // excedente já concedido na árvore), sem efeito em nenhuma validação.
      const horasExcedentes = alocacoesDoNo.reduce((soma, a) => soma + a.horasExcedentes, 0);
      // Pior caso entre as alocações do nó (mesmo "pior caso vence" de calcularIntegracaoErp
      // agregando por RAT). Null (sem badge) pra pasta/item e pra atividade ainda sem
      // consultor — `calcularIntegracaoErp([])` devolveria "pendente", o que seria enganoso
      // aqui: não é "aguardando o Senior", é "nada pra sincronizar ainda".
      const integracaoErp: IntegracaoErpStatus | null =
        alocacoesDoNo.length > 0
          ? calcularIntegracaoErp(
              alocacoesDoNo.map((a) => ({
                confirmado: a.seqati != null && a.seqati > 0n,
                pendencia: pendenciaPorAtividadeId.get(a.id),
              }))
            )
          : null;
      // Mensagem de erro pro tooltip do badge — só quando o agregado é "falha" (nos outros
      // status o rótulo genérico já basta). Pega a primeira alocação não confirmada com
      // pendência de erro real; "invalido" nunca grava ultimoErro (ver outboxSenior.ts,
      // payloadDeAlocacaoInvalido), então ganha uma frase própria aqui.
      let integracaoErpErro: string | null = null;
      if (integracaoErp === "falha") {
        for (const a of alocacoesDoNo) {
          if (a.seqati != null && a.seqati > 0n) continue;
          const pendencia = pendenciaPorAtividadeId.get(a.id);
          if (pendencia?.ultimoErro) {
            integracaoErpErro = pendencia.ultimoErro;
            break;
          }
          if (pendencia?.status === "invalido") {
            integracaoErpErro = "Alocação sem horas definidas — nunca chegou a ser enviada ao Senior.";
            break;
          }
        }
      }
      return {
        id: n.id,
        parentId: n.parentId,
        tipo: n.tipo,
        nome: n.nome,
        ordem: n.ordem,
        duracaoHoras: n.duracaoHoras,
        dataPrevistaInicio: n.dataPrevistaInicio,
        dataPrevistaFim: n.dataPrevistaFim,
        predecessoraId: n.predecessoraId,
        predecessoraNome: n.predecessoraId != null ? nomePorId.get(n.predecessoraId) ?? null : null,
        percentualConcluido: n.percentualConcluido,
        // Manual, só relevante em tipo="atividade" — "bloqueada" nunca vem daqui, é
        // sempre derivada no frontend (derivarStatus) a partir da predecessora.
        status: n.status,
        responsavelCodfor: n.responsavelCodfor,
        responsavelNome:
          n.responsavelCodfor != null
            ? consultorPorCodfor.get(n.responsavelCodfor)?.nomcom ?? consultorPorCodfor.get(n.responsavelCodfor)?.nomfor ?? null
            : null,
        observacao: n.observacao,
        horasAlocadas,
        horasRealizadas,
        horasExcedentes,
        // Label/tom já resolvidos no servidor (mesmo padrão de sitproLabel/sitproTone acima
        // e de RatRow em routes/rats.ts) — o frontend só exibe, não recalcula domínio.
        integracaoErpLabel: integracaoErp != null ? integracaoErpLabel(integracaoErp) : null,
        integracaoErpTone: integracaoErp != null ? integracaoErpTone(integracaoErp) : null,
        integracaoErpErro,
        saldo: n.duracaoHoras != null ? n.duracaoHoras - horasAlocadas : null,
        // Mesmo bug/checagem do KPI "Horas divergentes" em GET /propostas — aqui já dá pra
        // marcar o nó exato, não só a proposta. `duracaoHoras == null` fica de fora (nunca
        // definido, não é "divergente").
        horasDivergentes: n.tipo === "atividade" && n.responsavelCodfor != null && n.duracaoHoras != null && n.duracaoHoras !== horasAlocadas,
        alocacoes: alocacoesDoNo.map((a) => {
          const depexeDoItem = depexePorSeqite.get(a.seqite);
          const bloqueio = resolverBloqueioComConfig(cfgBloqueioProposta, a);
          return {
            id: a.id,
            codfor: a.codfor,
            consultorNome: consultorPorCodfor.get(a.codfor)?.nomcom ?? consultorPorCodfor.get(a.codfor)?.nomfor ?? `Fornecedor ${a.codfor}`,
            qtdhor: a.qtdhor,
            horasExcedentes: a.horasExcedentes,
            horasRealizadas: horasRealizadasDaAlocacao(a),
            fasid: a.fasid,
            faseDes: a.fase.fasdes,
            dataPrevistaInicio: a.dataPrevistaInicio,
            dataPrevistaFim: a.dataPrevistaFim,
            // BigInt não serializa em JSON direto — string, igual ao resto da base (ver
            // outboxSenior.ts). null = alocação ainda não confirmada pelo Senior.
            seqati: a.seqati != null ? a.seqati.toString() : null,
            // Mesma regra/nome de carregarAtividadesVisiveis em atividades.ts: liberar horas
            // acima do planejado é decisão de gestor; quem executa só pede.
            podeAutorizarExcedente: depexeDoItem != null && gerenciaDepartamento(role, contexto, depexeDoItem),
            souOExecutor: contexto.consultor?.codfor != null && contexto.consultor.codfor > 0 && contexto.consultor.codfor === a.codfor,
            // Valores brutos desta alocação (pra editar no Drawer) e já combinados com a
            // proposta (pra desabilitar botão sem o frontend saber a regra) — ver
            // domain/bloqueioApontamento.ts.
            bloqueiaApontamento: a.bloqueiaApontamento,
            bloqueiaExcedente: a.bloqueiaExcedente,
            bloqueadoApontamentoEfetivo: bloqueio.bloqueadoApontamento,
            bloqueadoExcedenteEfetivo: bloqueio.bloqueadoExcedente,
          };
        }),
      };
    }

    const podeGerenciarEstaProposta = await podeGerenciarProposta(role, contexto, codemp, codpro);
    // Última solicitação de CADA campo, qualquer status — não só as pendentes. Alimenta o
    // indicador visual (aguardando/aprovado/reprovado, ver IconeStatusSolicitacao no
    // frontend) ao lado de cada checkbox: pendente ainda trava a edição (mesma regra de
    // sempre), aprovada/reprovada só fica à vista como contexto de "o que aconteceu da
    // última vez que alguém pediu isso" — não trava nada.
    const ultimasSolicitacoesConfig = await prisma.solicitacaoConfiguracaoProposta.findMany({
      where: { codemp, codpro },
      orderBy: { criadoEm: "desc" },
      distinct: ["campo"],
      select: {
        campo: true,
        status: true,
        valorSolicitado: true,
        criadoEm: true,
        decididoEm: true,
        observacaoDecisao: true,
        solicitante: { select: { nome: true } },
        decididoPor: { select: { nome: true } },
      },
    });

    res.json({
      proposta: {
        codemp,
        codpro,
        numprj: proposta.numprj,
        cliente: `${proposta.cliente.codcli} - ${proposta.cliente.nomcli}`,
        sitproLabel: sitproLabel(proposta.sitpro),
        sitproTone: sitproTone(proposta.sitpro),
        // Cria/renomeia/exclui pasta raiz e agrupa itens dentro dela — ação de nível de
        // proposta inteira, não de um item/departamento específico (ver
        // podeGerenciarProposta).
        podeGerenciarProposta: podeGerenciarEstaProposta,
        // Desliga o bypass "Salvar mesmo excedendo" da edição de duração (ver
        // PATCH /propostas/:codemp/:codpro/configuracao-alocacao e o campo no schema).
        bloqueiaExcedenteEstrutura: await propostaBloqueiaExcedenteEstrutura(codemp, codpro),
        // Bloqueio de apontamento/excedente em nível de proposta inteira — ver
        // domain/bloqueioApontamento.ts e o checkbox equivalente no Cronograma.
        bloqueiaApontamento: cfgBloqueioProposta.bloqueiaApontamento,
        bloqueiaExcedente: cfgBloqueioProposta.bloqueiaExcedente,
        // Alçada pra DECIDIR essas 3 flags (admin/gestor do Comercial/gestor da Diretoria) —
        // quem não tem, o Cronograma faz PEDIR em vez de mudar direto.
        podeAprovarConfiguracao: podeAprovarConfiguracaoProposta(role, contexto),
        // Última solicitação de cada campo (qualquer status) — pendente trava o checkbox
        // (o caminho de mudar passa a ser decidir o pedido em Aprovações); aprovada/
        // reprovada só ilustra o desfecho da última vez que alguém pediu.
        solicitacoesConfigPorCampo: ultimasSolicitacoesConfig.map((s) => ({
          campo: s.campo,
          status: s.status,
          valorSolicitado: s.valorSolicitado,
          solicitanteNome: s.solicitante?.nome ?? "Usuário removido",
          criadoEm: s.criadoEm,
          decididoEm: s.decididoEm,
          decisorNome: s.decididoPor?.nome ?? null,
          observacaoDecisao: s.observacaoDecisao,
        })),
      },
      // Pastas raiz da proposta — organizacionais, fora do escopo de qualquer item;
      // servem só pra agrupar itens entre si (parentId de EstruturaAtividade normal,
      // igual pasta comum — a diferença é só não ter seqite).
      pastasRaiz: pastasRaiz.map((p) => ({ ...mapNo(p), podeEditar: podeGerenciarEstaProposta })),
      itens: itens.map((item) => ({
        seqite: item.seqite,
        codser: item.codser,
        despro: item.despro,
        depexe: item.depexe,
        depexeLabel: depexeLabel(item.depexe),
        qtdhorItem: item.qtdhor,
        podeEditar: podeMexerNoItem(role, contexto, "criar", item.depexe, proposta.depexe),
        // Pasta raiz onde este item foi agrupado, ou null se estiver solto (padrão —
        // comportamento de sempre, direto na raiz da árvore da proposta).
        parentId: posicaoPorSeqite.get(item.seqite) ?? null,
        dataPrevistaInicio: planejamentoPorSeqite.get(item.seqite)?.dataPrevistaInicio ?? null,
        dataPrevistaFim: planejamentoPorSeqite.get(item.seqite)?.dataPrevistaFim ?? null,
        observacao: planejamentoPorSeqite.get(item.seqite)?.observacao ?? null,
        nos: (nosPorSeqite.get(item.seqite) ?? []).map(mapNo),
      })),
    });
  } catch (error) {
    handleError(res, error, "cronograma");
  }
});

// PDF do relatório impresso do Cronograma: abre a página do próprio frontend num Chromium headless
// (mesmo mecanismo do PDF do Resultado 5S) com o token de quem pediu, então sai idêntico ao "Imprimir".
// O acesso é o do GET .../cronograma — o que o usuário não enxerga na tela também não vira PDF.
alocacaoRouter.post("/propostas/:codemp/:codpro/cronograma/pdf", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    if (!Number.isFinite(codemp) || !Number.isFinite(codpro)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    const permitidos = await departamentosPermitidos(role, contexto);
    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } } });
    if (!proposta || proposta.sitpro == null || !SITPRO_ALOCAVEL.includes(proposta.sitpro)) {
      res.status(404).json({ error: "Proposta não encontrada ou não alocável" });
      return;
    }
    if (!(await podeVerProposta(permitidos, codemp, codpro))) {
      res.status(403).json({ error: "Sem acesso a esta proposta" });
      return;
    }

    const b = req.body ?? {};
    const escolher = <T extends string>(valor: unknown, validos: readonly T[], padrao: T): T => validos.find((v) => v === valor) ?? padrao;
    const conteudo = escolher(b.conteudo, ["tabela", "gantt", "ambos"] as const, "ambos");
    const nivel = escolher(b.nivel, ["resumido", "detalhado"] as const, "detalhado");
    const params = new URLSearchParams({
      conteudo,
      nivel,
      escala: escolher(b.escala, ["auto", "semana", "mes"] as const, "auto"),
      tema: escolher(b.tema, ["claro", "escuro"] as const, "claro"),
      orientacao: escolher(b.orientacao, ["retrato", "paisagem"] as const, "paisagem"),
    });
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const pdf = await gerarPdfDaPagina(`/projetos/alocacao/${codemp}/${codpro}/cronograma/relatorio?${params.toString()}`, token);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="cronograma-${codpro}-${conteudo}-${nivel}.pdf"`);
    res.send(pdf);
  } catch (error) {
    if (error instanceof RelatorioPdfError) {
      console.error("[alocacao:cronograma-pdf]", error.message);
      res.status(error.status).json({ error: error.message });
      return;
    }
    handleError(res, error, "cronograma-pdf");
  }
});

alocacaoRouter.post("/estrutura", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.body?.codemp);
    const codpro = Number(req.body?.codpro);
    // seqite ausente = pasta raiz da proposta (agrupa itens entre si, ver
    // PropostaItemPosicao) — só tipo "pasta" pode ser raiz, atividade sempre pertence a
    // um item.
    const seqiteRaw = req.body?.seqite;
    const seqite = seqiteRaw != null ? Number(seqiteRaw) : null;
    const tipo = req.body?.tipo;
    const nome = typeof req.body?.nome === "string" ? truncarNomeEstrutura(req.body.nome.trim()) : "";
    const parentId = req.body?.parentId != null ? Number(req.body.parentId) : null;
    if (![codemp, codpro].every(Number.isFinite) || (tipo !== "pasta" && tipo !== "atividade") || nome === "") {
      res.status(400).json({ error: "codemp, codpro, tipo (pasta|atividade) e nome são obrigatórios" });
      return;
    }
    if (seqite != null && !Number.isFinite(seqite)) {
      res.status(400).json({ error: "seqite inválido" });
      return;
    }
    if (seqite == null && tipo !== "pasta") {
      res.status(400).json({ error: "Só uma pasta pode ser raiz da proposta (sem seqite) — atividade sempre pertence a um item" });
      return;
    }

    const modo = await resolverModoAlocacao(codemp, codpro);
    if (modo !== "estrutura") {
      res.status(400).json({ error: "Esta proposta não está no modo de alocação por estrutura" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    if (seqite == null) {
      // Pasta raiz: permissão é no nível da proposta inteira (pode reunir itens de
      // departamentos diferentes, não dá pra checar contra um depexe só).
      if (!(await podeGerenciarProposta(role, contexto, codemp, codpro))) {
        res.status(403).json({ error: "Sem permissão para gerenciar esta proposta" });
        return;
      }
      if (parentId != null) {
        const pai = await prisma.estruturaAtividade.findUnique({ where: { id: parentId } });
        if (!pai || pai.codemp !== codemp || pai.codpro !== codpro || pai.seqite != null) {
          res.status(400).json({ error: "Pasta raiz de destino não encontrada" });
          return;
        }
        if (pai.tipo !== "pasta") {
          res.status(400).json({ error: "Só é possível criar dentro de uma pasta" });
          return;
        }
      }
      const irmaosRaiz = await prisma.estruturaAtividade.findMany({ where: { codemp, codpro, seqite: null, parentId } });
      const ordemRaiz = irmaosRaiz.length > 0 ? Math.max(...irmaosRaiz.map((n) => n.ordem)) + 1 : 0;
      const novaPastaRaiz = await prisma.estruturaAtividade.create({
        data: { codemp, codpro, seqite: null, parentId, tipo: "pasta", nome, ordem: ordemRaiz, criadoPor: contexto.consultor?.codusu ?? null },
      });
      res.status(201).json({ id: novaPastaRaiz.id });
      return;
    }

    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item || item.depexe == null) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }
    // Item sumido do Senior (ver varrerRemovidos.ts) não recebe nó novo na EAP.
    if (item.removidoEmSenior != null) {
      res.status(400).json({ error: "Este item foi removido do Senior — não é possível criar atividade nele" });
      return;
    }

    if (!podeMexerNoItem(role, contexto, "criar", item.depexe, await depexeDaProposta(codemp, codpro))) {
      res.status(403).json({ error: "Sem permissão para editar a estrutura deste departamento" });
      return;
    }

    if (parentId != null) {
      const pai = await prisma.estruturaAtividade.findUnique({ where: { id: parentId } });
      if (!pai || pai.codemp !== codemp || pai.codpro !== codpro || pai.seqite !== seqite) {
        res.status(400).json({ error: "Pasta pai não encontrada" });
        return;
      }
      if (pai.tipo !== "pasta") {
        res.status(400).json({ error: "Só é possível criar dentro de uma pasta" });
        return;
      }
    }

    let duracaoHoras: number | null = null;
    let dataPrevistaInicio: Date | null = null;
    let dataPrevistaFim: Date | null = null;
    let predecessoraId: number | null = null;
    if (tipo === "atividade") {
      duracaoHoras = req.body?.duracaoHoras != null ? Number(req.body.duracaoHoras) : null;
      if (duracaoHoras != null) {
        const saldo = await validarSomaEstrutura(codemp, codpro, seqite, null, duracaoHoras);
        if (!saldo.ok) {
          res.status(400).json({ error: saldo.erro });
          return;
        }
      }
      dataPrevistaInicio = req.body?.dataPrevistaInicio ? new Date(req.body.dataPrevistaInicio) : null;
      dataPrevistaFim = req.body?.dataPrevistaFim ? new Date(req.body.dataPrevistaFim) : null;
      if (dataPrevistaInicio && dataPrevistaFim && dataPrevistaInicio > dataPrevistaFim) {
        res.status(400).json({ error: "Data de início não pode ser depois da data de fim" });
        return;
      }
      if (dataPrevistaInicio || dataPrevistaFim) {
        const arv = await carregarArvoreDatas(codemp, codpro);
        const erroPeriodo = validarNaFaixa(
          limitesHerdados(arv, parentId != null ? chaveNo(parentId) : chaveItem(seqite)),
          paraIso(dataPrevistaInicio),
          paraIso(dataPrevistaFim)
        );
        if (erroPeriodo) {
          res.status(400).json({ error: erroPeriodo });
          return;
        }
      }
      predecessoraId = req.body?.predecessoraId != null ? Number(req.body.predecessoraId) : null;
    }

    const irmaos = await prisma.estruturaAtividade.findMany({ where: { codemp, codpro, seqite, parentId } });
    const ordem = irmaos.length > 0 ? Math.max(...irmaos.map((n) => n.ordem)) + 1 : 0;

    const novo = await prisma.estruturaAtividade.create({
      data: {
        codemp,
        codpro,
        seqite,
        parentId,
        tipo,
        nome,
        ordem,
        duracaoHoras,
        dataPrevistaInicio,
        dataPrevistaFim,
        predecessoraId,
        criadoPor: contexto.consultor?.codusu ?? null,
      },
    });

    res.status(201).json({ id: novo.id });
  } catch (error) {
    handleError(res, error, "estrutura-criar");
  }
});

alocacaoRouter.patch("/estrutura/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const no = await prisma.estruturaAtividade.findUnique({ where: { id } });
    if (!no) {
      res.status(404).json({ error: "Nó não encontrado" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role, user } = ctx;

    if (no.seqite == null) {
      // Pasta raiz: permissão no nível da proposta inteira (ver POST /estrutura).
      if (!(await podeGerenciarProposta(role, contexto, no.codemp, no.codpro))) {
        res.status(403).json({ error: "Sem permissão para gerenciar esta proposta" });
        return;
      }
    } else {
      const item = await prisma.propostaItem.findUnique({
        where: { codemp_codpro_seqite: { codemp: no.codemp, codpro: no.codpro, seqite: no.seqite } },
      });
      if (!item || item.depexe == null) {
        res.status(404).json({ error: "Item de proposta não encontrado" });
        return;
      }
      // Item sumido do Senior (ver varrerRemovidos.ts) não recebe mudança na EAP — mesma
      // trava de POST /estrutura, aqui pro caminho de editar (duração, responsável, etc.).
      if (item.removidoEmSenior != null) {
        res.status(400).json({ error: "Este item foi removido do Senior — não é possível editar a atividade" });
        return;
      }
      if (!podeMexerNoItem(role, contexto, "editar", item.depexe, await depexeDaProposta(no.codemp, no.codpro))) {
        res.status(403).json({ error: "Sem permissão para editar a estrutura deste departamento" });
        return;
      }
    }

    const nome = typeof req.body?.nome === "string" && req.body.nome.trim() !== "" ? req.body.nome.trim() : undefined;
    let ordem = req.body?.ordem != null ? Number(req.body.ordem) : undefined;

    // Reorganização (mover pra dentro de outra pasta, ou pra raiz) — vale pra pasta e
    // atividade. Precisa impedir ciclo (mover uma pasta pra dentro de uma das suas
    // próprias subpastas) e recalcula a ordem pro final da nova lista de irmãos.
    let parentId: number | null | undefined;
    if (req.body?.parentId !== undefined) {
      parentId = req.body.parentId != null ? Number(req.body.parentId) : null;
      if (parentId != null) {
        if (parentId === no.id) {
          res.status(400).json({ error: "Não é possível mover um item pra dentro dele mesmo" });
          return;
        }
        const novoPai = await prisma.estruturaAtividade.findUnique({ where: { id: parentId } });
        // Pasta raiz (seqite null) só reparenta dentro de outra pasta raiz; pasta/atividade
        // ligada a um item só reparenta dentro do mesmo item — nunca mistura os dois
        // escopos (não faria sentido uma atividade "pular" pra debaixo de outro item por
        // aqui; pra mover o ITEM em si, ver POST .../itens/:seqite/posicao).
        if (!novoPai || novoPai.codemp !== no.codemp || novoPai.codpro !== no.codpro || novoPai.seqite !== no.seqite) {
          res.status(400).json({ error: "Pasta de destino não encontrada" });
          return;
        }
        if (novoPai.tipo !== "pasta") {
          res.status(400).json({ error: "Só é possível mover pra dentro de uma pasta" });
          return;
        }
        let atual: typeof novoPai | null = novoPai;
        while (atual?.parentId != null) {
          if (atual.parentId === no.id) {
            res.status(400).json({ error: "Não é possível mover uma pasta pra dentro de uma das suas próprias subpastas" });
            return;
          }
          atual = await prisma.estruturaAtividade.findUnique({ where: { id: atual.parentId } });
        }
      }
      if (ordem === undefined) {
        const irmaos = await prisma.estruturaAtividade.findMany({
          where: { codemp: no.codemp, codpro: no.codpro, seqite: no.seqite, parentId },
        });
        ordem = irmaos.length > 0 ? Math.max(...irmaos.map((n) => n.ordem)) + 1 : 0;
      }
    }

    let percentualConcluido: number | undefined;
    if (req.body?.percentualConcluido != null) {
      percentualConcluido = Number(req.body.percentualConcluido);
      if (!Number.isFinite(percentualConcluido) || percentualConcluido < 0 || percentualConcluido > 100) {
        res.status(400).json({ error: "percentualConcluido deve estar entre 0 e 100" });
        return;
      }
    }

    let duracaoHoras: number | null | undefined;
    let dataPrevistaInicio: Date | null | undefined;
    let dataPrevistaFim: Date | null | undefined;
    let predecessoraId: number | null | undefined;
    let status: string | null | undefined;
    let responsavelCodfor: number | null | undefined;
    let observacao: string | null | undefined;
    // Alocação (AtividadeConsultor) vinculada a este nó — buscada cedo (nome E duracaoHoras
    // podem precisar dela: nome vira `desAti` no Senior — ver montarPayloadAlocacao em
    // outboxSenior.ts —, duracaoHoras cascateia pro `qtdhor` dela), só quando o responsável
    // NÃO está mudando nesta requisição (troca de responsável já cuida da alocação sozinha,
    // no bloco próprio mais abaixo). Guardada aqui e reaproveitada lá embaixo pra não
    // consultar duas vezes o mesmo registro.
    let alocacaoVinculada: AtividadeConsultor | null = null;
    let houveMudancaResponsavel = false;
    let houveMudancaNome = false;

    // Observação e período valem pra qualquer tipo de nó (pasta raiz, pasta e atividade).
    if (req.body?.observacao !== undefined) {
      observacao = typeof req.body.observacao === "string" && req.body.observacao.trim() !== "" ? req.body.observacao.trim() : null;
    }
    for (const campo of ["dataPrevistaInicio", "dataPrevistaFim"] as const) {
      const bruto = req.body?.[campo];
      if (bruto !== undefined && bruto !== null && bruto !== "" && normalizarDataEntrada(bruto) == null) {
        res.status(400).json({ error: `${campo === "dataPrevistaInicio" ? "Data de início" : "Data de fim"} inválida` });
        return;
      }
    }
    if (req.body?.dataPrevistaInicio !== undefined) dataPrevistaInicio = paraDate(normalizarDataEntrada(req.body.dataPrevistaInicio));
    if (req.body?.dataPrevistaFim !== undefined) dataPrevistaFim = paraDate(normalizarDataEntrada(req.body.dataPrevistaFim));
    if (dataPrevistaInicio && dataPrevistaFim && dataPrevistaInicio > dataPrevistaFim) {
      res.status(400).json({ error: "Data de início não pode ser depois da data de fim" });
      return;
    }
    // Só vale como "edição de datas" o que de fato muda o gravado — o drawer manda as duas datas a
    // cada salvamento, e não pode barrar o resto da edição por causa de dado antigo.
    const inicioEfetivo = dataPrevistaInicio !== undefined ? dataPrevistaInicio : no.dataPrevistaInicio;
    const fimEfetivo = dataPrevistaFim !== undefined ? dataPrevistaFim : no.dataPrevistaFim;
    const datasMudaram = paraIso(inicioEfetivo) !== paraIso(no.dataPrevistaInicio) || paraIso(fimEfetivo) !== paraIso(no.dataPrevistaFim);

    if (no.tipo === "atividade") {
      if (req.body?.status !== undefined) {
        const statusValidos = ["nao_iniciada", "em_curso", "concluida"];
        if (req.body.status != null && !statusValidos.includes(req.body.status)) {
          res.status(400).json({ error: "status deve ser 'nao_iniciada', 'em_curso' ou 'concluida' ('bloqueada' é sempre calculada, nunca gravada)" });
          return;
        }
        status = req.body.status ?? null;
      }
      if (req.body?.responsavelCodfor !== undefined) {
        responsavelCodfor = req.body.responsavelCodfor != null ? Number(req.body.responsavelCodfor) : null;
        // Trocar/limpar o responsável troca a AtividadeConsultor por baixo (soft-delete +
        // criar outra, ver bloco mais abaixo) — depois que o Senior já confirmou a alocação
        // atual (seqati preenchido), isso deixaria um seqAti órfão por lá e criaria um novo
        // do zero pro mesmo trabalho. Barrado ANTES de qualquer escrita nesta requisição
        // (nó e alocação são trocados juntos, atomicamente): quem precisar corrigir de
        // verdade exclui a alocação (DELETE /alocacoes/:id) e aloca de novo, sem atalho por
        // aqui. Enquanto seqati ainda for null (alocação recém-criada, sync não confirmou),
        // a troca continua livre.
        if (responsavelCodfor !== no.responsavelCodfor) {
          const alocacaoAtual = await prisma.atividadeConsultor.findFirst({
            where: { estruturaAtividadeId: id, sitreg: "A" },
          });
          if (alocacaoAtual?.seqati != null) {
            res.status(400).json({
              error:
                "Esta atividade já foi confirmada pelo Senior — não é possível trocar o responsável. Exclua a alocação atual e aloque um novo consultor.",
            });
            return;
          }
        }
      }
      houveMudancaResponsavel = responsavelCodfor !== undefined && responsavelCodfor !== no.responsavelCodfor;
      // Item da área do Plano de Evolução só recebe consultor com a data prevista de fim do item preenchida (editada no Cronograma).
      if (houveMudancaResponsavel && responsavelCodfor != null && no.seqite != null) {
        const itemDoNo = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp: no.codemp, codpro: no.codpro, seqite: no.seqite } }, select: { depexe: true } });
        const dataItem = await garantirDataPrevistaFimItem({ codemp: no.codemp, codpro: no.codpro, seqite: no.seqite, depexe: itemDoNo?.depexe ?? null, codusu: contexto.consultor?.codusu ?? null });
        if (!dataItem.ok) {
          res.status(400).json({ error: dataItem.erro, codigo: "DATA_PREVISTA_ITEM" });
          return;
        }
      }
      // `nome` vira `desAti` no Senior — mudar só ele (sem duracaoHoras no body) também
      // precisa da alocação vinculada pra poder reenviar (pedido do Vitor, 14/09/2026: antes
      // só duracaoHoras/responsável cascateavam pro Senior, nome ficava pra próxima edição que
      // já disparasse envio — passou a reenviar na hora).
      houveMudancaNome = nome !== undefined && nome !== no.nome;
      if (!houveMudancaResponsavel && (houveMudancaNome || datasMudaram || req.body?.duracaoHoras !== undefined)) {
        alocacaoVinculada = await prisma.atividadeConsultor.findFirst({
          where: { estruturaAtividadeId: id, sitreg: "A" },
        });
      }
      if (req.body?.duracaoHoras !== undefined) {
        duracaoHoras = req.body.duracaoHoras != null ? Number(req.body.duracaoHoras) : null;
        // Distribuição pode ser provisória — `confirmarExcedente` deixa passar mesmo
        // estourando o saldo do item (o usuário já viu o aviso no drawer e confirmou).
        // Sem essa flag, continua bloqueando — é só um "leve" a mais, não uma trava. Mas se
        // a proposta ligou `bloqueiaExcedenteEstrutura`, esse bypass fica desligado — a
        // flag do body é ignorada e a validação sempre roda (ver
        // PropostaModoAlocacao.bloqueiaExcedenteEstrutura).
        if (duracaoHoras != null) {
          const bloqueiaExcedente = await propostaBloqueiaExcedenteEstrutura(no.codemp, no.codpro);
          if (req.body?.confirmarExcedente !== true || bloqueiaExcedente) {
            // no.seqite nunca é null aqui — só pasta pode ser raiz (tipo="atividade" sempre
            // pertence a um item, garantido na criação em POST /estrutura).
            const saldo = await validarSomaEstrutura(no.codemp, no.codpro, no.seqite!, no.id, duracaoHoras);
            if (!saldo.ok) {
              res.status(400).json({ error: saldo.erro });
              return;
            }
          }

          // Reduzir a duração nunca pode derrubar o qtdhor da alocação vinculada abaixo do
          // que já foi realizado — senão o consultor fica com apontamento já registrado
          // "sobrando" acima do novo teto. Integridade de dado, não autorização: roda
          // sempre, sem "confirmar mesmo assim" (mesmo espírito do bloqueio irmão em
          // PATCH /atividades/:id/horas-excedentes). Só quando o responsável NÃO está
          // trocando nesta mesma requisição — trocar soft-deleta a alocação atual e cria
          // outra do zero (branch mais abaixo), então o qtdhor dela nunca é escrito por
          // aqui, e não há o que proteger.
          if (!houveMudancaResponsavel && duracaoHoras !== no.duracaoHoras) {
            // Já buscada acima (fetch cedo, reaproveitado) — aqui só valida a redução.
            if (alocacaoVinculada && duracaoHoras < (alocacaoVinculada.qtdhor ?? 0)) {
              const { realizado } = await saldoDaAtividade(alocacaoVinculada);
              const minimoPermitido = Math.max(0, realizado - alocacaoVinculada.horasExcedentes);
              if (duracaoHoras < minimoPermitido) {
                res.status(409).json({
                  error: `Não é possível reduzir as horas alocadas abaixo de ${formatarMinutos(minimoPermitido)} — os apontamentos já registrados nesta atividade somam ${formatarMinutos(realizado)}${
                    alocacaoVinculada.horasExcedentes > 0
                      ? ` (considerando ${formatarMinutos(alocacaoVinculada.horasExcedentes)} de horas excedentes já autorizadas)`
                      : ""
                  }.`,
                });
                return;
              }
            }
          }
        }
      }
      if (req.body?.predecessoraId !== undefined) {
        predecessoraId = req.body.predecessoraId != null ? Number(req.body.predecessoraId) : null;
      }
    }

    // Hierarquia de datas (pasta raiz → item → pasta → atividade): o nó precisa caber no período do
    // ancestral mais próximo que tem data, e os descendentes precisam caber no dele. Mexer no período
    // do pai (ou mover o nó pra outro pai) que deixaria descendente fora devolve 409 com a lista, e o
    // front reenvia com `ajustarFilhos: true` pra encaixar tudo numa transação só.
    const mudouDePai = parentId !== undefined && parentId !== no.parentId;
    let ajustesDatas: Awaited<ReturnType<typeof montarOperacoesAjuste>> | null = null;
    if (datasMudaram || mudouDePai) {
      const arvDatas = await carregarArvoreDatas(no.codemp, no.codpro);
      const chave = chaveNo(no.id);
      const paiDestino =
        parentId !== undefined
          ? parentId != null
            ? chaveNo(parentId)
            : no.seqite != null
              ? chaveItem(no.seqite)
              : null
          : arvDatas.nos.get(chave)?.pai ?? null;
      const plano = planejarAlteracao(arvDatas, chave, {
        paiDestino,
        inicio: paraIso(inicioEfetivo),
        fim: paraIso(fimEfetivo),
        datasEditadas: datasMudaram,
      });
      if (plano.erro) {
        res.status(400).json({ error: plano.erro });
        return;
      }
      if (plano.impactos.length > 0) {
        if (req.body?.ajustarFilhos !== true) {
          res.status(409).json({
            codigo: "DATAS_FORA_DO_PAI",
            error: "Há itens abaixo com datas fora do novo período.",
            impactos: plano.impactos,
          });
          return;
        }
        ajustesDatas = await montarOperacoesAjuste(no.codemp, no.codpro, plano.impactos, contexto.consultor?.codusu ?? null);
      }
    }

    await prisma.$transaction([
      ...(ajustesDatas?.operacoes ?? []),
      prisma.estruturaAtividade.update({
        where: { id },
        data: {
          nome,
          ordem,
          parentId,
          percentualConcluido,
          duracaoHoras,
          dataPrevistaInicio,
          dataPrevistaFim,
          predecessoraId,
          status,
          responsavelCodfor,
          observacao,
        },
      }),
    ]);
    if (ajustesDatas && ajustesDatas.alocacoes.length > 0) {
      await auditarEEnviarDatasAlocacoes(ajustesDatas.alocacoes, user.id, req.correlationId!);
    }

    // A alocação que alimenta o Senior (AtividadeConsultor) é criada/atualizada aqui, nunca
    // só pelo campo do nó — editar o nó por aqui nunca propagava pra AtividadeConsultor, e
    // por isso nunca enfileirava nada pro Senior. Dois bugs reais (não teóricos) da mesma
    // causa: duracaoHoras mudava sem cascatear pro qtdhor (10/08/2026, alocação do Eli
    // Venturi, proposta 8688) e responsavelCodfor mudava sem NUNCA criar a
    // AtividadeConsultor (11/08/2026, atividade "Visões do Financeiro" alocada pro
    // Amarildo na proposta 8568, item 14, sem nenhuma AtividadeConsultor nascer). Mesmo
    // espírito do que PUT /alocacoes/:id já faz pro modo "item" (linha ~2126) e do que
    // POST .../alocar-lote já faz na criação em lote (mais abaixo neste arquivo).
    // Id da AtividadeConsultor que acabou de ser criada/editada nesta requisição (se
    // alguma) — devolvido na resposta pra o frontend acompanhar o envio ao Senior na hora
    // (acompanharSincronizacaoAlocacao, useCronograma.ts), sem esperar um F5 pra saber o
    // resultado. Fica null quando só o responsável foi LIMPO (sem alocação nova pra
    // acompanhar) ou quando nada neste PATCH tocou a alocação.
    let atividadeConsultorSincronizadaId: number | null = null;

    if (no.tipo === "atividade") {
      if (houveMudancaResponsavel) {
        // 1:1 na prática (confirmado: 0 de 993 nós com alocação têm mais de uma
        // AtividadeConsultor ativa vinculada) — `findFirst` cobre o caso real.
        const alocacaoAnterior = await prisma.atividadeConsultor.findFirst({
          where: { estruturaAtividadeId: id, sitreg: "A" },
        });

        // Trocar ou limpar: a alocação anterior deixa de existir aqui — mesmo padrão de
        // DELETE /alocacoes/:id (soft-delete + auditoria + remover_atividade).
        if (alocacaoAnterior) {
          await prisma.$transaction([
            prisma.atividadeConsultor.update({ where: { id: alocacaoAnterior.id }, data: { sitreg: "I" } }),
            criarEventoAuditoria({
              origem: "tela",
              usuarioId: user.id,
              codemp: alocacaoAnterior.codemp,
              codpro: alocacaoAnterior.codpro,
              entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
              entidadeId: entidadeIdAtividade(alocacaoAnterior.id),
              entidadeRotulo: `Alocação — Item ${alocacaoAnterior.seqite} da Proposta ${alocacaoAnterior.codemp}/${alocacaoAnterior.codpro}`,
              eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_REMOVIDA,
              alteracoes: null,
              metadata: { motivo: "responsavel_trocado_ou_limpo_na_arvore" },
              correlationId: req.correlationId!,
            }),
          ]);
          await enfileirar(alocacaoAnterior.id, "remover_atividade", {
            codemp: alocacaoAnterior.codemp,
            codpro: alocacaoAnterior.codpro,
            seqite: alocacaoAnterior.seqite,
            codfor: alocacaoAnterior.codfor,
            qtdhor: alocacaoAnterior.qtdhor,
            fasid: alocacaoAnterior.fasid,
            dataPrevistaInicio: alocacaoAnterior.dataPrevistaInicio?.toISOString() ?? null,
            dataPrevistaFim: alocacaoAnterior.dataPrevistaFim?.toISOString() ?? null,
            tipEve: TIP_EVE_EXCLUIR,
          });
        }

        // Definir ou trocar: nasce a alocação nova, já com a duração/datas efetivas desta
        // mesma requisição (se vieram junto) — não precisa de um segundo passo de "editar"
        // em cima. fasid/coluna resolvidos do mesmo jeito que POST .../alocar-lote.
        if (responsavelCodfor != null) {
          const duracaoEfetiva = duracaoHoras !== undefined ? duracaoHoras : no.duracaoHoras;
          const inicioEfetivo = dataPrevistaInicio !== undefined ? dataPrevistaInicio : no.dataPrevistaInicio;
          const fimEfetivo = dataPrevistaFim !== undefined ? dataPrevistaFim : no.dataPrevistaFim;
          const fasidBody = req.body?.fasid != null ? Number(req.body.fasid) : null;
          const fasid =
            fasidBody != null && Number.isFinite(fasidBody)
              ? fasidBody
              : (await prisma.faseProposta.findFirst({ orderBy: { fasid: "asc" } }))?.fasid;
          const primeiraColuna = await prisma.quadroColuna.findFirst({ orderBy: { ordem: "asc" } });

          if (fasid == null) {
            res.status(400).json({ error: "Nenhuma fase cadastrada — não é possível criar a alocação" });
            return;
          }

          const novaAlocacao = await prisma.$transaction(async (tx) => {
            const criada = await tx.atividadeConsultor.create({
              data: {
                codemp: no.codemp,
                codpro: no.codpro,
                seqite: no.seqite!,
                codfor: responsavelCodfor!,
                qtdhor: duracaoEfetiva,
                sitreg: "A",
                datger: new Date(),
                usuger: contexto.consultor?.codusu ?? null,
                dataPrevistaInicio: inicioEfetivo,
                dataPrevistaFim: fimEfetivo,
                fasid,
                colunaId: primeiraColuna?.id ?? null,
                estruturaAtividadeId: id,
              },
            });
            await criarEventoAuditoria(
              {
                origem: "tela",
                usuarioId: user.id,
                codemp: no.codemp,
                codpro: no.codpro,
                entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
                entidadeId: entidadeIdAtividade(criada.id),
                entidadeRotulo: `Alocação — Item ${no.seqite} da Proposta ${no.codemp}/${no.codpro}`,
                eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_CRIADA,
                alteracoes: null,
                metadata: { qtdhor: duracaoEfetiva, fasid, origem: "arvore-drawer" },
                correlationId: req.correlationId!,
              },
              tx
            );
            return criada;
          });

          await enfileirar(novaAlocacao.id, "criar_atividade", {
            codemp: no.codemp,
            codpro: no.codpro,
            seqite: no.seqite,
            codfor: responsavelCodfor,
            qtdhor: duracaoEfetiva,
            fasid,
            dataPrevistaInicio: inicioEfetivo?.toISOString() ?? null,
            dataPrevistaFim: fimEfetivo?.toISOString() ?? null,
            tipEve: TIP_EVE_INCLUIR,
          });
          atividadeConsultorSincronizadaId = novaAlocacao.id;
        }
      } else if (alocacaoVinculada) {
        // alocacaoVinculada já foi buscada acima (fetch cedo, quando o nome mudou e/ou
        // duracaoHoras veio no body) — reaproveita em vez de buscar de novo. Reenvia sempre
        // que a duração de fato mudou OU o nome mudou (nome vira `desAti` no Senior — pedido
        // do Vitor, 14/09/2026, pra não deixar a descrição desatualizada lá até a próxima
        // edição de duração/consultor).
        const duracaoMudou = duracaoHoras != null && duracaoHoras !== no.duracaoHoras && alocacaoVinculada.qtdhor !== duracaoHoras;
        // A alocação (que vai pro Senior) copia o período da atividade: mudou numa, muda na outra.
        const datasAlocacaoMudaram =
          datasMudaram &&
          (paraIso(alocacaoVinculada.dataPrevistaInicio) !== paraIso(inicioEfetivo) ||
            paraIso(alocacaoVinculada.dataPrevistaFim) !== paraIso(fimEfetivo));
        if (duracaoMudou || houveMudancaNome || datasAlocacaoMudaram) {
          if (duracaoMudou || datasAlocacaoMudaram) {
            await prisma.atividadeConsultor.update({
              where: { id: alocacaoVinculada.id },
              data: {
                ...(duracaoMudou ? { qtdhor: duracaoHoras! } : {}),
                ...(datasAlocacaoMudaram ? { dataPrevistaInicio: inicioEfetivo, dataPrevistaFim: fimEfetivo } : {}),
              },
            });
          }
          if (datasAlocacaoMudaram) {
            await Promise.all(
              criarEventosDeData(
                CAMPOS_AUDITADOS_ATIVIDADE_DATAS,
                { dataPrevistaInicio: alocacaoVinculada.dataPrevistaInicio, dataPrevistaFim: alocacaoVinculada.dataPrevistaFim },
                { dataPrevistaInicio: inicioEfetivo, dataPrevistaFim: fimEfetivo },
                {
                  origem: "tela",
                  usuarioId: user.id,
                  codemp: alocacaoVinculada.codemp,
                  codpro: alocacaoVinculada.codpro,
                  entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
                  entidadeId: entidadeIdAtividade(alocacaoVinculada.id),
                  entidadeRotulo: `Alocação — Item ${alocacaoVinculada.seqite} da Proposta ${alocacaoVinculada.codemp}/${alocacaoVinculada.codpro}`,
                  correlationId: req.correlationId!,
                }
              )
            );
          }
          await enfileirar(alocacaoVinculada.id, "editar_atividade", {
            codemp: alocacaoVinculada.codemp,
            codpro: alocacaoVinculada.codpro,
            seqite: alocacaoVinculada.seqite,
            codfor: alocacaoVinculada.codfor,
            qtdhor: duracaoMudou ? duracaoHoras : alocacaoVinculada.qtdhor,
            fasid: alocacaoVinculada.fasid,
            dataPrevistaInicio: (datasAlocacaoMudaram ? inicioEfetivo : alocacaoVinculada.dataPrevistaInicio)?.toISOString() ?? null,
            dataPrevistaFim: (datasAlocacaoMudaram ? fimEfetivo : alocacaoVinculada.dataPrevistaFim)?.toISOString() ?? null,
            tipEve: TIP_EVE_ALTERAR,
          });
          atividadeConsultorSincronizadaId = alocacaoVinculada.id;
        }
      }
    }

    res.json({ ok: true, atividadeConsultorId: atividadeConsultorSincronizadaId });
  } catch (error) {
    handleError(res, error, "estrutura-editar");
  }
});

alocacaoRouter.delete("/estrutura/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const no = await prisma.estruturaAtividade.findUnique({ where: { id } });
    if (!no) {
      res.status(404).json({ error: "Nó não encontrado" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    if (no.seqite == null) {
      if (!(await podeGerenciarProposta(role, contexto, no.codemp, no.codpro))) {
        res.status(403).json({ error: "Sem permissão para gerenciar esta proposta" });
        return;
      }
    } else {
      const item = await prisma.propostaItem.findUnique({
        where: { codemp_codpro_seqite: { codemp: no.codemp, codpro: no.codpro, seqite: no.seqite } },
      });
      if (!item || item.depexe == null) {
        res.status(404).json({ error: "Item de proposta não encontrado" });
        return;
      }
      if (!podeMexerNoItem(role, contexto, "excluir", item.depexe, await depexeDaProposta(no.codemp, no.codpro))) {
        res.status(403).json({ error: "Sem permissão para editar a estrutura deste departamento" });
        return;
      }
    }

    const filhos = await prisma.estruturaAtividade.count({ where: { parentId: id } });
    if (filhos > 0) {
      res.status(400).json({ error: "Não é possível excluir: existem itens dentro desta pasta/atividade" });
      return;
    }
    // Pasta raiz com item(ns) da proposta agrupados dentro: uma vez que um item entra
    // numa pasta raiz, ela trava — não pode mais ser excluída (só esvaziada, movendo os
    // itens de volta pra fora, um por um).
    const itensAgrupados = await prisma.propostaItemPosicao.count({ where: { parentId: id } });
    if (itensAgrupados > 0) {
      res.status(400).json({ error: "Não é possível excluir: existem itens da proposta agrupados nesta pasta" });
      return;
    }
    const alocacoesVinculadas = await prisma.atividadeConsultor.findMany({ where: { estruturaAtividadeId: id, sitreg: "A" } });
    if (alocacoesVinculadas.length > 1) {
      res.status(400).json({
        error: `Não é possível excluir: existem ${alocacoesVinculadas.length} consultores alocados nesta atividade — remova as alocações primeiro`,
      });
      return;
    }

    // Trava contra apagar o rastro de uma atividade já executada: uma sessão ou item de RAT
    // pode existir contra uma alocação já inativa (consultor removido antes), então busca
    // TODAS as AtividadeConsultor do nó, não só as com sitreg "A" (alocacoesVinculadas acima
    // é escopo diferente: conta só quantos consultores ATIVOS restam pra decidir a cascata).
    const todasAlocacoesDoNo = await prisma.atividadeConsultor.findMany({
      where: { estruturaAtividadeId: id },
      select: { id: true, seqati: true },
    });
    if (todasAlocacoesDoNo.length > 0) {
      const [temSessao, temRatItem] = await Promise.all([
        prisma.atividadeSessaoExecucao.count({
          where: { atividadeId: { in: todasAlocacoesDoNo.map((a) => a.id) }, excluidaEm: null },
        }),
        prisma.ratItem.count({
          where: { seqati: { in: todasAlocacoesDoNo.map((a) => a.seqati).filter((s): s is bigint => s != null) } },
        }),
      ]);
      if (temSessao > 0 || temRatItem > 0) {
        res.status(400).json({ error: "Não é possível excluir: existem apontamentos (sessão ou RAT) registrados nesta atividade" });
        return;
      }
    }

    if (alocacoesVinculadas.length === 1) {
      // Exclusão em cascata: uma atividade-folha do lote novo sempre tem exatamente 1
      // consultor vinculado (regra estrutural do módulo, ver alocar-lote) — excluir a
      // atividade sem excluir a alocação deixaria um AtividadeConsultor órfão apontando
      // pra um estruturaAtividadeId inexistente. Mesmo padrão (soft-delete + auditoria +
      // outbox) de DELETE /alocacao/alocacoes/:id, só que dentro da mesma transação da
      // exclusão do nó.
      const alocacao = alocacoesVinculadas[0];
      await prisma.$transaction([
        prisma.atividadeConsultor.update({ where: { id: alocacao.id }, data: { sitreg: "I" } }),
        criarEventoAuditoria({
          origem: "tela",
          usuarioId: ctx.user.id,
          codemp: alocacao.codemp,
          codpro: alocacao.codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
          entidadeId: entidadeIdAtividade(alocacao.id),
          entidadeRotulo: `Alocação — Item ${alocacao.seqite} da Proposta ${alocacao.codemp}/${alocacao.codpro}`,
          eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_REMOVIDA,
          alteracoes: null,
          metadata: null,
          correlationId: req.correlationId!,
        }),
        prisma.estruturaAtividade.delete({ where: { id } }),
      ]);
      await enfileirar(alocacao.id, "remover_atividade", {
        codemp: alocacao.codemp,
        codpro: alocacao.codpro,
        seqite: alocacao.seqite,
        codfor: alocacao.codfor,
        qtdhor: alocacao.qtdhor,
        fasid: alocacao.fasid,
        dataPrevistaInicio: alocacao.dataPrevistaInicio?.toISOString() ?? null,
        dataPrevistaFim: alocacao.dataPrevistaFim?.toISOString() ?? null,
        tipEve: TIP_EVE_EXCLUIR,
      });
      res.json({ ok: true });
      return;
    }

    await prisma.estruturaAtividade.delete({ where: { id } });
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "estrutura-excluir");
  }
});

// Agrupa (ou solta) um item de proposta dentro de uma pasta raiz — o item continua
// virtual (nunca uma linha em EstruturaAtividade), só a posição é persistida aqui.
// parentId null = solta o item (volta a ficar direto na raiz da árvore, comportamento
// de sempre). Permissão é a mesma de editar o próprio item (mesmo depexe), não a da
// pasta raiz em si (essa foi checada quando a pasta foi criada).
// Período e observação do ITEM da proposta no Cronograma (ver PropostaItemPlanejamento). Mesma regra
// de datas de PATCH /estrutura/:id: cabe no ancestral mais próximo com data, e os descendentes
// precisam caber no item — 409 com a lista quando algum ficaria fora, `ajustarFilhos` aplica.
alocacaoRouter.patch("/propostas/:codemp/:codpro/itens/:seqite/planejamento", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    const seqite = Number(req.params.seqite);
    if (![codemp, codpro, seqite].every(Number.isFinite)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }
    const modo = await resolverModoAlocacao(codemp, codpro);
    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item || item.depexe == null) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }
    if (item.removidoEmSenior != null) {
      res.status(400).json({ error: "Este item foi removido do Senior — não é possível editar o período" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role, user } = ctx;
    if (!podeMexerNoItem(role, contexto, "editar", item.depexe, await depexeDaProposta(codemp, codpro))) {
      res.status(403).json({ error: "Sem permissão para editar este item" });
      return;
    }

    for (const campo of ["dataPrevistaInicio", "dataPrevistaFim"] as const) {
      const bruto = req.body?.[campo];
      if (bruto !== undefined && bruto !== null && bruto !== "" && normalizarDataEntrada(bruto) == null) {
        res.status(400).json({ error: `${campo === "dataPrevistaInicio" ? "Data de início" : "Data de fim"} inválida` });
        return;
      }
    }
    const atual = await prisma.propostaItemPlanejamento.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    const inicio = req.body?.dataPrevistaInicio !== undefined ? normalizarDataEntrada(req.body.dataPrevistaInicio) : paraIso(atual?.dataPrevistaInicio);
    const fim = req.body?.dataPrevistaFim !== undefined ? normalizarDataEntrada(req.body.dataPrevistaFim) : paraIso(atual?.dataPrevistaFim);
    if (inicio && fim && inicio > fim) {
      res.status(400).json({ error: "Data de início não pode ser depois da data de fim" });
      return;
    }
    const observacao =
      req.body?.observacao === undefined
        ? undefined
        : typeof req.body.observacao === "string" && req.body.observacao.trim() !== ""
          ? req.body.observacao.trim().slice(0, 1000)
          : null;

    const datasMudaram = inicio !== paraIso(atual?.dataPrevistaInicio) || fim !== paraIso(atual?.dataPrevistaFim);
    let ajustes: Awaited<ReturnType<typeof montarOperacoesAjuste>> = { operacoes: [], alocacoes: [] };
    // Modo "item" não tem árvore de nós: o item é a própria unidade, então não há hierarquia de datas a conferir (só o início ≤ fim, acima).
    if (datasMudaram && modo === "estrutura") {
      const arvDatas = await carregarArvoreDatas(codemp, codpro);
      const plano = planejarAlteracao(arvDatas, chaveItem(seqite), {
        paiDestino: arvDatas.nos.get(chaveItem(seqite))?.pai ?? null,
        inicio,
        fim,
        datasEditadas: true,
      });
      if (plano.erro) {
        res.status(400).json({ error: plano.erro });
        return;
      }
      if (plano.impactos.length > 0) {
        if (req.body?.ajustarFilhos !== true) {
          res.status(409).json({ codigo: "DATAS_FORA_DO_PAI", error: "Há itens abaixo com datas fora do novo período.", impactos: plano.impactos });
          return;
        }
        ajustes = await montarOperacoesAjuste(codemp, codpro, plano.impactos, contexto.consultor?.codusu ?? null);
      }
    }

    await prisma.$transaction([
      ...ajustes.operacoes,
      prisma.propostaItemPlanejamento.upsert({
        where: { codemp_codpro_seqite: { codemp, codpro, seqite } },
        create: {
          codemp,
          codpro,
          seqite,
          dataPrevistaInicio: paraDate(inicio),
          dataPrevistaFim: paraDate(fim),
          observacao: observacao ?? null,
          atualizadoPor: contexto.consultor?.codusu ?? null,
        },
        update: {
          dataPrevistaInicio: paraDate(inicio),
          dataPrevistaFim: paraDate(fim),
          ...(observacao !== undefined ? { observacao } : {}),
          atualizadoPor: contexto.consultor?.codusu ?? null,
        },
      }),
    ]);
    if (ajustes.alocacoes.length > 0) await auditarEEnviarDatasAlocacoes(ajustes.alocacoes, user.id, req.correlationId!);
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "item-planejamento");
  }
});

alocacaoRouter.post("/propostas/:codemp/:codpro/itens/:seqite/posicao", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    const seqite = Number(req.params.seqite);
    const parentId = req.body?.parentId != null ? Number(req.body.parentId) : null;
    if (![codemp, codpro, seqite].every(Number.isFinite) || (req.body?.parentId != null && !Number.isFinite(parentId))) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const modo = await resolverModoAlocacao(codemp, codpro);
    if (modo !== "estrutura") {
      res.status(400).json({ error: "Esta proposta não está no modo de alocação por estrutura" });
      return;
    }

    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item || item.depexe == null) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;
    // Regra de proposta, não de item: arrastar um item aqui só o agrupa/desagrupa de uma
    // pasta raiz — é organização da estrutura, igual a criar a pasta, e não distribui
    // hora nenhuma. Com o escopo novo o gestor enxerga a proposta inteira, então travar
    // por item.depexe deixava os itens de outro departamento imóveis no meio da árvore,
    // sem como organizá-los. Alocar continua item a item.
    if (!(await podeGerenciarProposta(role, contexto, codemp, codpro))) {
      res.status(403).json({ error: "Sem permissão para organizar a estrutura desta proposta" });
      return;
    }

    if (parentId != null) {
      const pastaRaiz = await prisma.estruturaAtividade.findUnique({ where: { id: parentId } });
      if (!pastaRaiz || pastaRaiz.codemp !== codemp || pastaRaiz.codpro !== codpro || pastaRaiz.seqite != null) {
        res.status(400).json({ error: "Pasta raiz de destino não encontrada" });
        return;
      }
      if (pastaRaiz.tipo !== "pasta") {
        res.status(400).json({ error: "Só é possível agrupar um item dentro de uma pasta" });
        return;
      }
      // O item (e tudo abaixo dele) precisa caber no período da pasta raiz de destino — se não
      // couber, 409 com a lista e o front reenvia com `ajustarFilhos: true`.
      const arvDatas = await carregarArvoreDatas(codemp, codpro);
      const itemNaArvore = arvDatas.nos.get(chaveItem(seqite));
      const plano = planejarAlteracao(arvDatas, chaveItem(seqite), {
        paiDestino: chaveNo(parentId),
        inicio: itemNaArvore?.inicio ?? null,
        fim: itemNaArvore?.fim ?? null,
        datasEditadas: false,
      });
      if (plano.impactos.length > 0 && req.body?.ajustarFilhos !== true) {
        res.status(409).json({
          codigo: "DATAS_FORA_DO_PAI",
          error: "Há itens com datas fora do período da pasta de destino.",
          impactos: plano.impactos,
        });
        return;
      }
      const ajustes =
        plano.impactos.length > 0
          ? await montarOperacoesAjuste(codemp, codpro, plano.impactos, contexto.consultor?.codusu ?? null)
          : { operacoes: [], alocacoes: [] };
      await prisma.$transaction([
        ...ajustes.operacoes,
        prisma.propostaItemPosicao.upsert({
          where: { codemp_codpro_seqite: { codemp, codpro, seqite } },
          create: { codemp, codpro, seqite, parentId },
          update: { parentId },
        }),
      ]);
      if (ajustes.alocacoes.length > 0) await auditarEEnviarDatasAlocacoes(ajustes.alocacoes, ctx.user.id, req.correlationId!);
    } else {
      await prisma.propostaItemPosicao.deleteMany({ where: { codemp, codpro, seqite } });
    }

    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "item-posicao");
  }
});

alocacaoRouter.post("/itens/:codemp/:codpro/:seqite/alocacoes", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    const seqite = Number(req.params.seqite);
    const codfor = Number(req.body?.codfor);
    const qtdhor = Number(req.body?.qtdhor);
    const fasid = Number(req.body?.fasid);
    if (![codemp, codpro, seqite, codfor, qtdhor, fasid].every(Number.isFinite) || qtdhor <= 0) {
      res.status(400).json({ error: "codfor, qtdhor (>0) e fasid são obrigatórios" });
      return;
    }

    const dataPrevistaInicio = req.body?.dataPrevistaInicio ? new Date(req.body.dataPrevistaInicio) : null;
    const dataPrevistaFim = req.body?.dataPrevistaFim ? new Date(req.body.dataPrevistaFim) : null;
    if (dataPrevistaInicio && dataPrevistaFim && dataPrevistaInicio > dataPrevistaFim) {
      res.status(400).json({ error: "Data de início não pode ser depois da data de fim" });
      return;
    }

    // Modo "estrutura": a alocação mira o nó-folha da EAP em vez de ir direto no item
    // (ver resolverModoAlocacao/EstruturaAtividade) — o nó precisa existir e pertencer
    // a este mesmo item.
    let estruturaAtividadeId: number | null = null;
    if (req.body?.estruturaAtividadeId != null) {
      estruturaAtividadeId = Number(req.body.estruturaAtividadeId);
      if (!Number.isFinite(estruturaAtividadeId)) {
        res.status(400).json({ error: "estruturaAtividadeId inválido" });
        return;
      }
      const no = await prisma.estruturaAtividade.findUnique({ where: { id: estruturaAtividadeId } });
      if (!no || no.codemp !== codemp || no.codpro !== codpro || no.seqite !== seqite) {
        res.status(400).json({ error: "Atividade da estrutura não encontrada neste item" });
        return;
      }
      if (no.tipo !== "atividade") {
        res.status(400).json({ error: "Só é possível alocar consultor em atividades-folha, não em pastas" });
        return;
      }
    }

    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item || item.depexe == null) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }
    // Item sumido do Senior (ver varrerRemovidos.ts) não recebe alocação nova.
    if (item.removidoEmSenior != null) {
      res.status(400).json({ error: "Este item foi removido do Senior — não é possível alocar consultor nele" });
      return;
    }

    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } } });
    if (!proposta || proposta.sitpro == null || !SITPRO_ALOCAVEL.includes(proposta.sitpro)) {
      res.status(400).json({ error: "Só é possível alocar horas em propostas Aprovada ou Em Execução" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { user, contexto, role } = ctx;

    if (!podeMexerNoItem(role, contexto, "criar", item.depexe, proposta.depexe, codfor)) {
      res.status(403).json({ error: "Sem permissão para alocar neste departamento" });
      return;
    }

    // Item da área do Plano de Evolução exige a data prevista de fim do item. No modo "item" ela pode vir junto (dataPrevistaFimItem);
    // no modo estrutura é editada no Cronograma (onde a hierarquia de datas é validada).
    const dataItemOk = await garantirDataPrevistaFimItem({
      codemp,
      codpro,
      seqite,
      depexe: item.depexe,
      dataInline: estruturaAtividadeId == null ? req.body?.dataPrevistaFimItem : undefined,
      codusu: contexto.consultor?.codusu ?? null,
    });
    if (!dataItemOk.ok) {
      res.status(400).json({ error: dataItemOk.erro, codigo: "DATA_PREVISTA_ITEM" });
      return;
    }

    // O consultor precisa ser de um dos departamentos alocáveis no item — o do item ou um
    // que eu gerencie (ver departamentosAlocaveisNoItem). Antes exigia o time do item, e
    // era isso que impedia o dono da proposta de pôr o próprio pessoal num item de outro
    // departamento.
    const consultorAlvo = await prisma.consultor.findFirst({ where: { codemp, codfor } });
    const codususPermitidos = await codususAlocaveisNoItem(role, contexto, codemp, item.depexe);
    if (!consultorAlvo || !codususPermitidos.has(consultorAlvo.codusu)) {
      res.status(400).json({
        error: "Consultor não está no time do departamento do item nem em nenhum que você gerencia",
      });
      return;
    }

    const saldo = await validarSaldo(codemp, codpro, seqite, qtdhor, { estruturaAtividadeId: estruturaAtividadeId ?? undefined });
    if (!saldo.ok) {
      res.status(400).json({ error: saldo.erro });
      return;
    }

    const primeiraColuna = await prisma.quadroColuna.findFirst({ orderBy: { ordem: "asc" } });

    // Transação interativa (não array): o entidadeId do evento de auditoria é o `id`
    // gerado pelo create, que só existe depois do insert — o padrão "array de operações"
    // usado no resto do projeto não permite essa dependência entre operações da mesma
    // transação.
    const nova = await prisma.$transaction(async (tx) => {
      const criada = await tx.atividadeConsultor.create({
        data: {
          codemp,
          codpro,
          seqite,
          codfor,
          qtdhor,
          sitreg: "A",
          datger: new Date(),
          usuger: contexto.consultor?.codusu ?? null,
          dataPrevistaInicio,
          dataPrevistaFim,
          fasid,
          colunaId: primeiraColuna?.id ?? null,
          estruturaAtividadeId,
        },
      });

      const entidadeRotulo = `Alocação de ${consultorAlvo?.nomcom ?? consultorAlvo?.nomfor ?? `Fornecedor ${codfor}`} — Item ${seqite}`;
      await criarEventoAuditoria(
        {
          origem: "tela",
          usuarioId: user.id,
          codemp,
          codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
          entidadeId: entidadeIdAtividade(criada.id),
          entidadeRotulo,
          eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_CRIADA,
          alteracoes: null,
          metadata: { qtdhor, fasid },
          correlationId: req.correlationId!,
        },
        tx
      );

      return criada;
    });

    await enfileirar(nova.id, "criar_atividade", {
      codemp,
      codpro,
      seqite,
      codfor,
      qtdhor,
      fasid,
      dataPrevistaInicio: dataPrevistaInicio?.toISOString() ?? null,
      dataPrevistaFim: dataPrevistaFim?.toISOString() ?? null,
      tipEve: TIP_EVE_INCLUIR,
    });

    res.status(201).json({ id: nova.id });
  } catch (error) {
    handleError(res, error, "criar-alocacao");
  }
});

// Sinaliza especificamente "o saldo mudou entre o usuário abrir o modal e confirmar" —
// path de erro à parte do 400 de validação normal (ver validarSaldo/validarSomaEstrutura
// acima, que não tem esse precedente de 409): revalidado por último, já dentro da
// transação, imediatamente antes dos create — se alguém mais gravou horas nesse meio-
// tempo, aborta e o cliente recarrega a árvore em vez de só mostrar o erro.
class SaldoDivergenteError extends Error {}

interface ConsultorLoteInput {
  codfor: number;
  qtdhor: number;
}

type DestinoLote = { tipo: "item" } | { tipo: "pasta"; pastaId: number } | { tipo: "nova_pasta"; nome: string };

function parseDestinoLote(body: unknown): DestinoLote | null {
  const destino = (body as { destino?: unknown } | undefined)?.destino as Record<string, unknown> | undefined;
  if (!destino || typeof destino.tipo !== "string") return null;
  if (destino.tipo === "item") return { tipo: "item" };
  if (destino.tipo === "pasta") {
    const pastaId = Number(destino.pastaId);
    return Number.isFinite(pastaId) ? { tipo: "pasta", pastaId } : null;
  }
  if (destino.tipo === "nova_pasta") {
    const nome = typeof destino.nome === "string" ? destino.nome.trim() : "";
    return nome !== "" ? { tipo: "nova_pasta", nome } : null;
  }
  return null;
}

// Alocação em lote (EAP): cria N atividades-folha irmãs — uma por consultor marcado no
// modal "Alocar consultores" — todas filhas do mesmo destino (o próprio item, uma pasta
// já existente, ou uma pasta nova criada na hora). Cada atividade tem sempre exatamente
// 1 consultor (regra estrutural do módulo) — nunca reaproveita um nó existente pra
// receber um 2º consultor, mesmo que o schema tecnicamente permita (AtividadeConsultor.
// estruturaAtividadeId aceita N linhas por nó, usado historicamente pelo fluxo antigo de
// POST .../alocacoes com estruturaAtividadeId de um nó já criado à parte — aqui sempre
// nasce 1 nó novo por consultor).
alocacaoRouter.post("/itens/:codemp/:codpro/:seqite/alocar-lote", async (req: AuthenticatedRequest, res) => {
  try {
    const codemp = Number(req.params.codemp);
    const codpro = Number(req.params.codpro);
    const seqite = Number(req.params.seqite);
    if (![codemp, codpro, seqite].every(Number.isFinite)) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }

    const destino = parseDestinoLote(req.body);
    if (!destino) {
      res.status(400).json({ error: "destino inválido — use 'item', 'pasta' (com pastaId) ou 'nova_pasta' (com nome)" });
      return;
    }

    const consultoresRaw = Array.isArray(req.body?.consultores) ? (req.body.consultores as unknown[]) : [];
    const consultores: ConsultorLoteInput[] = consultoresRaw.map((c) => ({
      codfor: Number((c as Record<string, unknown>)?.codfor),
      qtdhor: Number((c as Record<string, unknown>)?.qtdhor),
    }));
    if (consultores.length === 0 || consultores.some((c) => !Number.isFinite(c.codfor) || !Number.isFinite(c.qtdhor) || c.qtdhor <= 0)) {
      res.status(400).json({ error: "Informe ao menos 1 consultor, cada um com qtdhor (>0)" });
      return;
    }
    const codforsUnicos = new Set(consultores.map((c) => c.codfor));
    if (codforsUnicos.size !== consultores.length) {
      res.status(400).json({ error: "Consultor duplicado na lista" });
      return;
    }

    const dataPrevistaInicio = req.body?.dataPrevistaInicio ? new Date(req.body.dataPrevistaInicio) : null;
    const dataPrevistaFim = req.body?.dataPrevistaFim ? new Date(req.body.dataPrevistaFim) : null;
    if (dataPrevistaInicio && dataPrevistaFim && dataPrevistaInicio > dataPrevistaFim) {
      res.status(400).json({ error: "Data de início não pode ser depois da data de fim" });
      return;
    }

    const modo = await resolverModoAlocacao(codemp, codpro);
    if (modo !== "estrutura") {
      res.status(400).json({ error: "Esta proposta não está no modo de alocação por estrutura" });
      return;
    }

    const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
    if (!item) {
      res.status(404).json({ error: "Item de proposta não encontrado" });
      return;
    }
    if (item.depexe == null) {
      res.status(400).json({ error: "Item sem departamento de execução definido" });
      return;
    }
    // Item sumido do Senior (ver varrerRemovidos.ts) não recebe alocação em lote nova.
    if (item.removidoEmSenior != null) {
      res.status(400).json({ error: "Este item foi removido do Senior — não é possível alocar consultores nele" });
      return;
    }

    const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp, codpro } } });
    if (!proposta || proposta.sitpro == null || !SITPRO_ALOCAVEL.includes(proposta.sitpro)) {
      res.status(400).json({ error: "Só é possível alocar horas em propostas Aprovada ou Em Execução" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { user, contexto, role } = ctx;

    if (!podeMexerNoItem(role, contexto, "criar", item.depexe, proposta.depexe)) {
      res.status(403).json({ error: "Sem permissão para alocar neste departamento" });
      return;
    }

    const dataItemLote = await garantirDataPrevistaFimItem({ codemp, codpro, seqite, depexe: item.depexe, codusu: contexto.consultor?.codusu ?? null });
    if (!dataItemLote.ok) {
      res.status(400).json({ error: dataItemLote.erro, codigo: "DATA_PREVISTA_ITEM" });
      return;
    }

    // Resolve o nó de destino (não a pasta nova ainda — essa só nasce dentro da
    // transação, junto com as atividades, pra não deixar uma pasta órfã se o resto
    // falhar).
    let pastaDestinoExistente: Awaited<ReturnType<typeof prisma.estruturaAtividade.findUnique>> = null;
    if (destino.tipo === "pasta") {
      pastaDestinoExistente = await prisma.estruturaAtividade.findUnique({ where: { id: destino.pastaId } });
      if (
        !pastaDestinoExistente ||
        pastaDestinoExistente.codemp !== codemp ||
        pastaDestinoExistente.codpro !== codpro ||
        pastaDestinoExistente.seqite !== seqite ||
        pastaDestinoExistente.tipo !== "pasta"
      ) {
        res.status(400).json({ error: "Pasta de destino não encontrada" });
        return;
      }
    }

    // As datas do lote (copiadas pra cada atividade criada) precisam caber no período do destino.
    if (dataPrevistaInicio || dataPrevistaFim) {
      const arvDatas = await carregarArvoreDatas(codemp, codpro);
      const erroPeriodo = validarNaFaixa(
        limitesHerdados(arvDatas, destino.tipo === "pasta" ? chaveNo(destino.pastaId) : chaveItem(seqite)),
        paraIso(dataPrevistaInicio),
        paraIso(dataPrevistaFim)
      );
      if (erroPeriodo) {
        res.status(400).json({ error: erroPeriodo });
        return;
      }
    }

    // Consultor precisa existir, estar ativo E ser de um departamento alocável neste item
    // — mesma checagem de POST .../alocacoes, aplicada a cada linha do lote.
    const codforsAtivos = await prisma.consultor.findMany({
      where: { codemp, codfor: { in: [...codforsUnicos] }, sitfor: "A" },
    });
    const consultorPorCodfor = new Map(codforsAtivos.map((c) => [c.codfor as number, c]));
    const faltantes = [...codforsUnicos].filter((cf) => !consultorPorCodfor.has(cf));
    if (faltantes.length > 0) {
      res.status(400).json({ error: `Consultor(es) não encontrado(s) ou inativo(s): ${faltantes.join(", ")}` });
      return;
    }
    const codususPermitidos = await codususAlocaveisNoItem(role, contexto, codemp, item.depexe);
    const foraDoTime = codforsAtivos.filter((c) => !codususPermitidos.has(c.codusu));
    if (foraDoTime.length > 0) {
      res.status(400).json({
        error: `Consultor(es) fora do time do departamento do item e dos que você gerencia: ${foraDoTime
          .map((c) => c.nomcom ?? c.nomfor ?? c.codfor)
          .join(", ")}`,
      });
      return;
    }

    const fasidBody = req.body?.fasid != null ? Number(req.body.fasid) : null;
    let fasid: number;
    if (fasidBody != null) {
      if (!Number.isFinite(fasidBody) || !(await prisma.faseProposta.findUnique({ where: { fasid: fasidBody } }))) {
        res.status(400).json({ error: "fasid inválido" });
        return;
      }
      fasid = fasidBody;
    } else {
      const primeiraFase = await prisma.faseProposta.findFirst({ orderBy: { fasid: "asc" } });
      if (!primeiraFase) {
        res.status(400).json({ error: "Nenhuma fase cadastrada" });
        return;
      }
      fasid = primeiraFase.fasid;
    }

    const primeiraColuna = await prisma.quadroColuna.findFirst({ orderBy: { ordem: "asc" } });
    const somaLote = consultores.reduce((soma, c) => soma + c.qtdhor, 0);

    let criadas: { id: number; estruturaAtividadeId: number; codfor: number; qtdhor: number }[] = [];
    let pastaCriadaId: number | null = null;

    try {
      await prisma.$transaction(async (tx) => {
        // Revalidação final do saldo do item, já dentro da transação — a mesma conta de
        // validarSomaEstrutura, mas recalculada agora (não com o snapshot que o modal
        // carregou) e incluindo a soma do lote inteiro de uma vez, não consultor a
        // consultor (senão o 1º consultor "reservaria" saldo que o 2º acabaria vendo como
        // livre, mesmo os dois cabendo juntos ou os dois estourando juntos).
        const itemAtual = await tx.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp, codpro, seqite } } });
        if (!itemAtual) throw new SaldoDivergenteError("Item de proposta não encontrado");
        // Revalida de novo aqui dentro (não só no início da rota): o item pode ter sido
        // removido do Senior no intervalo entre o usuário abrir o modal e confirmar o lote.
        if (itemAtual.removidoEmSenior != null) {
          throw new SaldoDivergenteError("Este item foi removido do Senior — não é possível alocar consultores nele");
        }
        if (itemAtual.qtdhor == null) throw new SaldoDivergenteError("Item sem horas definidas na proposta");
        const folhasAtuais = await tx.estruturaAtividade.findMany({ where: { codemp, codpro, seqite, tipo: "atividade" } });
        const somaAtual = folhasAtuais.reduce((soma, n) => soma + (n.duracaoHoras ?? 0), 0);
        if (somaAtual + somaLote > itemAtual.qtdhor) {
          throw new SaldoDivergenteError(
            `O saldo do item mudou — disponível agora: ${formatHorasSimples(itemAtual.qtdhor - somaAtual)}, tentando alocar: ${formatHorasSimples(somaLote)}`
          );
        }

        let parentId: number | null;
        if (destino.tipo === "item") {
          parentId = null;
        } else if (destino.tipo === "pasta") {
          parentId = destino.pastaId;
        } else {
          const irmaosRaiz = await tx.estruturaAtividade.findMany({ where: { codemp, codpro, seqite, parentId: null } });
          const ordemPasta = irmaosRaiz.length > 0 ? Math.max(...irmaosRaiz.map((n) => n.ordem)) + 1 : 0;
          const novaPasta = await tx.estruturaAtividade.create({
            data: {
              codemp,
              codpro,
              seqite,
              parentId: null,
              tipo: "pasta",
              nome: truncarNomeEstrutura(destino.nome),
              ordem: ordemPasta,
              criadoPor: contexto.consultor?.codusu ?? null,
            },
          });
          pastaCriadaId = novaPasta.id;
          parentId = novaPasta.id;
        }

        const irmaosDestino = await tx.estruturaAtividade.findMany({ where: { codemp, codpro, seqite, parentId } });
        let proximaOrdem = irmaosDestino.length > 0 ? Math.max(...irmaosDestino.map((n) => n.ordem)) + 1 : 0;

        // Nome da atividade = nome do ITEM (mesma regra de useCronograma.ts no
        // frontend: despro se tiver, senão codser) — o consultor não vira o título da
        // atividade, só o responsável (responsavelCodfor abaixo), mostrado como
        // avatar/iniciais na árvore (LinhaNo.tsx já resolve isso, sem mudança de UI).
        const nomeAtividade = truncarNomeEstrutura(item.despro ?? item.codser);

        for (const c of consultores) {
          const consultorInfo = consultorPorCodfor.get(c.codfor)!;
          const nomeConsultor = consultorInfo.nomcom ?? consultorInfo.nomfor ?? `Fornecedor ${c.codfor}`;

          const noEstrutura = await tx.estruturaAtividade.create({
            data: {
              codemp,
              codpro,
              seqite,
              parentId,
              tipo: "atividade",
              nome: nomeAtividade,
              responsavelCodfor: c.codfor,
              ordem: proximaOrdem++,
              duracaoHoras: c.qtdhor,
              dataPrevistaInicio,
              dataPrevistaFim,
              criadoPor: contexto.consultor?.codusu ?? null,
            },
          });

          const atividadeConsultor = await tx.atividadeConsultor.create({
            data: {
              codemp,
              codpro,
              seqite,
              codfor: c.codfor,
              qtdhor: c.qtdhor,
              sitreg: "A",
              datger: new Date(),
              usuger: contexto.consultor?.codusu ?? null,
              dataPrevistaInicio,
              dataPrevistaFim,
              fasid,
              colunaId: primeiraColuna?.id ?? null,
              estruturaAtividadeId: noEstrutura.id,
            },
          });

          const entidadeRotulo = `Alocação de ${nomeConsultor} — Item ${seqite}`;
          await criarEventoAuditoria(
            {
              origem: "tela",
              usuarioId: user.id,
              codemp,
              codpro,
              entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
              entidadeId: entidadeIdAtividade(atividadeConsultor.id),
              entidadeRotulo,
              eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_CRIADA,
              alteracoes: null,
              metadata: { qtdhor: c.qtdhor, fasid, loteDestino: destino.tipo },
              correlationId: req.correlationId!,
            },
            tx
          );

          criadas.push({ id: atividadeConsultor.id, estruturaAtividadeId: noEstrutura.id, codfor: c.codfor, qtdhor: c.qtdhor });
        }
      });
    } catch (error) {
      if (error instanceof SaldoDivergenteError) {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }

    // adiarEnvio: alocar em lote enfileira 1 criar_atividade por consultor escolhido —
    // sem isso, cada um dispararia o envio na hora e abriria N chamadas SOAP concorrentes.
    // Uma varredura só, depois do laço inteiro (mesmo padrão de POST /confirmar-lote em
    // routes/apontamentos.ts).
    for (const c of criadas) {
      await enfileirar(
        c.id,
        "criar_atividade",
        {
          codemp,
          codpro,
          seqite,
          codfor: c.codfor,
          qtdhor: c.qtdhor,
          fasid,
          dataPrevistaInicio: dataPrevistaInicio?.toISOString() ?? null,
          dataPrevistaFim: dataPrevistaFim?.toISOString() ?? null,
          tipEve: TIP_EVE_INCLUIR,
        },
        { adiarEnvio: true }
      );
    }
    if (criadas.length > 0) {
      processarFilaSincronizacao().catch((erro) => {
        console.error("[alocacao] envio em lote ao Senior falhou:", erro instanceof Error ? erro.message : erro);
      });
    }

    res.status(201).json({ pastaId: pastaCriadaId, atividades: criadas });
  } catch (error) {
    handleError(res, error, "alocar-lote");
  }
});

async function carregarAlocacaoComDepexe(id: number) {
  const atividade = await prisma.atividadeConsultor.findUnique({ where: { id } });
  if (!atividade) return null;
  const item = await prisma.propostaItem.findUnique({
    where: { codemp_codpro_seqite: { codemp: atividade.codemp, codpro: atividade.codpro, seqite: atividade.seqite } },
  });
  if (!item || item.depexe == null) return null;
  // O depexe da proposta vem junto porque editar/excluir uma alocação decide pela MESMA
  // regra que criar (podeMexerNoItem). Sem ele o dono da proposta criaria a alocação num
  // item de outro departamento e depois não conseguiria corrigir as horas nem removê-la.
  const propostaDepexe = await depexeDaProposta(atividade.codemp, atividade.codpro);
  return { atividade, depexe: item.depexe, propostaDepexe };
}

alocacaoRouter.patch("/alocacoes/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    const qtdhor = Number(req.body?.qtdhor);
    if (!Number.isFinite(id) || !Number.isFinite(qtdhor) || qtdhor <= 0) {
      res.status(400).json({ error: "qtdhor (>0) é obrigatório" });
      return;
    }

    const dataPrevistaInicio = req.body?.dataPrevistaInicio ? new Date(req.body.dataPrevistaInicio) : null;
    const dataPrevistaFim = req.body?.dataPrevistaFim ? new Date(req.body.dataPrevistaFim) : null;
    if (dataPrevistaInicio && dataPrevistaFim && dataPrevistaInicio > dataPrevistaFim) {
      res.status(400).json({ error: "Data de início não pode ser depois da data de fim" });
      return;
    }

    const resolvido = await carregarAlocacaoComDepexe(id);
    if (!resolvido) {
      res.status(404).json({ error: "Alocação não encontrada" });
      return;
    }
    const { atividade, depexe } = resolvido;

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    if (!podeMexerNoItem(role, contexto, "editar", depexe, resolvido.propostaDepexe, atividade.codfor)) {
      res.status(403).json({ error: "Sem permissão para editar esta alocação" });
      return;
    }

    // Alocação ligada a uma atividade da EAP copia o período dela: as datas precisam caber nele
    // (e, se a atividade não tem datas, no ancestral mais próximo que tenha).
    if (atividade.estruturaAtividadeId != null && (dataPrevistaInicio || dataPrevistaFim)) {
      const arvDatas = await carregarArvoreDatas(atividade.codemp, atividade.codpro);
      const erroPeriodo = validarNaFaixa(
        limitesHerdados(arvDatas, chaveNo(atividade.estruturaAtividadeId)),
        paraIso(dataPrevistaInicio),
        paraIso(dataPrevistaFim)
      );
      if (erroPeriodo) {
        res.status(400).json({ error: erroPeriodo });
        return;
      }
    }

    // Horas excedentes NÃO passam por validarSaldo de propósito: elas são justamente a
    // autorização pra estourar o contratado do item. Confrontá-las com o saldo do item
    // recriaria o teto que elas existem pra furar.
    //
    // Ausente no body = mantém o valor gravado, pra uma tela que edita só horas/datas não
    // zerar o excedente sem querer.
    const horasExcedentesBody = req.body?.horasExcedentes;
    const horasExcedentes = horasExcedentesBody === undefined ? null : Number(horasExcedentesBody);
    if (horasExcedentes !== null && (!Number.isFinite(horasExcedentes) || horasExcedentes < 0)) {
      res.status(400).json({ error: "horasExcedentes precisa ser um número maior ou igual a zero" });
      return;
    }

    const saldo = await validarSaldo(atividade.codemp, atividade.codpro, atividade.seqite, qtdhor, {
      ignorarAtividadeId: id,
      estruturaAtividadeId: atividade.estruturaAtividadeId ?? undefined,
    });
    if (!saldo.ok) {
      res.status(400).json({ error: saldo.erro });
      return;
    }

    // Mesma integridade de dado do bloqueio irmão em PATCH /estrutura/:id (modo "estrutura")
    // e em PATCH /atividades/:id/horas-excedentes: reduzir nunca pode derrubar o teto abaixo
    // do que já foi realizado. Roda sempre, sem bypass.
    if (qtdhor < (atividade.qtdhor ?? 0)) {
      const horasExcedentesEfetivo = horasExcedentes !== null ? horasExcedentes : atividade.horasExcedentes;
      const { realizado } = await saldoDaAtividade(atividade);
      const minimoPermitido = Math.max(0, realizado - horasExcedentesEfetivo);
      if (qtdhor < minimoPermitido) {
        res.status(409).json({
          error: `Não é possível reduzir as horas alocadas abaixo de ${formatarMinutos(minimoPermitido)} — os apontamentos já registrados nesta atividade somam ${formatarMinutos(realizado)}${
            horasExcedentesEfetivo > 0 ? ` (considerando ${formatarMinutos(horasExcedentesEfetivo)} de horas excedentes já autorizadas)` : ""
          }.`,
        });
        return;
      }
    }

    const entidadeId = entidadeIdAtividade(id);
    const entidadeRotulo = `Alocação — Item ${atividade.seqite} da Proposta ${atividade.codemp}/${atividade.codpro}`;
    const correlationId = req.correlationId!;
    const ctxEvento = {
      origem: "tela" as const,
      usuarioId: ctx.user.id,
      codemp: atividade.codemp,
      codpro: atividade.codpro,
      entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
      entidadeId,
      entidadeRotulo,
      correlationId,
    };

    const camposAlterados = horasExcedentes !== null ? { qtdhor, horasExcedentes } : { qtdhor };
    const diffHoras = diffCampos(CAMPOS_AUDITADOS_ALOCACAO, atividade, paraDiff(camposAlterados));
    const operacoes: Prisma.PrismaPromise<unknown>[] = [
      prisma.atividadeConsultor.update({
        where: { id },
        data: {
          qtdhor,
          dataPrevistaInicio,
          dataPrevistaFim,
          ...(horasExcedentes !== null ? { horasExcedentes } : {}),
        },
      }),
    ];
    if (diffHoras.algumaMudanca) {
      operacoes.push(
        criarEventoAuditoria({
          ...ctxEvento,
          eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_ALTERADA,
          alteracoes: diffHoras.alteracoes,
          metadata: null,
        })
      );
    }
    operacoes.push(
      ...criarEventosDeData(
        CAMPOS_AUDITADOS_ATIVIDADE_DATAS,
        { dataPrevistaInicio: atividade.dataPrevistaInicio, dataPrevistaFim: atividade.dataPrevistaFim },
        { dataPrevistaInicio, dataPrevistaFim },
        { ...ctxEvento, entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE }
      )
    );
    await prisma.$transaction(operacoes);

    await enfileirar(id, "editar_atividade", {
      codemp: atividade.codemp,
      codpro: atividade.codpro,
      seqite: atividade.seqite,
      codfor: atividade.codfor,
      qtdhor,
      fasid: atividade.fasid,
      dataPrevistaInicio: dataPrevistaInicio?.toISOString() ?? null,
      dataPrevistaFim: dataPrevistaFim?.toISOString() ?? null,
      tipEve: TIP_EVE_ALTERAR,
    });

    res.json({ id, qtdhor, horasExcedentes: horasExcedentes ?? atividade.horasExcedentes, dataPrevistaInicio, dataPrevistaFim });
  } catch (error) {
    handleError(res, error, "editar-alocacao");
  }
});

alocacaoRouter.delete("/alocacoes/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const resolvido = await carregarAlocacaoComDepexe(id);
    if (!resolvido) {
      res.status(404).json({ error: "Alocação não encontrada" });
      return;
    }
    const { atividade, depexe } = resolvido;

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    if (!podeMexerNoItem(role, contexto, "excluir", depexe, resolvido.propostaDepexe, atividade.codfor)) {
      res.status(403).json({ error: "Sem permissão para remover esta alocação" });
      return;
    }

    // Mesma trava de DELETE /estrutura/:id — não apaga o rastro de uma atividade já
    // executada. Ver comentário lá pra por que busca sessão/RAT em vez de só olhar sitreg.
    const [temSessao, temRatItem] = await Promise.all([
      prisma.atividadeSessaoExecucao.count({ where: { atividadeId: id, excluidaEm: null } }),
      atividade.seqati != null ? prisma.ratItem.count({ where: { seqati: atividade.seqati } }) : Promise.resolve(0),
    ]);
    if (temSessao > 0 || temRatItem > 0) {
      res.status(400).json({ error: "Não é possível excluir: existem apontamentos (sessão ou RAT) registrados nesta atividade" });
      return;
    }

    // Soft-delete (mesma convenção do sitreg do ERP: A=Ativo, I=Inativo) — evita mexer
    // no histórico/comentários/anexos já vinculados e é o mesmo filtro que já esconde
    // a atividade das telas de Kanban/Lista/Calendário/Timeline/Workload.
    await prisma.$transaction([
      prisma.atividadeConsultor.update({ where: { id }, data: { sitreg: "I" } }),
      criarEventoAuditoria({
        origem: "tela",
        usuarioId: ctx.user.id,
        codemp: atividade.codemp,
        codpro: atividade.codpro,
        entidadeTipo: ENTIDADES_AUDITORIA.ALOCACAO,
        entidadeId: entidadeIdAtividade(id),
        entidadeRotulo: `Alocação — Item ${atividade.seqite} da Proposta ${atividade.codemp}/${atividade.codpro}`,
        eventoTipo: EVENTOS_AUDITORIA.ALOCACAO_REMOVIDA,
        alteracoes: null,
        metadata: null,
        correlationId: req.correlationId!,
      }),
    ]);
    await enfileirar(id, "remover_atividade", {
      codemp: atividade.codemp,
      codpro: atividade.codpro,
      seqite: atividade.seqite,
      codfor: atividade.codfor,
      qtdhor: atividade.qtdhor,
      fasid: atividade.fasid,
      dataPrevistaInicio: atividade.dataPrevistaInicio?.toISOString() ?? null,
      dataPrevistaFim: atividade.dataPrevistaFim?.toISOString() ?? null,
      tipEve: TIP_EVE_EXCLUIR,
    });

    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "remover-alocacao");
  }
});

// POST /alocacoes/:id/reenviar — nova tentativa de sincronizar uma alocação com falha no
// envio ao Senior (mesmo espírito de POST /apontamentos/envio/:ratItemId/reenviar). Como
// enviarCriarAtividade/enviarEditarAtividade releem a AtividadeConsultor viva do banco na
// hora do envio (nunca o payload congelado — ver montarPayloadAlocacao), reenviar aqui é só
// resetar a pendência mais recente e reprocessar: sem branch de "preparar payload novo" que
// o reenvio de apontamento precisa (prepararReenvioItem), porque não existe payload pra
// remontar — a pendência já aponta pra alocação certa.
alocacaoRouter.post("/alocacoes/:id/reenviar", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const resolvido = await carregarAlocacaoComDepexe(id);
    if (!resolvido) {
      res.status(404).json({ error: "Alocação não encontrada" });
      return;
    }
    const { atividade, depexe } = resolvido;

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    // Mesma regra de "editar" (reenviar não muda dado nenhum localmente, mas decide quando
    // o Senior recebe a próxima tentativa — mesmo nível de permissão de PATCH /alocacoes/:id).
    if (!podeMexerNoItem(role, contexto, "editar", depexe, resolvido.propostaDepexe, atividade.codfor)) {
      res.status(403).json({ error: "Sem permissão para reenviar esta alocação" });
      return;
    }

    // Só os tipos com write-back real de alocação têm o que reenviar (mesmo filtro de
    // GET .../cronograma, que é quem decide se o botão aparece: badge "falha" == existe uma
    // dessas pendências com erro).
    // Criação que nunca saiu por falta de horas tem prioridade: reenviar a edição mais recente seria
    // mandar um "Alterar" de um registro que o Senior não tem.
    const revivida = await reviverCriacaoInvalida(id);
    if (revivida != null) {
      processarFilaSincronizacao({ apenasId: revivida }).catch((erro) => {
        console.error("[alocacao] reenvio ao Senior falhou:", erro instanceof Error ? erro.message : erro);
      });
      res.status(202).json({ status: "reenviando" });
      return;
    }

    const pendencia = await prisma.sincronizacaoPendente.findFirst({
      where: { atividadeId: id, tipo: { in: ["criar_atividade", "editar_atividade"] }, ...FILTRO_SEM_EDICAO_SUBSTITUIDA },
      orderBy: { id: "desc" },
    });
    if (!pendencia) {
      res.status(400).json({ error: "Nenhuma pendência de envio encontrada para esta alocação" });
      return;
    }
    if (pendencia.status === "enviando") {
      res.status(409).json({ error: "Envio já em andamento" });
      return;
    }
    if (pendencia.status === "enviado") {
      res.status(400).json({ error: "Esta alocação já foi sincronizada com o Senior — nada a reenviar" });
      return;
    }

    // Reseta tentativas/erro (mesma função do endpoint admin de reprocessar) e dispara o
    // envio em segundo plano — quem chamou não espera terminar, só sabe que entrou na fila.
    // O resultado final chega pelo polling do frontend em GET /alocacoes/:id/envio logo
    // abaixo (acompanharSincronizacaoAlocacao, useCronograma.ts), mesmo padrão de
    // GET /apontamentos/envio/:ratItemId.
    await reprocessar(pendencia.id);
    processarFilaSincronizacao({ apenasId: pendencia.id }).catch((erro) => {
      console.error("[alocacao] reenvio ao Senior falhou:", erro instanceof Error ? erro.message : erro);
    });

    res.status(202).json({ status: "reenviando" });
  } catch (error) {
    handleError(res, error, "reenviar-alocacao");
  }
});

// GET /alocacoes/:id/envio — status leve pra acompanhar um envio disparado em segundo plano
// (por POST /alocacoes/:id/reenviar, ou pela criação/edição original da alocação), sem
// recarregar a árvore inteira a cada consulta. Mesmo espírito de
// GET /apontamentos/envio/:ratItemId (backend/src/routes/apontamentos.ts) — a fonte de
// verdade pra "terminou com sucesso" é o próprio seqati confirmado, não o status da fila (que
// pode estar desatualizado se a confirmação chegou por outro caminho).
alocacaoRouter.get("/alocacoes/:id/envio", async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }

    const resolvido = await carregarAlocacaoComDepexe(id);
    if (!resolvido) {
      res.status(404).json({ error: "Alocação não encontrada" });
      return;
    }
    const { atividade, depexe } = resolvido;

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    if (!podeMexerNoItem(role, contexto, "editar", depexe, resolvido.propostaDepexe, atividade.codfor)) {
      res.status(403).json({ error: "Sem permissão para ver esta alocação" });
      return;
    }

    // Mesma guarda do sentinela zero usada no resto do arquivo (ex.: GET .../cronograma) —
    // seqati=0 não é um seqAti real.
    if (atividade.seqati != null && atividade.seqati > 0n) {
      res.json({ status: "registrado", seqati: atividade.seqati.toString(), erro: null });
      return;
    }

    const pendencia = await prisma.sincronizacaoPendente.findFirst({
      where: { atividadeId: id, tipo: { in: ["criar_atividade", "editar_atividade"] }, ...FILTRO_SEM_EDICAO_SUBSTITUIDA },
      orderBy: { id: "desc" },
    });

    res.json({
      status: pendencia?.status ?? "desconhecido",
      seqati: null,
      erro: pendencia?.ultimoErro ?? null,
    });
  } catch (error) {
    handleError(res, error, "envio-alocacao");
  }
});
