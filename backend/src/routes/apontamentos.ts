import { Router } from "express";
import { Prisma } from "@prisma/client";
import { requireAuth, requireRole, AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { resolverContextoConsultor, podeExecutarAcao, consultoresFiltraveis, codforsDoTime } from "../domain/contextoProjeto";
import { formatarMinutos, saldoDaAtividade } from "../domain/tetoAtividade";
import { toleranciaTetoDoConsultor } from "../domain/toleranciaTeto";
import { recusarSeForaDaJanela } from "../domain/janelaRetroativa";
import { permiteEditarProprios } from "../domain/configuracaoApontamento";
import { diaBrasilComoData, paraHoraBrasil } from "../domain/fusoBrasil";
import {
  enfileirar,
  enfileirarEdicaoApontamento,
  processarFilaSincronizacao,
  prepararReenvioItem,
  rearmarEdicaoApontamento,
} from "../sync/outboxSenior";
import { FILTRO_SEM_EDICAO_SUBSTITUIDA } from "../sync/regrasFilaSenior";
import { conflitosDoIntervalo, mensagemDeConflito } from "../domain/conflitoApontamento";
import {
  camposQueMudaram,
  dividirNaMeiaNoite,
  horariosDoSenior,
  MENSAGEM_DURACAO_ABAIXO_DE_UM_MINUTO,
  mesmoDiaBrasil,
  motivoBloqueioManutencao,
  motivoBloqueioManutencaoPendente,
  preservarSegundos,
} from "../domain/manutencaoSessao";
import { calcularIntegracaoErp, integracaoErpLabel, integracaoErpTone } from "../domain/ratDominio";
import { randomUUID } from "crypto";
import { criarEventoAuditoria } from "../audit/registrarEvento";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA } from "../audit/taxonomia";
import { entidadeIdAtividade, entidadeIdRat } from "../audit/identidadeEntidade";
import { configBloqueioPropostasEmLote, resolverBloqueioApontamento, resolverBloqueioComConfig } from "../domain/bloqueioApontamento";
import { itemFaturavel } from "../domain/eficienciaPropostas";
import { CODCLI_EMPRESA_PROPRIA, forfatLabel } from "../domain/propostasDominio";
import { podeVerValoresDaProposta } from "../domain/valoresDaProposta";
import { confirmouExcluirAjuste, decidirExclusaoComAjuste } from "../domain/exclusaoApontamento";
import { carregarReferencias, descricaoEfetiva, erroDaDescricao, podeDescreverApontamento, referenciasDaAtividade } from "../domain/descricaoApontamento";

// Tela "Meus Apontamentos": o consultor revisa as sessões de execução que o sistema já
// rastreou (ver AtividadeSessaoExecucao / PATCH /atividades/:id/mover) e confirma —
// nesse momento vira um RatItem de verdade e entra na fila pro Senior. Sessão é a fonte
// da verdade do tempo trabalhado; RAT/IAT é só o formato de exportação.
export const apontamentosRouter = Router();
apontamentosRouter.use(requireAuth);

function handleError(res: import("express").Response, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[apontamentos:${label}]`, message);
  res.status(500).json({ error: message });
}

async function contextoDoUsuario(req: AuthenticatedRequest) {
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return null;
  const contexto = await resolverContextoConsultor(user.email);
  return { user, contexto, role: req.user!.role as string };
}

// RatItem.horini/horfim são minutos desde a meia-noite em hora de PAREDE brasileira, e
// datati é o dia dessa mesma parede — os dois viajam pro Senior.
//
// Usava getHours()/toDateString(), que leem o relógio do servidor: correto em
// desenvolvimento (UTC-3) e errado por 3 horas em produção (container em UTC-0), onde uma
// execução das 09:00 às 11:00 seria gravada como 12:00–14:00, e uma das 21:00 cairia no
// dia seguinte. Ver domain/fusoBrasil.ts.
function minutosDesdeMeiaNoite(data: Date): number {
  return paraHoraBrasil(data).minutosDoDia;
}

// Dia brasileiro do instante, como meia-noite UTC — o formato que @db.Date espera. Vive em
// domain/fusoBrasil.ts; reexportada aqui porque routes/solicitacoesAjuste.ts importa daqui.
export { diaBrasilComoData };

// "07/08 09:00–10:30 (1:30)" — hora de parede brasileira, nunca o relógio do servidor.
// Usado nas frases de histórico e notificação de exclusão e de ajuste.
export function descreverIntervaloSessao(inicio: Date, fim: Date | null): string {
  const hhmm = (d: Date) => {
    const h = paraHoraBrasil(d);
    return `${String(Math.trunc(h.minutosDoDia / 60)).padStart(2, "0")}:${String(h.minutosDoDia % 60).padStart(2, "0")}`;
  };
  const i = paraHoraBrasil(inicio);
  const dia = `${String(i.dia).padStart(2, "0")}/${String(i.mes).padStart(2, "0")}`;
  if (!fim) return `${dia} ${hhmm(inicio)} (em aberto)`;
  const duracao = Math.round((fim.getTime() - inicio.getTime()) / 60000);
  return `${dia} ${hhmm(inicio)}–${hhmm(fim)} (${formatarMinutos(duracao)})`;
}

// Quem pode lançar apontamento MANUAL: só admin e Líder Técnico (quem gerencia algum
// departamento). Decisão de produto de 30/07/2026 — lançar tempo "na mão" virou ferramenta
// de gestão; o consultor comum aponta pelo Kanban (mover o card, ou Iniciar/Parar), que é
// o caminho que gera sessão de execução rastreada.
//
// Vale pro POST /manual e pra decidir se a tela mostra o botão. Confirmar sessão já
// rastreada (POST /confirmar) NÃO passa por aqui — isso todo consultor continua fazendo.
function podeLancarManual(role: string, contexto: { departamentosGerenciados: number[] }): boolean {
  return role === "admin" || contexto.departamentosGerenciados.length > 0;
}

// Uma RAT Digitada por consultor+proposta — reaproveita se já existir uma (do CaxHub OU
// já confirmada no Senior, tanto faz) pra não gerar um documento por apontamento. Fica
// recebendo apontamentos de qualquer dia enquanto Digitada; depois de aprovada (PATCH
// /rats/:id/aprovar) ou aprovada direto no Senior (sync noturno atualiza sitrat aqui), o
// próximo apontamento pra essa mesma dupla consultor+proposta não encontra mais essa
// linha (sitrat != 9) e abre uma RAT nova — não há corte por dia. Importante: NÃO
// filtra por `origemCaxHub`/`numrat` — uma RAT real (já com número do Senior) que ainda
// esteja "Digitada" lá (documento existe, ainda não impresso/aprovado no ERP) é tão
// válida pra receber itens quanto uma criada pelo próprio CaxHub; filtrar só por
// origemCaxHub fazia todo apontamento novo criar uma RAT CaxHub paralela mesmo já
// existindo uma real digitada pra aquele consultor+proposta. `codfpj` é copiado da
// própria Proposta (mesmo valor que ela já guarda) — é o dado mais confiável disponível
// hoje pra esse campo, só usado quando é preciso CRIAR uma RAT nova. `depexe` vem do
// item que originou este apontamento — usado pra resolver "quem gerencia essa RAT"
// (mesma regra de podeExecutarAcao); se um consultor apontar em itens de departamentos
// diferentes na mesma proposta (raro), a RAT fica com o depexe do primeiro item, não
// resolvemos RAT multi-departamento nesta fase.
// Devolve `criada` além do `Rat` — o chamador (confirmarSessao) usa isso pra saber se precisa
// gravar RAT_CRIADA (13/09/2026): reaproveitar uma RAT rascunho já existente não é criação.
async function buscarOuCriarRatRascunho(
  atividade: { codemp: number; codpro: number },
  codfor: number,
  depexe: number,
  dataSessao: Date
): Promise<{ rat: Awaited<ReturnType<typeof prisma.rat.create>>; criada: boolean }> {
  const existente = await prisma.rat.findFirst({
    where: { sitrat: 9, codemp: atividade.codemp, codfor, codpro: atividade.codpro },
    orderBy: { id: "desc" },
  });
  if (existente) return { rat: existente, criada: false };
  return { rat: await criarRatRascunho(atividade, codfor, depexe, dataSessao), criada: true };
}

// Cria o cabeçalho de uma RAT Digitada local, sem número do Senior ainda. Separada de
// buscarOuCriarRatRascunho (25/09/2026) pra atender quem confirma e pede "Gerar RAT nova"
// mesmo havendo RAT aberta — o envio manda `gerRat=S` pro Senior não anexar numa aberta.
async function criarRatRascunho(
  atividade: { codemp: number; codpro: number },
  codfor: number,
  depexe: number,
  dataSessao: Date
) {
  const proposta = await prisma.proposta.findUnique({
    where: { codemp_codpro: { codemp: atividade.codemp, codpro: atividade.codpro } },
  });

  const rat = await prisma.rat.create({
    data: {
      codemp: atividade.codemp,
      codfor,
      numprj: proposta?.numprj ?? null,
      codfpj: proposta?.codfpj ?? null,
      codpro: atividade.codpro,
      codcli: proposta?.codcli ?? null,
      datemi: diaBrasilComoData(dataSessao),
      sitrat: 9, // Digitado — rascunho local, ainda não confirmado no Senior
      depexe,
      origemCaxHub: true,
    },
  });
  return rat;
}

// A partir de quantas RATs Digitadas do consultor na proposta a tela oferece escolher o
// destino. Começou em 2 (decisão do Vitor, 25/09/2026), mas com uma RAT aberta só o seletor
// não aparecia e não havia como pedir "Gerar RAT nova" (sessões 1856 e 1857 confirmaram
// direto). Passou pra 1 no mesmo dia, a pedido: o seletor aparece sempre que existe pelo
// menos uma RAT aberta pra escolher. Sem nenhuma aberta, cria a RAT sozinho.
const MIN_RATS_PARA_ESCOLHER_DESTINO = 1;

/** Destino escolhido por quem confirma. Ausente = regra automática (buscarOuCriarRatRascunho). */
export type RatDestino = { ratId: number } | { nova: true };

// Lê `ratDestino` do corpo da requisição sem confiar no formato. Inválido vira ausente
// (regra automática) em vez de erro: a tela antiga, sem o seletor, nunca manda o campo.
function lerRatDestino(bruto: unknown): RatDestino | undefined {
  if (bruto == null || typeof bruto !== "object") return undefined;
  const b = bruto as Record<string, unknown>;
  if (b.nova === true) return { nova: true };
  const ratId = Number(b.ratId);
  return Number.isInteger(ratId) && ratId > 0 ? { ratId } : undefined;
}

// Resolve a RAT que vai receber o apontamento. Sem destino escolhido (tela antiga, ou sessão
// confirmada por outro caminho), segue a regra automática de sempre. A RAT escolhida precisa ser do MESMO consultor+proposta e ainda estar Digitada — é o que o
// Senior também vai exigir, e barrar aqui evita um RatItem que nasce pra ser recusado.
async function resolverRatDaConfirmacao(
  atividade: { codemp: number; codpro: number },
  codfor: number,
  depexe: number,
  dataSessao: Date,
  destino: RatDestino | undefined
): Promise<
  | { ok: true; rat: Awaited<ReturnType<typeof criarRatRascunho>>; criada: boolean; escolha: "automatico" | "rat" | "nova" }
  | { ok: false; status: number; error: string }
> {
  if (!destino) {
    const r = await buscarOuCriarRatRascunho(atividade, codfor, depexe, dataSessao);
    return { ok: true, ...r, escolha: "automatico" };
  }
  if ("nova" in destino) {
    return { ok: true, rat: await criarRatRascunho(atividade, codfor, depexe, dataSessao), criada: true, escolha: "nova" };
  }
  const rat = await prisma.rat.findUnique({ where: { id: destino.ratId } });
  if (!rat || rat.codemp !== atividade.codemp || rat.codfor !== codfor || rat.codpro !== atividade.codpro) {
    return { ok: false, status: 400, error: "A RAT escolhida não é deste consultor nesta proposta" };
  }
  if (rat.sitrat !== 9 || rat.removidoEmSenior != null) {
    return {
      ok: false,
      status: 409,
      error: `A RAT ${rat.numrat ?? rat.id} não está mais Digitada — recarregue a tela e escolha outra`,
    };
  }
  return { ok: true, rat, criada: false, escolha: "rat" };
}

// Teto de apontamento = alocado + excedentes autorizados. Vale pro gestor também: pra
// lançar acima do teto ele aumenta o campo de excedentes antes, e aí fica registrado quem
// autorizou e quanto — que é o ponto de ter o campo.
//
// `descontarMinutos` é a duração de uma sessão que JÁ está no realizado e vai ser
// substituída por este intervalo. Zero quando a sessão ainda nem existe.
//
// `opcoes` só é passado na CRIAÇÃO de pedidos (solicitação de apontamento/ajuste); sem ele a
// conta é a de sempre, e confirmar/aprovar não mudam:
//   - `exigirTeto`: atividade sem horas alocadas (teto 0) é recusada. Nos outros fluxos ela
//     passa de propósito (executar numa atividade ainda não dimensionada), mas um PEDIDO
//     sem teto não tem contra o que o gestor conferir.
//   - `reservadoPendente`: minutos que outros pedidos pendentes da atividade já reservam.
//   - `toleranciaMin`: folga, em minutos, sobre o TOTAL acima do teto. Só a confirmação de sessão
//     já trabalhada passa isto (ver toleranciaTeto.ts); mensagem e campos da resposta continuam
//     sobre o teto real — a tolerância é folga silenciosa, não saldo anunciado.
export async function recusarSeEstourarTeto(
  atividade: Parameters<typeof saldoDaAtividade>[0],
  inicio: Date,
  fim: Date,
  descontarMinutos = 0,
  opcoes: { exigirTeto?: boolean; reservadoPendente?: number; toleranciaMin?: number } = {}
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const duracao = Math.round((fim.getTime() - inicio.getTime()) / 60000);
  const { teto, realizado } = await saldoDaAtividade(atividade);
  if (teto <= 0) {
    if (!opcoes.exigirTeto) return null;
    return {
      status: 409,
      body: {
        error: "Esta atividade ainda não tem horas alocadas — peça ao gestor pra alocar antes de solicitar apontamento.",
        teto,
        realizado,
        disponivel: 0,
      },
    };
  }

  const reservado = opcoes.reservadoPendente ?? 0;
  const realizadoBase = realizado - descontarMinutos + reservado;
  if (realizadoBase + duracao <= teto + (opcoes.toleranciaMin ?? 0)) return null;

  const disponivel = teto - realizadoBase;
  const sufixoReserva = reservado > 0 ? ` (já descontados ${formatarMinutos(reservado)} de pedidos pendentes)` : "";
  return {
    status: 409,
    body: {
      error:
        disponivel > 0
          ? `Apontamento de ${formatarMinutos(duracao)} excede o teto da atividade. Saldo disponível: ${formatarMinutos(disponivel)}${sufixoReserva} (alocado + excedentes: ${formatarMinutos(teto)}). Ajuste o horário ou peça ao gestor pra liberar horas excedentes.`
          : `A atividade já consumiu todo o teto de ${formatarMinutos(teto)} (alocado + excedentes)${sufixoReserva}. Peça ao gestor pra liberar horas excedentes antes de apontar.`,
      teto,
      realizado: realizadoBase,
      disponivel,
    },
  };
}

interface AjustesConfirmacao {
  ajusteInicio?: string;
  ajusteFim?: string;
  descricao?: string;
  // Pula o disparo imediato do envio ao Senior. Só a confirmação EM LOTE usa: sem isto,
  // confirmar N sessões dispararia N chamadas SOAP concorrentes num ERP legado. Quem chama
  // com isto ligado fica responsável por rodar `processarFilaSincronizacao()` uma vez no
  // fim — ela drena a fila em laço serial (ver outboxSenior.ts).
  adiarEnvio?: boolean;
  // RAT de destino escolhida por quem confirma (25/09/2026) — ver resolverRatDaConfirmacao.
  ratDestino?: RatDestino;
}

// Núcleo compartilhado por POST /confirmar (sessão já existe, veio de movimentação de
// coluna) e POST /manual (sessão criada na hora) — confirmar é sempre: validar RBAC,
// resolver/criar o Rat do dia, criar o RatItem, marcar a sessão e enfileirar pro Senior.
//
// `origemSessao` distingue os dois casos pro bloqueio de apontamento (ver comentário na
// checagem abaixo): "preexistente" (default) é o horário já trabalhado antes desta
// chamada — mover card, Start/Stop, ou uma solicitação avulsa já aprovada pelo gestor;
// "recem-criada" é só o /manual, que fabrica a sessão e confirma no mesmo passo.
async function confirmarSessao(
  sessaoId: number,
  ajustes: AjustesConfirmacao,
  ctx: NonNullable<Awaited<ReturnType<typeof contextoDoUsuario>>>,
  origemSessao: "preexistente" | "recem-criada" = "preexistente"
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { contexto, role } = ctx;

  const sessao = await prisma.atividadeSessaoExecucao.findUnique({
    where: { id: sessaoId },
    include: { atividade: true },
  });
  if (!sessao) return { status: 404, body: { error: "Sessão não encontrada" } };
  if (sessao.confirmada) return { status: 400, body: { error: "Sessão já confirmada" } };
  if (sessao.fim == null) return { status: 400, body: { error: "Sessão ainda em andamento" } };
  if (sessao.excluidaEm != null) return { status: 400, body: { error: "Apontamento excluído" } };

  // Ajuste de horário aguardando o gestor barra a confirmação AQUI, e não na hora de
  // integrar: assim o apontamento nem chega a virar RatItem, nem entra na RAT com o
  // horário que está em discussão. Decidido o pedido, a confirmação segue normal.
  const ajustePendente = await prisma.solicitacaoAjusteApontamento.findFirst({
    where: { sessaoId, status: "pendente" },
    select: { id: true },
  });
  if (ajustePendente) {
    return {
      status: 409,
      body: {
        error: `Há um ajuste de horário aguardando o gestor (solicitação ${ajustePendente.id}) — confirme depois da decisão`,
      },
    };
  }

  const atividade = sessao.atividade;
  const item = await prisma.propostaItem.findUnique({
    where: { codemp_codpro_seqite: { codemp: atividade.codemp, codpro: atividade.codpro, seqite: atividade.seqite } },
  });
  if (!item || item.depexe == null) {
    return { status: 400, body: { error: "Item de proposta correspondente não encontrado" } };
  }
  if (!podeExecutarAcao(role, contexto, "lancarApontamento", { depexe: item.depexe, codfor: atividade.codfor })) {
    // Gestor do CONSULTOR que executou a sessão também pode lançar/confirmar, mesmo quando
    // o item pertence a um departamento que ele não gerencia — mesmo critério que já decide
    // o que aparece em GET /sessoes-pendentes (codforsDoTime, populada pelo departamento do
    // CONSULTOR, não do item), pra não mostrar uma sessão que o botão Confirmar depois
    // recusa. Achado real (17/09/2026): Jacson gerencia o departamento 6 (time do Vinicius)
    // e via a sessão 1354 na lista, mas não conseguia confirmar porque o ITEM da proposta
    // estava classificado no departamento 9 (Consultoria HCM) — outro departamento, que ele
    // não gerencia. Calculado só aqui, como fallback (nunca no caminho feliz, que já
    // resolveu via item.depexe acima), pra não pagar a consulta extra à toa.
    const souGestorDoConsultor = (await codforsDoTime(role, contexto))?.has(atividade.codfor) ?? false;
    if (!souGestorDoConsultor) {
      return { status: 403, body: { error: "Sem permissão para lançar apontamento nesta atividade" } };
    }
  }
  // Bloqueio de apontamento (proposta ou atividade) — ver domain/bloqueioApontamento.ts.
  // Só barra sessão RECÉM-CRIADA (/manual, gestor lançando tempo novo na hora): o horário já
  // trabalhado antes do bloqueio ligar (sessão preexistente — mover card, Start/Stop, ou
  // solicitação avulsa já aprovada) tem que continuar confirmável, senão fica represado pra
  // sempre sem nenhum caminho de sair do limbo (a pedido do Vitor, 03/09/2026).
  const bloqueio = await resolverBloqueioApontamento(atividade);
  if (origemSessao === "recem-criada" && bloqueio.bloqueadoApontamento) {
    return {
      status: 409,
      body: {
        error:
          bloqueio.origemBloqueioApontamento === "proposta"
            ? "Apontamento bloqueado nesta proposta pelo gestor."
            : "Apontamento bloqueado nesta atividade pelo gestor.",
      },
    };
  }
  // A alocação ainda não foi confirmada pelo Senior (seqati chega assíncrono, via o outbox
  // processando o "criar_atividade" enfileirado na hora de alocar) — bloqueado desde
  // 17/08/2026: sem seqati aqui, RatItem.seqati nasceria nulo, o registrarAtividades não tem
  // como mandar `seqAti` pro Senior, e a Senior grava USU_SeqAti=0 na IAT — as horas
  // trabalhadas ficam para sempre fora do cálculo de "realizado" (RatItem.seqati precisa
  // bater com AtividadeConsultor.seqati, ver domain/tetoAtividade.ts). Curto na maioria dos
  // casos (segundos a minutos), mas travar aqui é melhor que confirmar um apontamento que já
  // nasce com o vínculo quebrado sem conserto.
  if (atividade.seqati == null) {
    return {
      status: 409,
      body: {
        error:
          "A alocação desta atividade ainda está sendo confirmada pelo Senior — tente novamente em instantes.",
      },
    };
  }

  const inicio = ajustes.ajusteInicio ? new Date(ajustes.ajusteInicio) : sessao.inicio;
  const fim = ajustes.ajusteFim ? new Date(ajustes.ajusteFim) : sessao.fim;
  if (!(fim.getTime() > inicio.getTime())) {
    return { status: 400, body: { error: "O fim precisa ser depois do início" } };
  }

  // Sessão nascida de uma solicitação avulsa aprovada tem horário FECHADO. A tela de
  // confirmação permite ajustar início/fim — o que aqui deixaria o consultor confirmar
  // 09:00–18:00 sobre um intervalo que o gestor aprovou como 12:30–12:50, desfazendo a
  // decisão sem passar por ninguém. Mexer no horário exige um pedido novo.
  const daSolicitacao = await prisma.solicitacaoApontamento.findFirst({ where: { sessaoId } });
  if (
    daSolicitacao &&
    (inicio.getTime() !== sessao.inicio.getTime() || fim.getTime() !== sessao.fim.getTime())
  ) {
    return {
      status: 403,
      body: {
        error:
          "Este apontamento veio de uma solicitação aprovada pelo gestor — o horário não pode ser alterado aqui. Para outro horário, abra uma nova solicitação na atividade.",
      },
    };
  }

  // Descrição obrigatória (27/11/2026): vale a que chegou agora ou, na falta, a já salva na
  // sessão. A da atividade só entra em proposta interna. Conferida antes de qualquer RAT.
  const referenciasDaSessao = await referenciasDaAtividade(atividade);
  const descricaoFinal = descricaoEfetiva(ajustes.descricao?.trim() || sessao.observacao, referenciasDaSessao);
  const erroDescricao = erroDaDescricao(descricaoFinal, referenciasDaSessao);
  if (erroDescricao) return { status: 400, body: { codigo: "descricao_invalida", error: erroDescricao } };

  // A sessão já existe e já entra em `realizado` como "não confirmada", então desconta a
  // duração atual dela — senão a mesma hora contaria duas vezes e o bloqueio dispararia
  // com metade do saldo consumido.
  const duracaoAtualDaSessao = Math.round((sessao.fim.getTime() - sessao.inicio.getTime()) / 60000);

  // Tolerância só pra sessão PREEXISTENTE (tempo já trabalhado: card movido, Start/Stop,
  // solicitação aprovada) e a do consultor DONO da atividade, não a de quem confirma. O /manual
  // ("recem-criada") é tempo novo declarado na hora, não deriva de arredondamento: teto exato.
  const toleranciaMin =
    origemSessao === "preexistente" ? await toleranciaTetoDoConsultor(atividade.codemp, atividade.codfor) : 0;
  const recusa = await recusarSeEstourarTeto(atividade, inicio, fim, duracaoAtualDaSessao, { toleranciaMin });
  if (recusa) return recusa;

  // O check de `fim > inicio` logo acima (linha 234) é em MILISSEGUNDOS; horini/horfim são
  // minutos desde a meia-noite (ver comentário de minutosDesdeMeiaNoite acima). Uma sessão de
  // poucos segundos passa naquele check mas trunca pro MESMO minuto nos dois lados — RatItem
  // nasceria com duração zero pro Senior (e pra nós), o que não tem informação nenhuma e já
  // causou colisão real de sincronização (RatItem 2336686 x 2336685, proposta 8568,
  // 18/08/2026 — dois "zero minuto" no mesmo minuto do mesmo dia, Senior trata como o mesmo
  // registro, o segundo nunca consegue gravar `numrat/seqrat` porque o primeiro já é dono
  // daquele par). Vale tanto pra confirmação normal quanto pra `ajusteInicio/ajusteFim`.
  const horini = minutosDesdeMeiaNoite(inicio);
  const horfim = minutosDesdeMeiaNoite(fim);
  if (horfim <= horini) {
    return {
      status: 400,
      body: {
        error:
          "Sessão dura menos de 1 minuto — o Senior só registra por minuto cheio. Ajuste o horário antes de confirmar.",
      },
    };
  }

  const destino = await resolverRatDaConfirmacao(atividade, atividade.codfor, item.depexe, inicio, ajustes.ratDestino);
  if (!destino.ok) return { status: destino.status, body: { error: destino.error } };
  const { rat, criada: ratCriada, escolha: escolhaDestino } = destino;
  const ratNovo = rat.origemCaxHub && rat.numrat == null;

  // RAT_CRIADA (13/09/2026) — só quando o rascunho nasceu agora, não quando reaproveitou um
  // já existente. Sem `req` aqui (confirmarSessao recebe só `ctx`), então `correlationId`
  // próprio por criação — mesmo espírito dos eventos que o outbox assíncrono já gera.
  if (ratCriada) {
    await criarEventoAuditoria({
      origem: "tela",
      usuarioId: ctx.user.id,
      codemp: rat.codemp,
      codpro: rat.codpro,
      entidadeTipo: ENTIDADES_AUDITORIA.RAT,
      entidadeId: entidadeIdRat(rat.id),
      entidadeRotulo: `RAT ${rat.id} — Proposta ${rat.codemp}/${rat.codpro ?? "?"}`,
      eventoTipo: EVENTOS_AUDITORIA.RAT_CRIADA,
      alteracoes: null,
      metadata: { origemCriacao: "caxhub" },
      correlationId: randomUUID(),
    });
  }

  const ratItem = await prisma.ratItem.create({
    data: {
      ratId: rat.id,
      codemp: atividade.codemp,
      numprj: rat.numprj,
      codpro: atividade.codpro,
      seqite: atividade.seqite,
      codfas: atividade.fasid,
      seqati: atividade.seqati,
      datati: diaBrasilComoData(inicio),
      horini,
      horfim,
      desati: descricaoFinal,
      origemCaxHub: true,
    },
  });

  // RAT_ITEM_CRIADO (13/09/2026) — mesmo espírito de RAT_CRIADA acima, mas todo item novo
  // gera o dele (diferente do cabeçalho, que só nasce uma vez por RAT).
  await criarEventoAuditoria({
    origem: "tela",
    usuarioId: ctx.user.id,
    codemp: rat.codemp,
    codpro: rat.codpro,
    entidadeTipo: ENTIDADES_AUDITORIA.RAT,
    entidadeId: entidadeIdRat(rat.id),
    entidadeRotulo: `RAT ${rat.id} — Proposta ${rat.codemp}/${rat.codpro ?? "?"}`,
    eventoTipo: EVENTOS_AUDITORIA.RAT_ITEM_CRIADO,
    alteracoes: null,
    metadata: {
      origemCriacao: "caxhub",
      ratItemId: ratItem.id,
      seqite: ratItem.seqite,
      datati: ratItem.datati,
      destinoEscolhido: escolhaDestino,
    },
    correlationId: randomUUID(),
  });

  await prisma.atividadeSessaoExecucao.update({
    where: { id: sessaoId },
    data: { confirmada: true, ratItemId: ratItem.id },
  });

  // Envia pro Senior em segundo plano, sem segurar a resposta: o consultor não deveria
  // esperar o ERP pra ver o apontamento confirmado na tela, e o estado do envio aparece no
  // próximo carregamento (ver `enfileirar`, que já dispara sozinha). `adiarEnvio`: a
  // confirmação em lote pula o disparo individual pra não abrir N chamadas SOAP concorrentes
  // — quem chama com o parâmetro roda processarFilaSincronizacao() uma vez só, depois do
  // laço inteiro (ver POST /confirmar-lote).
  await enfileirar(
    atividade.id,
    "criar_apontamento",
    {
      ratItemId: ratItem.id,
      ratId: rat.id,
      seqati: atividade.seqati?.toString() ?? null,
      codemp: atividade.codemp,
      codpro: atividade.codpro,
      seqite: atividade.seqite,
      codfas: atividade.fasid,
      datati: ratItem.datati,
      horini: ratItem.horini,
      horfim: ratItem.horfim,
      desati: ratItem.desati,
      ratNovo,
      codfor: rat.codfor,
      codcli: rat.codcli,
      depexe: item.depexe,
    },
    { adiarEnvio: ajustes.adiarEnvio }
  );

  return { status: 201, body: { ratItemId: ratItem.id, ratId: rat.id } };
}

// GET /consultores — por quem o usuário pode lançar apontamento manual: ele mesmo e, se
// for Líder Técnico, os consultores dos departamentos que gerencia.
//
// Não reaproveita GET /rats/opcoes-filtro de propósito: aquela lista é derivada das RATs
// visíveis, então um consultor que ainda não tem RAT nenhuma não apareceria — justamente
// o caso em que o gestor precisa lançar o primeiro apontamento dele.
apontamentosRouter.get("/consultores", async (req: AuthenticatedRequest, res) => {
  try {
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { contexto, role } = ctx;

    res.json({
      // A tela usa isso pra decidir se mostra o botão "+ Apontamento manual" — quem decide
      // é o servidor, que é quem também recusa o POST.
      podeLancarManual: podeLancarManual(role, contexto),
      consultores: await consultoresFiltraveis(role, contexto),
    });
  } catch (error) {
    handleError(res, error, "consultores");
  }
});

// Atividades já confirmadas pelo Senior (seqati != null, exigido por confirmarSessao) —
// alimenta o select do apontamento manual.
//
// Sem `codfor`, são as do próprio usuário (comportamento de sempre). Com `codfor`, as
// daquele consultor — filtradas pelo MESMO predicado que o POST /manual vai aplicar, pra
// que a lista nunca ofereça uma atividade que o lançamento recusaria.
apontamentosRouter.get("/minhas-atividades", async (req: AuthenticatedRequest, res) => {
  try {
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.json({ atividades: [] });
      return;
    }
    const { contexto, role } = ctx;

    const codforPedido = Number(req.query.codfor);
    const codfor = Number.isFinite(codforPedido) ? codforPedido : contexto.consultor?.codfor;
    if (codfor == null) {
      res.json({ atividades: [] });
      return;
    }

    const atividades = await prisma.atividadeConsultor.findMany({
      where: { codfor, sitreg: "A", seqati: { not: null } },
      orderBy: { id: "desc" },
    });
    // `IN` por codemp/codpro (superconjunto), e não um `OR` com uma cláusula por atividade: com centenas de
    // atividades o planejamento do Postgres explode (ver routes/alocacao.ts). Quem consome busca por chave
    // exata (`itemPorChave`/`propostaPorChave`), então o que sobra do superconjunto é ignorado.
    const codempsDasAtividades = [...new Set(atividades.map((a) => a.codemp))];
    const codprosDasAtividades = [...new Set(atividades.map((a) => a.codpro))];

    const [itens, propostas] = await Promise.all([
      atividades.length > 0
        ? prisma.propostaItem.findMany({ where: { codemp: { in: codempsDasAtividades }, codpro: { in: codprosDasAtividades } } })
        : Promise.resolve([]),
      // Cliente é o que dá sentido ao agrupamento por proposta no seletor da tela —
      // número de proposta sozinho não identifica o projeto pra quem lança pelo time.
      atividades.length > 0
        ? prisma.proposta.findMany({
            where: { codemp: { in: codempsDasAtividades }, codpro: { in: codprosDasAtividades } },
            include: { cliente: true },
          })
        : Promise.resolve([]),
    ]);
    const itemPorChave = new Map(itens.map((i) => [`${i.codemp}-${i.codpro}-${i.seqite}`, i]));
    const propostaPorChave = new Map(propostas.map((p) => [`${p.codemp}-${p.codpro}`, p]));
    const referencias = await carregarReferencias(atividades);

    res.json({
      atividades: atividades
        .map((a) => {
          const item = itemPorChave.get(`${a.codemp}-${a.codpro}-${a.seqite}`);
          // `depexe` do item é o que governa a permissão (não o departamento do consultor)
          // — mesma origem usada por confirmarSessao. Item sumido do Senior (ver
          // varrerRemovidos.ts) some do seletor — não oferece lançar apontamento NOVO em
          // cima de item já removido (a alocação em si continua existindo/visível em
          // outro lugar, só este seletor de "novo lançamento" some com a opção).
          if (item?.depexe == null || item.removidoEmSenior != null) return null;
          if (!podeExecutarAcao(role, contexto, "lancarApontamento", { depexe: item.depexe, codfor })) return null;
          const proposta = propostaPorChave.get(`${a.codemp}-${a.codpro}`);
          return {
            id: a.id,
            codpro: a.codpro,
            seqite: a.seqite,
            itemDescricao: item.despro ?? null,
            descricaoAtividade: referencias(a).descricaoAtividade,
            interna: referencias(a).interna,
            cliente: proposta ? `${proposta.cliente.codcli} - ${proposta.cliente.nomcli}` : null,
          };
        })
        .filter((a): a is NonNullable<typeof a> => a !== null),
    });
  } catch (error) {
    handleError(res, error, "minhas-atividades");
  }
});

// Sessões fechadas (fim != null) e ainda não confirmadas das atividades que o usuário logado
// pode ver — o que aparece na tela pra revisão. Admin vê de TODOS os consultores (mesmo
// espírito de ratsVisiveis em routes/rats.ts: admin não filtra por codfor); um gestor
// (contexto.departamentosGerenciados não vazio) vê as próprias E as dos consultores do time
// que gerencia — mesma definição de "time" que o resto do sistema já usa
// (codforsDoTime/consultoresFiltraveis, domain/contextoProjeto.ts), não uma regra nova.
// Consultor comum continua vendo só as próprias (codforsDoTime devolve só o próprio codfor
// quando não há departamento gerenciado — byte a byte o mesmo filtro de antes); sem Consultor
// vinculado é lista vazia.
//
// Confirmar já é liberado pro gestor sobre sessão do time (podeExecutarAcao, chamado dentro de
// confirmarSessao) — o problema que isto resolve é só a LISTAGEM nunca mostrar essa sessão pra
// ele confirmar. Pedir ajuste continua "só o dono" (exige `codfor` exato no endpoint) — a tela
// esconde o botão via `souDono`, calculado abaixo. Excluir libera também o admin, sobre qualquer
// sessão (ver `podeExcluir` abaixo e DELETE /:id). Editar a descrição vale para toda sessão desta
// lista (27/11/2026): quem a enxerga aqui é o dono, o admin ou o gestor do time (PATCH /:id).
apontamentosRouter.get("/sessoes-pendentes", async (req: AuthenticatedRequest, res) => {
  try {
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.json({ sessoes: [], mostrarConsultor: false });
      return;
    }
    const { role, contexto } = ctx;
    const meuCodfor = contexto.consultor?.codfor ?? null;
    const codforsPermitidos = role === "admin" ? null : await codforsDoTime(role, contexto);
    // Chave da Meta diária (só o admin liga): o consultor mantém a própria sessão pendente.
    const possoEditarMinhas =
      contexto.consultor != null && meuCodfor != null && (await permiteEditarProprios(contexto.consultor.codemp, meuCodfor));
    // Vê mais de uma pessoa (e por isso precisa de nome/coluna/filtro de consultor na tela):
    // admin, sempre; gestor, quando tem pelo menos um departamento gerenciado.
    const mostrarConsultor = role === "admin" || contexto.departamentosGerenciados.length > 0;
    // Resumo por forma de faturamento: o valor-hora do item (venda) só vai na resposta de quem pode ver valores de proposta (admin, comercial, gestor de área).
    const podeVerValores = podeVerValoresDaProposta(role, contexto.departamentosGerenciados);
    if (role !== "admin" && (!codforsPermitidos || codforsPermitidos.size === 0)) {
      res.json({ sessoes: [], mostrarConsultor: false, podeVerValores });
      return;
    }

    const sessoes = await prisma.atividadeSessaoExecucao.findMany({
      where: {
        fim: { not: null },
        confirmada: false,
        excluidaEm: null,
        atividade: { sitreg: "A", ...(role === "admin" ? {} : { codfor: { in: [...codforsPermitidos!] } }) },
      },
      include: { atividade: true, coluna: true },
      // Data/hora de início decrescente (mais recente primeiro) — pedido do Vitor
      // (10/09/2026). Antes era por id desc, que coincide na maioria dos casos (sessão criada
      // em ordem cronológica) mas diverge quando uma sessão mais antiga é rastreada/ajustada
      // depois de outras mais novas já existirem.
      orderBy: { inicio: "desc" },
    });

    const chavesProposta = [...new Set(sessoes.map((s) => `${s.atividade.codemp}-${s.atividade.codpro}`))];
    const propostas =
      chavesProposta.length > 0
        ? await prisma.proposta.findMany({
            // `IN` (superconjunto) em vez de `OR` por proposta — o consumo é por chave exata.
            where: {
              codemp: { in: [...new Set(chavesProposta.map((c) => Number(c.split("-")[0])))] },
              codpro: { in: [...new Set(chavesProposta.map((c) => Number(c.split("-")[1])))] },
            },
            include: { cliente: true },
          })
        : [];
    const propostaPorChave = new Map(propostas.map((p) => [`${p.codemp}-${p.codpro}`, p]));

    const itens =
      sessoes.length > 0
        ? await prisma.propostaItem.findMany({
            where: {
              codemp: { in: [...new Set(sessoes.map((s) => s.atividade.codemp))] },
              codpro: { in: [...new Set(sessoes.map((s) => s.atividade.codpro))] },
            },
          })
        : [];
    const itemPorChave = new Map(itens.map((i) => [`${i.codemp}-${i.codpro}-${i.seqite}`, i]));

    // Nome do consultor de cada sessão — só usado quando `mostrarConsultor` (a lista do
    // consultor comum é sempre ele mesmo). Mesmo padrão de GET /rats/opcoes-filtro.
    const codforsUnicos = [...new Set(sessoes.map((s) => s.atividade.codfor))];
    const consultores =
      mostrarConsultor && codforsUnicos.length > 0
        ? await prisma.consultor.findMany({ where: { codfor: { in: codforsUnicos } } })
        : [];
    const consultorPorCodfor = new Map(consultores.map((c) => [c.codfor, c]));

    // Pedido de ajuste de horário aguardando o gestor — a tela destaca a linha e abre o
    // formulário em leitura, em vez de deixar pedir de novo (o índice único parcial da
    // migration recusaria de qualquer forma).
    const ajustes = await prisma.solicitacaoAjusteApontamento.findMany({
      where: { status: "pendente", sessaoId: { in: sessoes.map((s) => s.id) } },
    });
    const ajustePorSessao = new Map(ajustes.map((a) => [a.sessaoId, a]));

    // Pendência de sincronização mais recente da ALOCAÇÃO por trás de cada sessão — mesma
    // query (uma só, nunca por sessão no loop) e mesmo filtro de tipo já usados em
    // routes/alocacao.ts (mapNo) pra calcular o indicador do Cronograma. `remover_atividade`
    // fica de fora pelo mesmo motivo de lá: não há write-back de exclusão a confirmar.
    const pendenciasAlocacao =
      sessoes.length > 0
        ? await prisma.sincronizacaoPendente.findMany({
            where: {
              atividadeId: { in: sessoes.map((s) => s.atividadeId) },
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

    // Previsão de bloqueio de apontamento (proposta ou atividade) — mesma lógica de
    // confirmarSessao, só pra leitura (ver domain/bloqueioApontamento.ts). 1 query em lote
    // pra todas as propostas envolvidas, nunca 1 por sessão no map abaixo.
    const cfgBloqueioPorProposta = await configBloqueioPropostasEmLote(
      sessoes.map((s) => ({ codemp: s.atividade.codemp, codpro: s.atividade.codpro }))
    );

    // RATs Digitadas candidatas a destino, por consultor+proposta (25/09/2026) — mesma
    // chave codemp-codfor-codpro do agrupamento do "Confirmar Todos". Uma query só pra todas
    // as sessões. Os itens vêm junto porque a descrição deles é o único jeito de reconhecer
    // qual RAT é qual (ex.: proposta 7935, uma RAT por filial do cliente, e a filial só
    // aparece no texto: "EMPRESA 110, FILIAL 1 - ..."). Só grupos com
    // MIN_RATS_PARA_ESCOLHER_DESTINO ou mais entram — nos outros a tela confirma direto.
    const ratsDestino: Record<string, ReturnType<typeof resumirRatDestino>[]> = {};
    if (sessoes.length > 0) {
      const chavesGrupo = [
        ...new Map(
          sessoes.map((s) => [
            `${s.atividade.codemp}-${s.atividade.codfor}-${s.atividade.codpro}`,
            { codemp: s.atividade.codemp, codfor: s.atividade.codfor, codpro: s.atividade.codpro },
          ])
        ).values(),
      ];
      const ratsAbertas = await prisma.rat.findMany({
        where: { sitrat: 9, removidoEmSenior: null, OR: chavesGrupo },
        include: { itens: { select: { datati: true, horini: true, horfim: true, desati: true, id: true } } },
        orderBy: { id: "desc" },
      });
      for (const rat of ratsAbertas) {
        const chave = `${rat.codemp}-${rat.codfor}-${rat.codpro}`;
        (ratsDestino[chave] ??= []).push(resumirRatDestino(rat));
      }
      for (const chave of Object.keys(ratsDestino)) {
        if (ratsDestino[chave].length < MIN_RATS_PARA_ESCOLHER_DESTINO) delete ratsDestino[chave];
      }
    }

    // Descrição da atividade (informativa) e quais pendências ainda precisam de descrição —
    // as mesmas que impedem o consultor de iniciar outra atividade.
    const referencias = await carregarReferencias(sessoes.map((s) => s.atividade));

    res.json({
      mostrarConsultor,
      // Primeira de cada lista = a que a regra automática escolheria (id mais alto, mesma
      // ordem de buscarOuCriarRatRascunho) — a tela pré-seleciona ela.
      ratsDestino,
      podeVerValores,
      sessoes: sessoes.map((s) => {
        const proposta = propostaPorChave.get(`${s.atividade.codemp}-${s.atividade.codpro}`);
        const item = itemPorChave.get(`${s.atividade.codemp}-${s.atividade.codpro}-${s.atividade.seqite}`);
        const consultor = consultorPorCodfor.get(s.atividade.codfor);

        // Previsão de "vai dar erro ao confirmar" — as duas causas que hoje só se descobrem
        // no clique em Confirmar (confirmarSessao, mais abaixo neste arquivo), replicadas
        // aqui SÓ PRA LEITURA (nenhuma das duas altera nada):
        // 1) status de sincronização da ALOCAÇÃO por trás da sessão (mesmo cálculo do
        //    Cronograma — se ela nunca confirmou no Senior, a confirmação recusa com 409);
        // 2) duração que trunca pra zero minuto no relógio do Senior — mesma função
        //    (minutosDesdeMeiaNoite) usada pelo gate real, não um cálculo em ms aproximado
        //    (ver duracaoMinutos abaixo, que É aproximado e não serve pra isto).
        const confirmadoNoSenior = s.atividade.seqati != null && s.atividade.seqati > 0n;
        const pendenciaAlocacao = pendenciaPorAtividadeId.get(s.atividadeId);
        const statusErpAlocacao = calcularIntegracaoErp([{ confirmado: confirmadoNoSenior, pendencia: pendenciaAlocacao }]);
        const integracaoErpErro =
          statusErpAlocacao === "falha"
            ? pendenciaAlocacao?.ultimoErro ??
              (pendenciaAlocacao?.status === "invalido" ? "Alocação sem horas definidas — nunca chegou a ser enviada ao Senior." : null)
            : null;
        const duracaoInvalida = s.fim != null && minutosDesdeMeiaNoite(s.fim) <= minutosDesdeMeiaNoite(s.inicio);

        return {
          id: s.id,
          atividadeId: s.atividadeId,
          // Junto de codfor, é a chave EXATA que buscarOuCriarRatRascunho usa pra
          // encapsular na RAT (codemp+codfor+codpro) — o resumo do "Confirmar Todos" agrupa
          // por ela pra nunca divergir do agrupamento real do servidor.
          codemp: s.atividade.codemp,
          codpro: s.atividade.codpro,
          numprj: proposta?.numprj ?? null,
          cliente: proposta?.cliente.nomcli ?? null,
          codcli: proposta?.codcli ?? null,
          itemDescricao: item?.despro ?? null,
          seqite: s.atividade.seqite,
          // Resumo por Forma de Faturamento: a forma é a da PROPOSTA; faturável é o `fatser` do ITEM (mesma régua da Gestão Propostas).
          forfat: proposta?.forfat ?? null,
          forfatLabel: proposta?.forfat != null ? forfatLabel(proposta.forfat) : null,
          faturavel: itemFaturavel(item?.fatser),
          // Filtro "Propostas" (de clientes / internas) do resumo: interna = cliente é a própria empresa; proposta sem cliente não é nem uma nem outra (como no SQL da Gestão Propostas).
          interna: proposta?.codcli != null ? proposta.codcli === CODCLI_EMPRESA_PROPRIA : null,
          ...(podeVerValores ? { valorHoraItem: item?.valhor != null ? Number(item.valhor) : 0 } : {}),
          colunaNome: s.coluna.nome,
          inicio: s.inicio,
          fim: s.fim,
          duracaoMinutos: s.fim ? Math.round((s.fim.getTime() - s.inicio.getTime()) / 60000) : 0,
          origem: s.origem,
          observacao: s.observacao,
          descricaoAtividade: referencias(s.atividade).descricaoAtividade,
          semDescricao: erroDaDescricao(s.observacao, referencias(s.atividade)) != null,
          codfor: s.atividade.codfor,
          consultorNome: mostrarConsultor ? (consultor?.nomcom ?? consultor?.nomfor ?? `Fornecedor ${s.atividade.codfor}`) : null,
          integracaoErpLabel: integracaoErpLabel(statusErpAlocacao),
          integracaoErpTone: integracaoErpTone(statusErpAlocacao),
          integracaoErpErro,
          duracaoInvalida,
          // Pedir ajuste e excluir são "só o dono" nos respectivos endpoints (editar a
          // descrição não: ver PATCH /:id) — a tela usa isto pra não oferecer botão que
          // o servidor vai recusar. Consultor comum: sempre true (a lista já é só dele).
          // Gestor/admin: true só na própria sessão, false nas do time.
          souDono: !mostrarConsultor || s.atividade.codfor === meuCodfor,
          // Exclusão também libera pro admin sobre sessão de qualquer consultor (DELETE
          // /:id abaixo aceita isso) — diferente de pedir ajuste, que continua "só o dono"
          // mesmo pro admin.
          podeExcluir: role === "admin" || !mostrarConsultor || s.atividade.codfor === meuCodfor,
          // Link no ID da sessão: abre a manutenção (PATCH /:id/sessao-pendente, que confere a mesma regra).
          podeManterSessao:
            motivoBloqueioManutencaoPendente({
              souAdmin: role === "admin",
              souDono: s.atividade.codfor === meuCodfor,
              consultorNoMeuTime: codforsPermitidos?.has(s.atividade.codfor) ?? false,
              permiteEditarProprios: possoEditarMinhas,
            }) === null,
          // Mesma previsão de erro acima, agora pro bloqueio de apontamento — confirmar essa
          // sessão vai recusar 409 (ver confirmarSessao).
          bloqueadoApontamentoEfetivo: resolverBloqueioComConfig(
            cfgBloqueioPorProposta.get(`${s.atividade.codemp}-${s.atividade.codpro}`) ?? { bloqueiaApontamento: false, bloqueiaExcedente: true },
            s.atividade
          ).bloqueadoApontamento,
          ajustePendente: (() => {
            const a = ajustePorSessao.get(s.id);
            return a
              ? { id: a.id, inicioSolicitado: a.inicioSolicitado, fimSolicitado: a.fimSolicitado, motivo: a.motivo, criadoEm: a.criadoEm }
              : null;
          })(),
        };
      }),
    });
  } catch (error) {
    handleError(res, error, "sessoes-pendentes");
  }
});

// Resumo de uma RAT candidata a destino, pro seletor da confirmação.
function resumirRatDestino(rat: {
  id: number;
  numrat: number | null;
  datemi: Date | null;
  itens: { id: number; datati: Date | null; horini: number | null; horfim: number | null; desati: string | null }[];
}) {
  const minutos = rat.itens.reduce(
    (total, i) => total + (i.horini != null && i.horfim != null && i.horfim > i.horini ? i.horfim - i.horini : 0),
    0
  );
  const recentes = [...rat.itens]
    .sort((a, b) => (b.datati?.getTime() ?? 0) - (a.datati?.getTime() ?? 0) || b.id - a.id)
    .slice(0, 2)
    .map((i) => ({ datati: i.datati, desati: i.desati }));
  return { id: rat.id, numrat: rat.numrat, datemi: rat.datemi, qtdItens: rat.itens.length, minutos, recentes };
}

apontamentosRouter.post("/confirmar", async (req: AuthenticatedRequest, res) => {
  try {
    const sessaoId = Number(req.body?.sessaoId);
    if (!Number.isFinite(sessaoId)) {
      res.status(400).json({ error: "sessaoId é obrigatório" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const { status, body } = await confirmarSessao(sessaoId, {
      ajusteInicio: req.body?.ajusteInicio,
      ajusteFim: req.body?.ajusteFim,
      descricao: req.body?.descricao,
      ratDestino: lerRatDestino(req.body?.ratDestino),
    }, ctx);
    res.status(status).json(body);
  } catch (error) {
    handleError(res, error, "confirmar");
  }
});

// POST /confirmar-lote — "Confirmar Todos" de Meus Apontamentos. Chama o MESMO
// confirmarSessao de cima, uma sessão por vez, SEQUENCIALMENTE (não Promise.all) — duas
// garantias dependem da ordem:
//
//   1. RAT rascunho: buscarOuCriarRatRascunho faz findFirst-depois-create. Em paralelo, duas
//      sessões da MESMA proposta+consultor fariam o findFirst antes de qualquer create e
//      cada uma criaria uma RAT — duplicando o rascunho pra mesma proposta. Sequencial, a
//      segunda acha a RAT que a primeira acabou de criar.
//   2. Teto de horas: recusarSeEstourarTeto lê o realizado acumulado da atividade. Em
//      paralelo, N sessões da mesma atividade leriam todas o mesmo saldo e passariam todas,
//      furando o teto que só caberia uma.
//
// Não aborta no primeiro erro — cada sessão do lote é independente (uma ter ajuste de
// horário pendente, por exemplo, não pode travar as outras 8 que estão OK).
apontamentosRouter.post("/confirmar-lote", async (req: AuthenticatedRequest, res) => {
  try {
    const itensBrutos = Array.isArray(req.body?.itens) ? req.body.itens : [];
    const itens: { sessaoId: number; descricao?: string; ratDestino?: RatDestino; grupo: string | null }[] = itensBrutos
      .map((i: any) => ({
        sessaoId: Number(i?.sessaoId),
        descricao: typeof i?.descricao === "string" ? i.descricao : undefined,
        ratDestino: lerRatDestino(i?.ratDestino),
        // "Gerar RAT nova" no lote vale pro GRUPO (consultor+proposta), não por sessão:
        // todas as sessões marcadas com o mesmo grupo vão pra MESMA RAT nova.
        grupo: typeof i?.ratDestino?.grupo === "string" ? i.ratDestino.grupo : null,
      }))
      .filter((i: { sessaoId: number }) => Number.isFinite(i.sessaoId));
    if (itens.length === 0) {
      res.status(400).json({ error: "Informe ao menos um sessaoId" });
      return;
    }
    // Sanidade: a tela nunca deveria mandar mais que a lista inteira de pendentes (dezenas
    // hoje) — um número muito maior é sinal de uso indevido, não de lote legítimo.
    if (itens.length > 200) {
      res.status(400).json({ error: "Lote grande demais — confirme em partes menores" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const confirmados: { sessaoId: number; ratItemId: number; ratId: number }[] = [];
    const falhas: { sessaoId: number; erro: string }[] = [];

    // Grupo -> RAT criada pela 1ª sessão do grupo que pediu "Gerar RAT nova". O laço é
    // sequencial (ver acima), então a 2ª sessão já acha a RAT que a 1ª criou.
    const ratNovaPorGrupo = new Map<string, number>();

    for (const item of itens) {
      let ratDestino = item.ratDestino;
      if (ratDestino && "nova" in ratDestino && item.grupo != null && ratNovaPorGrupo.has(item.grupo)) {
        ratDestino = { ratId: ratNovaPorGrupo.get(item.grupo)! };
      }
      const { status, body } = await confirmarSessao(
        item.sessaoId,
        { descricao: item.descricao, adiarEnvio: true, ratDestino },
        ctx
      );
      if (status >= 400) {
        falhas.push({ sessaoId: item.sessaoId, erro: (body?.error as string) ?? `Falha (status ${status})` });
      } else {
        if (ratDestino && "nova" in ratDestino && item.grupo != null) ratNovaPorGrupo.set(item.grupo, body.ratId as number);
        confirmados.push({ sessaoId: item.sessaoId, ratItemId: body.ratItemId as number, ratId: body.ratId as number });
      }
    }

    // Um envio só pra fila inteira, agora que todas as confirmações do lote já gravaram —
    // processarFilaSincronizacao varre TODOS os pendentes (não só os deste lote), então
    // qualquer coisa que o cron ainda não tinha pego também sai daqui. Fire-and-forget:
    // a tela não espera o ERP, o estado do envio aparece no próximo carregamento.
    if (confirmados.length > 0) {
      processarFilaSincronizacao().catch((erro) => {
        console.error("[apontamentos] envio em lote ao Senior falhou:", erro instanceof Error ? erro.message : erro);
      });
    }

    res.json({ confirmados, falhas });
  } catch (error) {
    handleError(res, error, "confirmar-lote");
  }
});

// Resolve a coluna que a sessão vai carregar. Sessão manual não move o card — herda a
// coluna atual só porque o campo é obrigatório.
async function colunaDaAtividade(atividade: { colunaId: number | null }) {
  return atividade.colunaId
    ? prisma.quadroColuna.findUnique({ where: { id: atividade.colunaId } })
    : prisma.quadroColuna.findFirst({ orderBy: { ordem: "asc" } });
}

// Cria a sessão fechada e NÃO confirmada — ela cai na lista de "apontamentos a confirmar"
// do consultor (GET /sessoes-pendentes), que é quem fecha o apontamento e dispara o envio
// ao Senior.
//
// É o caminho da aprovação de uma solicitação avulsa: o gestor autoriza o tempo, o
// consultor confirma. Diferente de POST /manual, onde o próprio gestor lança e confirma no
// mesmo passo.
//
// O teto é conferido AQUI, e não só na confirmação: uma sessão não confirmada já entra em
// `realizado` (ver domain/tetoAtividade.ts), então aprovar já estoura o teto na prática.
export async function criarSessaoManualPendente(
  atividadeId: number,
  inicio: Date,
  fim: Date,
  observacao: string
): Promise<{ status: number; body: Record<string, unknown>; sessaoId?: number }> {
  const atividade = await prisma.atividadeConsultor.findUnique({ where: { id: atividadeId } });
  if (!atividade) return { status: 404, body: { error: "Atividade não encontrada" } };

  const coluna = await colunaDaAtividade(atividade);
  if (!coluna) return { status: 400, body: { error: "Quadro Kanban sem colunas configuradas" } };

  // Bloqueio de apontamento (proposta ou atividade) — barra AQUI, não só na confirmação: uma
  // sessão não confirmada já entra em `realizado` (mesmo raciocínio do teto acima). Ver
  // domain/bloqueioApontamento.ts.
  const bloqueio = await resolverBloqueioApontamento(atividade);
  if (bloqueio.bloqueadoApontamento) {
    return {
      status: 409,
      body: {
        error:
          bloqueio.origemBloqueioApontamento === "proposta"
            ? "Apontamento bloqueado nesta proposta pelo gestor."
            : "Apontamento bloqueado nesta atividade pelo gestor.",
      },
    };
  }

  const recusa = await recusarSeEstourarTeto(atividade, inicio, fim);
  if (recusa) return recusa;

  const sessao = await prisma.atividadeSessaoExecucao.create({
    data: { atividadeId, colunaId: coluna.id, inicio, fim, origem: "manual", observacao },
  });
  return { status: 201, body: { sessaoId: sessao.id }, sessaoId: sessao.id };
}

// Lança tempo sem uma sessão automática correspondente: cria a sessão já fechada e confirma
// no mesmo passo, o que gera o RatItem e enfileira o envio ao Senior. É o atalho do gestor
// (POST /manual) — a aprovação de solicitação usa criarSessaoManualPendente acima.
export async function registrarApontamentoAvulso(
  atividadeId: number,
  inicio: Date,
  fim: Date,
  descricao: string | undefined,
  ctx: NonNullable<Awaited<ReturnType<typeof contextoDoUsuario>>>
): Promise<{ status: number; body: Record<string, unknown>; sessaoId?: number }> {
  const atividade = await prisma.atividadeConsultor.findUnique({ where: { id: atividadeId } });
  if (!atividade) return { status: 404, body: { error: "Atividade não encontrada" } };

  const colunaAtual = await colunaDaAtividade(atividade);
  if (!colunaAtual) return { status: 400, body: { error: "Quadro Kanban sem colunas configuradas" } };

  const sessao = await prisma.atividadeSessaoExecucao.create({
    data: { atividadeId, colunaId: colunaAtual.id, inicio, fim, origem: "manual" },
  });

  const resultado = await confirmarSessao(sessao.id, { descricao }, ctx, "recem-criada");
  // confirmarSessao recusa por teto, permissão ou item inexistente DEPOIS da sessão criada.
  // Deixá-la aí somaria ao realizado da atividade um apontamento que não foi aceito.
  if (resultado.status >= 400) {
    await prisma.atividadeSessaoExecucao.delete({ where: { id: sessao.id } });
    return resultado;
  }
  return { ...resultado, sessaoId: sessao.id };
}

apontamentosRouter.post("/manual", async (req: AuthenticatedRequest, res) => {
  try {
    const atividadeId = Number(req.body?.atividadeId);
    const inicio = req.body?.inicio ? new Date(req.body.inicio) : null;
    const fim = req.body?.fim ? new Date(req.body.fim) : null;
    if (!Number.isFinite(atividadeId) || !inicio || !fim) {
      res.status(400).json({ error: "atividadeId, inicio e fim são obrigatórios" });
      return;
    }

    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    if (!podeLancarManual(ctx.role, ctx.contexto)) {
      res.status(403).json({
        error: "Apontamento manual é restrito a gestor de departamento — registre o tempo movendo o card no quadro",
      });
      return;
    }

    const { status, body } = await registrarApontamentoAvulso(atividadeId, inicio, fim, req.body?.descricao, ctx);
    res.status(status).json(body);
  } catch (error) {
    handleError(res, error, "manual");
  }
});

// Mesma regra de visibilidade de RAT usada em rats.ts (podeVerRat, duplicada por convenção
// do projeto — ver contextoDoUsuario acima): admin vê tudo, consultor vê a própria RAT,
// gestor vê a do departamento que gerencia. É só isso que decide quem pode ACIONAR o
// reenvio — o consultor que de fato vai pro Senior é sempre `ratItem.rat.codfor`
// (montarPayloadApontamento, em sync/outboxSenior.ts, relê isso fresco do banco e nunca
// recebe `ctx`), então soltar essa checagem pra gestor/admin não muda a quem o apontamento
// é atribuído no ERP. NÃO usar `ctx.contexto.consultor`/`ctx.user` em nada além desta
// checagem de permissão.
function podeVerRat(
  role: string,
  contexto: Awaited<ReturnType<typeof resolverContextoConsultor>>,
  rat: { codfor: number; depexe: number | null }
): boolean {
  if (role === "admin") return true;
  if (contexto.consultor?.codfor === rat.codfor) return true;
  return rat.depexe != null && contexto.departamentosGerenciados.includes(rat.depexe);
}

// Localiza o apontamento e a pendência de envio dele, garantindo que quem pediu pode ver
// essa RAT (podeVerRat acima). Compartilhado pelas duas rotas de envio abaixo.
//
// O casamento pendência -> apontamento é o mesmo de GET /rats/:id/itens: a fila é
// indexada por atividade e o `ratItemId` vive dentro do payload.
async function carregarEnvioDoApontamento(
  ratItemId: number,
  role: string,
  contexto: Awaited<ReturnType<typeof resolverContextoConsultor>>
) {
  const ratItem = await prisma.ratItem.findUnique({ where: { id: ratItemId }, include: { rat: true, sessoes: true } });
  if (!ratItem || !podeVerRat(role, contexto, ratItem.rat)) return null;

  const atividadeId = ratItem.sessoes[0]?.atividadeId;
  const pendencia =
    atividadeId != null
      ? (
          await prisma.sincronizacaoPendente.findMany({
            where: { tipo: "criar_apontamento", atividadeId },
            orderBy: { id: "desc" },
          })
        ).find((p) => Number((p.payload as { ratItemId?: number })?.ratItemId) === ratItemId)
      : undefined;

  return { ratItem, pendencia };
}

// GET /envio/:ratItemId — estado do envio de UM apontamento ao Senior.
//
// Existe pra tela conseguir acompanhar o que acontece depois de confirmar: o envio roda
// em segundo plano e leva alguns segundos, então a releitura que o front faz na hora da
// confirmação sempre pega o item ainda na fila. Sem isso, o consultor confirma e nunca
// fica sabendo se chegou ao ERP.
apontamentosRouter.get("/envio/:ratItemId", async (req: AuthenticatedRequest, res) => {
  try {
    const ratItemId = Number(req.params.ratItemId);
    if (!Number.isFinite(ratItemId)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const envio = await carregarEnvioDoApontamento(ratItemId, ctx.role, ctx.contexto);
    if (!envio) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    const { ratItem, pendencia } = envio;

    // `numrat` preenchido é a fonte da verdade do registro, não o status da fila: é ele
    // que trava edição e exclusão, e ele pode ter sido preenchido por outro caminho
    // (reconciliação com o ERP, ou o ratSync trazendo a RAT de volta).
    if (ratItem.numrat != null) {
      res.json({ status: "registrado", numrat: ratItem.numrat, seqrat: ratItem.seqrat, erro: null });
      return;
    }

    res.json({
      status: pendencia?.status ?? "desconhecido",
      numrat: null,
      seqrat: null,
      erro: pendencia?.ultimoErro ?? null,
    });
  } catch (error) {
    handleError(res, error, "envio-status");
  }
});

// POST /envio/:ratItemId/reenviar — nova tentativa de registrar o apontamento no Senior,
// disparada pelo próprio consultor quando o envio falhou.
//
// Seguro contra duplicata: `enviarApontamento` consulta o ERP antes de todo envio, então
// se o registro já existir de uma tentativa cuja resposta se perdeu, ele apenas reconcilia
// e grava numrat/seqrat em vez de gravar de novo.
apontamentosRouter.post("/envio/:ratItemId/reenviar", async (req: AuthenticatedRequest, res) => {
  try {
    const ratItemId = Number(req.params.ratItemId);
    if (!Number.isFinite(ratItemId)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const envio = await carregarEnvioDoApontamento(ratItemId, ctx.role, ctx.contexto);
    if (!envio) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    const { ratItem, pendencia } = envio;

    // Apontamento já registrado: o que pode ter falhado é a ALTERAÇÃO da sessão (tipEve A), que só o admin faz.
    // Rearma a pendência de edição parada em vez de cair na recusa "já registrado" de prepararReenvioItem.
    if (ratItem.numrat != null && ctx.role === "admin") {
      const atividadeId = ratItem.sessoes[0]?.atividadeId;
      const edicaoId = atividadeId != null ? await rearmarEdicaoApontamento(atividadeId, ratItem.id) : null;
      if (edicaoId != null) {
        processarFilaSincronizacao({ apenasIds: [edicaoId] }).catch((erro) => {
          console.error("[apontamentos] reenvio da alteração ao Senior falhou:", erro instanceof Error ? erro.message : erro);
        });
        res.status(202).json({ status: "reenviando" });
        return;
      }
    }

    // Guardas de negócio (já registrado / envio em andamento) e o branch reset-vs-enfileirar
    // moram em prepararReenvioItem (28/08/2026) — reaproveitado também pelo reenvio em lote
    // de POST /rats/:id/sincronizar, ver outboxSenior.ts.
    const resultado = await prepararReenvioItem(ratItem, pendencia);
    if (!resultado.ok) {
      res.status(resultado.status).json({ error: resultado.motivo });
      return;
    }

    // Disparo em segundo plano: quem chamou não espera o envio terminar, só sabe que
    // entrou na fila — a tela consulta GET /envio/:ratItemId depois pra ver o resultado.
    processarFilaSincronizacao({ apenasIds: [resultado.pendenciaId] }).catch((erro) => {
      console.error("[apontamentos] reenvio ao Senior falhou:", erro instanceof Error ? erro.message : erro);
    });

    res.status(202).json({ status: "reenviando" });
  } catch (error) {
    handleError(res, error, "reenviar-envio");
  }
});

// Edita a descrição de um apontamento — de uma sessão ainda não confirmada
// (AtividadeSessaoExecucao.observacao, ver Meus Apontamentos > "Sessões pendentes de
// confirmação") ou de um item já confirmado (RatItem.desati, é como o consultor preenche o
// que faltou pra RAT poder ser aprovada — ver PATCH /rats/:id/aprovar, que exige observação
// em todo item). No segundo caso, só enquanto a RAT pai ainda está Digitada e o item ainda
// não foi confirmado no Senior — mesmos guards de DELETE /:id logo abaixo.
// Quem pode (27/11/2026): o dono e também o gestor e o admin (podeDescreverApontamento). Escrita
// por quem não executou fica no histórico da atividade e na auditoria, com o texto anterior.
apontamentosRouter.patch("/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const sessaoId = Number(req.params.id);
    const desati = typeof req.body?.desati === "string" ? req.body.desati.trim() : "";
    if (!Number.isFinite(sessaoId) || !desati) {
      res.status(400).json({ error: "desati é obrigatório" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const sessao = await prisma.atividadeSessaoExecucao.findUnique({
      where: { id: sessaoId },
      include: { atividade: true, ratItem: { include: { rat: true } } },
    });
    if (!sessao) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    const { atividade } = sessao;
    const itemProposta = await prisma.propostaItem.findUnique({
      where: { codemp_codpro_seqite: { codemp: atividade.codemp, codpro: atividade.codpro, seqite: atividade.seqite } },
      select: { depexe: true },
    });
    const podeDescrever = podeDescreverApontamento(
      ctx.role,
      ctx.contexto,
      { codfor: atividade.codfor, depexes: [itemProposta?.depexe, sessao.ratItem?.rat.depexe] },
      await codforsDoTime(ctx.role, ctx.contexto)
    );
    // 404, e não 403: quem não pode também não descobre que o apontamento existe.
    if (!podeDescrever) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    const souDono = ctx.contexto.consultor?.codfor === atividade.codfor;
    if (sessao.excluidaEm != null) {
      res.status(400).json({ error: "Sessão excluída — não é possível editar" });
      return;
    }
    // Com a execução aberta, a nota é de quem está executando (mesma regra de PATCH /atividades/:id/observacao).
    if (!souDono && sessao.fim == null) {
      res.status(400).json({ error: "Sessão ainda em andamento — só o consultor anota enquanto executa" });
      return;
    }

    // Grava a descrição e, quando quem escreve não é o consultor, o histórico e a auditoria na mesma transação.
    const gravarDescricao = (anterior: string | null, gravar: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      prisma.$transaction(async (tx) => {
        await gravar(tx);
        if (souDono || (anterior ?? "").trim() === desati) return;
        const verbo = anterior?.trim() ? "alterou" : "incluiu";
        const fato = `${verbo} a descrição do apontamento de ${descreverIntervaloSessao(sessao.inicio, sessao.fim)}`;
        await tx.atividadeHistoricoMovimentacao.create({
          data: { atividadeId: sessao.atividadeId, tipo: "apontamento_alterado", descricao: fato.slice(0, 300), userId: ctx.user.id },
        });
        await criarEventoAuditoria(
          {
            origem: "tela",
            usuarioId: ctx.user.id,
            codemp: atividade.codemp,
            codpro: atividade.codpro,
            entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
            entidadeId: entidadeIdAtividade(sessao.atividadeId),
            entidadeRotulo: `Atividade — Proposta ${atividade.codpro}`,
            eventoTipo: EVENTOS_AUDITORIA.APONTAMENTO_DESCRICAO_ALTERADA,
            alteracoes: { descricao: { de: anterior, para: desati, rotulo: "Descrição" } },
            metadata: { sessaoId, ratItemId: sessao.ratItem?.id ?? null, codforDoConsultor: atividade.codfor },
            correlationId: req.correlationId!,
          },
          tx
        );
      });
    const erroDescricao = erroDaDescricao(desati, await referenciasDaAtividade(sessao.atividade));
    if (erroDescricao) {
      res.status(400).json({ codigo: "descricao_invalida", error: erroDescricao });
      return;
    }
    // Ainda não confirmada (sem RatItem): grava direto na sessão. É o mesmo campo que
    // confirmarSessao usa como padrão quando o consultor confirma sem editar de novo (ver
    // AtividadeSessaoExecucao.observacao) — sem isso, o texto só existia em memória no
    // navegador e um F5 antes de confirmar perdia a edição.
    if (!sessao.ratItem) {
      await gravarDescricao(sessao.observacao, (tx) =>
        tx.atividadeSessaoExecucao.update({ where: { id: sessaoId }, data: { observacao: desati } })
      );
      res.json({ ok: true });
      return;
    }
    if (sessao.ratItem.numrat != null) {
      res.status(400).json({ error: "Já confirmado no Senior — não é possível editar" });
      return;
    }
    if (sessao.ratItem.rat.sitrat !== 9) {
      res.status(400).json({ error: "A RAT deste apontamento não está mais Digitada — não é possível editar" });
      return;
    }
    // Envio em voo: o job já leu o RatItem pra montar o payload, então uma edição agora
    // não chegaria ao Senior — a observação local ficaria diferente da registrada lá.
    // Mesmo espírito da guarda do DELETE logo abaixo.
    const envioEmVoo = await prisma.sincronizacaoPendente.findFirst({
      where: { tipo: "criar_apontamento", atividadeId: sessao.atividadeId, status: "enviando" },
    });
    if (envioEmVoo) {
      res.status(409).json({ error: "Envio ao Senior em andamento — aguarde para editar" });
      return;
    }

    const ratItemId = sessao.ratItem.id;
    await gravarDescricao(sessao.ratItem.desati, (tx) => tx.ratItem.update({ where: { id: ratItemId }, data: { desati } }));
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "editar-observacao");
  }
});

// PATCH /:id/sessao — manutenção de uma sessão JÁ CONFIRMADA (vinculada a um RatItem), só admin, e só com a
// RAT Digitada (sitrat 9). Altera data, início, fim e descrição — os 4 campos que viajam no
// `registrarAtividades` (datAti, horIni, horFim, desAti). Se o apontamento já está registrado no Senior
// (numrat preenchido) e algum desses campos mudou, a alteração é enfileirada na hora com tipEve A para
// equalizar (ver enviarEdicaoApontamento em sync/outboxSenior.ts). Ainda não registrado: só grava local,
// porque a pendência `criar_apontamento` relê o RatItem vivo ao enviar e já leva os valores novos.
//
// A janela de dias retroativos NÃO vale aqui: ela existe para o consultor pedir apontamento/ajuste, não para
// a correção feita pelo admin. Teto da atividade e conflito de horário continuam valendo.
apontamentosRouter.patch("/:id/sessao", requireRole("admin"), async (req: AuthenticatedRequest, res) => {
  try {
    const sessaoId = Number(req.params.id);
    if (!Number.isInteger(sessaoId)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const inicio = new Date(String(req.body?.inicio ?? ""));
    const fim = new Date(String(req.body?.fim ?? ""));
    const descricaoInformada = typeof req.body?.descricao === "string" ? req.body.descricao.trim() : "";
    if (Number.isNaN(inicio.getTime()) || Number.isNaN(fim.getTime())) {
      res.status(400).json({ error: "Informe a data, a hora inicial e a hora final." });
      return;
    }
    if (!(fim.getTime() > inicio.getTime())) {
      res.status(400).json({ error: "O fim precisa ser depois do início" });
      return;
    }
    const diaIni = paraHoraBrasil(inicio);
    const diaFim = paraHoraBrasil(fim);
    if (diaIni.ano !== diaFim.ano || diaIni.mes !== diaFim.mes || diaIni.dia !== diaFim.dia) {
      res.status(400).json({ error: "Início e fim precisam estar no mesmo dia." });
      return;
    }
    const horarios = horariosDoSenior(inicio, fim);
    if (!horarios.ok) {
      res.status(400).json({ error: horarios.erro });
      return;
    }

    const sessao = await prisma.atividadeSessaoExecucao.findUnique({
      where: { id: sessaoId },
      include: { atividade: true, ratItem: { include: { rat: true } } },
    });
    if (!sessao || sessao.excluidaEm != null) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    if (sessao.fim == null) {
      res.status(400).json({ error: "Sessão ainda em andamento" });
      return;
    }
    // Mesma regra que GET /rats/:id/itens usa para oferecer (ou não) a manutenção na tela.
    const bloqueioManutencao = motivoBloqueioManutencao({
      souAdmin: ctx.role === "admin",
      temRatItem: sessao.ratItem != null,
      removidaNoSenior: sessao.ratItem?.rat.removidoEmSenior != null,
      sitrat: sessao.ratItem?.rat.sitrat ?? null,
    });
    if (bloqueioManutencao) {
      res.status(400).json({ error: bloqueioManutencao });
      return;
    }
    const ratItem = sessao.ratItem!;

    const referenciasDaManutencao = await referenciasDaAtividade(sessao.atividade);
    const descricao = descricaoEfetiva(descricaoInformada, referenciasDaManutencao);
    const erroDescricao = erroDaDescricao(descricao, referenciasDaManutencao);
    if (erroDescricao) {
      res.status(400).json({ codigo: "descricao_invalida", error: erroDescricao });
      return;
    }

    // Antes (para o de/para e para decidir se algo vai ao Senior) e depois.
    const atividade = sessao.atividade;
    const datatiNova = diaBrasilComoData(inicio);
    const mudou = camposQueMudaram(
      { datati: ratItem.datati, horini: ratItem.horini, horfim: ratItem.horfim, desati: ratItem.desati },
      { datati: datatiNova, horini: horarios.horini, horfim: horarios.horfim, desati: descricao }
    );
    const inicioMudou = inicio.getTime() !== sessao.inicio.getTime() || fim.getTime() !== sessao.fim.getTime();
    if (mudou.length === 0 && !inicioMudou && (sessao.observacao ?? "").trim() === descricao) {
      res.json({ ok: true, alterado: false, equalizacao: "nao_necessaria" });
      return;
    }

    // Envio em voo (criação ou edição anterior): o job já leu o RatItem para montar o payload.
    const emVoo = await prisma.sincronizacaoPendente.findFirst({
      where: { tipo: { in: ["criar_apontamento", "editar_apontamento"] }, atividadeId: sessao.atividadeId, status: "enviando" },
      select: { id: true },
    });
    if (emVoo) {
      res.status(409).json({ error: "Envio ao Senior em andamento — aguarde para alterar" });
      return;
    }
    // Não atropela uma decisão que o gestor ainda vai tomar.
    const ajustePendente = await prisma.solicitacaoAjusteApontamento.findFirst({
      where: { sessaoId, status: "pendente" },
      select: { id: true },
    });
    if (ajustePendente) {
      res.status(409).json({
        error: `Há um ajuste de horário aguardando o gestor (solicitação ${ajustePendente.id}) — decida o pedido antes de alterar a sessão`,
      });
      return;
    }

    // Conflito com outro apontamento do MESMO consultor, ignorando esta sessão e o RatItem dela.
    const conflitos = await conflitosDoIntervalo(atividade.codemp, atividade.codfor, inicio, fim, {
      ignorarSessaoId: sessao.id,
      ignorarRatItemId: ratItem.id,
      codpro: atividade.codpro,
    });
    if (conflitos.length > 0) {
      res.status(409).json({ error: mensagemDeConflito(conflitos) });
      return;
    }

    // Teto da atividade: desconta a duração ATUAL da sessão, que já entra no realizado (senão a mesma hora
    // contaria duas vezes). Mesma tolerância da confirmação de sessão já trabalhada.
    const duracaoAtual = Math.round((sessao.fim.getTime() - sessao.inicio.getTime()) / 60000);
    const toleranciaMin = await toleranciaTetoDoConsultor(atividade.codemp, atividade.codfor);
    const recusaTeto = await recusarSeEstourarTeto(atividade, inicio, fim, duracaoAtual, { toleranciaMin });
    if (recusaTeto) {
      res.status(recusaTeto.status).json(recusaTeto.body);
      return;
    }

    const fato = `alterou o apontamento de ${descreverIntervaloSessao(sessao.inicio, sessao.fim)} para ${descreverIntervaloSessao(inicio, fim)}`;
    const alteracoes = {
      ...(inicioMudou || mudou.includes("horini") || mudou.includes("horfim") || mudou.includes("datati")
        ? {
            horario: {
              de: descreverIntervaloSessao(sessao.inicio, sessao.fim),
              para: descreverIntervaloSessao(inicio, fim),
              rotulo: "Data e horário",
            },
          }
        : {}),
      ...(mudou.includes("desati")
        ? { descricao: { de: ratItem.desati ?? null, para: descricao, rotulo: "Descrição" } }
        : {}),
    };

    const registradoNoSenior = ratItem.numrat != null && ratItem.seqrat != null;
    const vaiAoSenior = registradoNoSenior && mudou.length > 0;

    await prisma.$transaction(async (tx) => {
      await tx.atividadeSessaoExecucao.update({
        where: { id: sessaoId },
        data: { inicio, fim, observacao: descricao },
      });
      await tx.ratItem.update({
        where: { id: ratItem.id },
        data: { datati: datatiNova, horini: horarios.horini, horfim: horarios.horfim, desati: descricao },
      });
      await tx.atividadeHistoricoMovimentacao.create({
        data: {
          atividadeId: sessao.atividadeId,
          tipo: "apontamento_alterado",
          descricao: fato.slice(0, 300),
          userId: ctx.user.id,
        },
      });
      await criarEventoAuditoria(
        {
          origem: "tela",
          usuarioId: ctx.user.id,
          codemp: atividade.codemp,
          codpro: atividade.codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
          entidadeId: entidadeIdAtividade(sessao.atividadeId),
          entidadeRotulo: `Atividade — Proposta ${atividade.codpro}`,
          eventoTipo: EVENTOS_AUDITORIA.APONTAMENTO_SESSAO_ALTERADA,
          alteracoes,
          metadata: {
            sessaoId,
            ratItemId: ratItem.id,
            ratId: ratItem.ratId,
            numrat: ratItem.numrat,
            seqrat: ratItem.seqrat,
            camposQueViajamAoSenior: mudou,
            equalizacaoEnfileirada: vaiAoSenior,
          },
          correlationId: req.correlationId!,
        },
        tx
      );
    });

    // Depois da transação, para o envio imediato já enxergar os valores novos.
    if (vaiAoSenior) {
      try {
        await enfileirarEdicaoApontamento(sessao.atividadeId, ratItem.id, ratItem.ratId);
      } catch (erroFila) {
        // A alteração local já está gravada; sem a pendência o Senior ficaria para trás sem ninguém saber.
        console.error("[apontamentos:manter-sessao] falha ao enfileirar a equalização:", erroFila);
        res.status(500).json({
          error:
            "A alteração foi gravada no CaxHub, mas não foi possível enfileirar o envio ao Senior. " +
            "Salve novamente para tentar de novo.",
        });
        return;
      }
    }

    res.json({
      ok: true,
      alterado: true,
      camposQueViajamAoSenior: mudou,
      // enfileirada: tipEve A a caminho · no_envio_inicial: ainda não está no Senior, a inclusão leva os valores
      // novos · nao_necessaria: só mudou algo que não viaja
      equalizacao: vaiAoSenior ? "enfileirada" : registradoNoSenior ? "nao_necessaria" : "no_envio_inicial",
    });
  } catch (error) {
    handleError(res, error, "manter-sessao");
  }
});

// PATCH /:id/sessao-pendente — manutenção de uma sessão AINDA NÃO confirmada, pelo admin ou pelo gestor do consultor (na própria
// sessão só com a chave `permiteEditarProprios` da Meta diária, ver motivoBloqueioManutencaoPendente). Dois modos: alterar data/início/fim/descrição, ou
// `dividirNaMeiaNoite` — o Senior aceita um dia por apontamento, então a sessão fica com o 1º dia (até 23:59) e cada dia seguinte
// vira outra sessão pendente da mesma atividade. Nada vai ao Senior aqui: quem envia é a confirmação, que também é quem exige a
// descrição — por isso ela é opcional nesta rota (em branco mantém a atual).
//
// Como na manutenção do admin, a janela de dias retroativos e o bloqueio de apontamento não valem: é correção de gestão.
// Exceção: quando o consultor edita a PRÓPRIA sessão (chave ligada) ninguém aprova, então vale a janela de dias retroativos, no dia
// original E nos novos, e o horário não pode ficar no futuro. O admin não passa por essas travas.
apontamentosRouter.patch("/:id/sessao-pendente", async (req: AuthenticatedRequest, res) => {
  try {
    const sessaoId = Number(req.params.id);
    if (!Number.isInteger(sessaoId)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const sessao = await prisma.atividadeSessaoExecucao.findUnique({ where: { id: sessaoId }, include: { atividade: true } });
    const souDono = sessao != null && ctx.contexto.consultor?.codfor === sessao.atividade.codfor;
    // 404, e não 403: quem não pode também não descobre que o apontamento existe.
    const bloqueio =
      sessao &&
      motivoBloqueioManutencaoPendente({
        souAdmin: ctx.role === "admin",
        souDono,
        consultorNoMeuTime: (await codforsDoTime(ctx.role, ctx.contexto))?.has(sessao.atividade.codfor) ?? false,
        permiteEditarProprios: souDono && (await permiteEditarProprios(sessao.atividade.codemp, sessao.atividade.codfor)),
      });
    // Edição da própria sessão por quem não é admin: sem gestor para aprovar, valem as travas abaixo.
    const editandoAPropria = souDono && ctx.role !== "admin";
    if (!sessao || sessao.excluidaEm != null || bloqueio) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    if (sessao.fim == null) {
      res.status(400).json({ error: "Sessão ainda em andamento" });
      return;
    }
    if (sessao.confirmada) {
      res.status(409).json({ error: "Sessão já confirmada — a alteração é feita pela coluna Sessão, dentro da RAT." });
      return;
    }
    const fimAtual = sessao.fim;
    // Não atropela uma decisão que o gestor ainda vai tomar.
    const ajustePendente = await prisma.solicitacaoAjusteApontamento.findFirst({
      where: { sessaoId, status: "pendente" },
      select: { id: true },
    });
    if (ajustePendente) {
      res.status(409).json({
        error: `Há um ajuste de horário aguardando o gestor (solicitação ${ajustePendente.id}) — decida o pedido antes de alterar a sessão`,
      });
      return;
    }

    const dividir = req.body?.dividirNaMeiaNoite === true;
    let trechos: { inicio: Date; fim: Date }[];
    if (dividir) {
      // Divide o horário GRAVADO: o corpo não manda horário neste modo.
      if (mesmoDiaBrasil(sessao.inicio, fimAtual)) {
        res.status(400).json({ error: "Esta sessão começa e termina no mesmo dia — não há o que dividir." });
        return;
      }
      trechos = dividirNaMeiaNoite(sessao.inicio, fimAtual);
      if (trechos.length === 0) {
        res.status(400).json({ error: MENSAGEM_DURACAO_ABAIXO_DE_UM_MINUTO });
        return;
      }
    } else {
      const inicioInformado = new Date(String(req.body?.inicio ?? ""));
      const fimInformado = new Date(String(req.body?.fim ?? ""));
      if (Number.isNaN(inicioInformado.getTime()) || Number.isNaN(fimInformado.getTime())) {
        res.status(400).json({ error: "Informe a data, a hora inicial e a hora final." });
        return;
      }
      trechos = [{ inicio: preservarSegundos(inicioInformado, sessao.inicio), fim: preservarSegundos(fimInformado, fimAtual) }];
    }
    const [primeiro, ...demais] = trechos;
    const horarioMudou =
      demais.length > 0 || primeiro.inicio.getTime() !== sessao.inicio.getTime() || primeiro.fim.getTime() !== fimAtual.getTime();

    // Descrição: só é conferida quando muda. Sessão antiga com texto curto pode ter o horário corrigido sem reescrever.
    const atividade = sessao.atividade;
    const descricaoInformada = typeof req.body?.descricao === "string" ? req.body.descricao.trim() : "";
    const descricaoMudou = descricaoInformada !== "" && descricaoInformada !== (sessao.observacao ?? "").trim();
    if (descricaoMudou) {
      const erroDescricao = erroDaDescricao(descricaoInformada, await referenciasDaAtividade(atividade));
      if (erroDescricao) {
        res.status(400).json({ codigo: "descricao_invalida", error: erroDescricao });
        return;
      }
    }
    const observacao = descricaoMudou ? descricaoInformada : sessao.observacao;
    if (!horarioMudou && !descricaoMudou) {
      res.json({ ok: true, alterado: false, sessoesCriadas: [] });
      return;
    }

    if (horarioMudou) {
      if (!dividir) {
        if (!(primeiro.fim.getTime() > primeiro.inicio.getTime())) {
          res.status(400).json({ error: "O fim precisa ser depois do início" });
          return;
        }
        if (!mesmoDiaBrasil(primeiro.inicio, primeiro.fim)) {
          res.status(400).json({ error: "Início e fim precisam estar no mesmo dia." });
          return;
        }
        const horarios = horariosDoSenior(primeiro.inicio, primeiro.fim);
        if (!horarios.ok) {
          res.status(400).json({ error: horarios.erro });
          return;
        }
      }
      if (editandoAPropria) {
        if (trechos.some((t) => t.fim.getTime() > Date.now())) {
          res.status(400).json({ error: "O horário não pode estar no futuro." });
          return;
        }
        const foraDaJanela = await recusarSeForaDaJanela(atividade.codemp, atividade.codfor, [sessao.inicio, ...trechos.map((t) => t.inicio)]);
        if (foraDaJanela) {
          res.status(foraDaJanela.status).json(foraDaJanela.body);
          return;
        }
      }
      // Conflito com outro apontamento do MESMO consultor, ignorando a própria sessão.
      for (const trecho of trechos) {
        const conflitos = await conflitosDoIntervalo(atividade.codemp, atividade.codfor, trecho.inicio, trecho.fim, {
          ignorarSessaoId: sessao.id,
          codpro: atividade.codpro,
        });
        if (conflitos.length > 0) {
          res.status(409).json({ error: mensagemDeConflito(conflitos) });
          return;
        }
      }
      // Teto só na alteração de horário: dividir nunca aumenta a duração. Mesma conta da manutenção de sessão confirmada.
      if (!dividir) {
        const duracaoAtual = Math.round((fimAtual.getTime() - sessao.inicio.getTime()) / 60000);
        const toleranciaMin = await toleranciaTetoDoConsultor(atividade.codemp, atividade.codfor);
        const recusaTeto = await recusarSeEstourarTeto(atividade, primeiro.inicio, primeiro.fim, duracaoAtual, { toleranciaMin });
        if (recusaTeto) {
          res.status(recusaTeto.status).json(recusaTeto.body);
          return;
        }
      }
    }

    const de = descreverIntervaloSessao(sessao.inicio, fimAtual);
    const para = trechos.map((t) => descreverIntervaloSessao(t.inicio, t.fim)).join(" e ");
    const fato = dividir
      ? `dividiu na meia-noite o apontamento de ${de} em ${para}`
      : horarioMudou
        ? `alterou o apontamento de ${de} para ${para}`
        : `alterou a descrição do apontamento de ${de}`;

    const sessoesCriadas = await prisma.$transaction(async (tx) => {
      // Condicional ao estado lido: clique duplo ou confirmação no meio do caminho não duplicam trecho nem mexem em sessão confirmada.
      const { count } = await tx.atividadeSessaoExecucao.updateMany({
        where: { id: sessaoId, confirmada: false, excluidaEm: null, inicio: sessao.inicio, fim: fimAtual },
        data: { inicio: primeiro.inicio, fim: primeiro.fim, observacao },
      });
      if (count === 0) return null;
      const criadas: number[] = [];
      for (const trecho of demais) {
        const nova = await tx.atividadeSessaoExecucao.create({
          data: {
            atividadeId: sessao.atividadeId,
            colunaId: sessao.colunaId,
            origem: sessao.origem,
            inicio: trecho.inicio,
            fim: trecho.fim,
            observacao,
          },
        });
        criadas.push(nova.id);
      }
      await tx.atividadeHistoricoMovimentacao.create({
        data: { atividadeId: sessao.atividadeId, tipo: "apontamento_alterado", descricao: fato.slice(0, 300), userId: ctx.user.id },
      });
      await criarEventoAuditoria(
        {
          origem: "tela",
          usuarioId: ctx.user.id,
          codemp: atividade.codemp,
          codpro: atividade.codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
          entidadeId: entidadeIdAtividade(sessao.atividadeId),
          entidadeRotulo: `Atividade — Proposta ${atividade.codpro}`,
          eventoTipo: EVENTOS_AUDITORIA.APONTAMENTO_SESSAO_ALTERADA,
          alteracoes: {
            ...(horarioMudou ? { horario: { de, para, rotulo: "Data e horário" } } : {}),
            ...(descricaoMudou ? { descricao: { de: sessao.observacao, para: descricaoInformada, rotulo: "Descrição" } } : {}),
          },
          metadata: {
            sessaoId,
            pendente: true,
            dividida: dividir,
            sessoesCriadas: criadas,
            codforDoConsultor: atividade.codfor,
            ...(editandoAPropria ? { proprio: true } : {}),
          },
          correlationId: req.correlationId!,
        },
        tx
      );
      return criadas;
    });
    if (sessoesCriadas == null) {
      res.status(409).json({ error: "A sessão mudou enquanto você editava — recarregue a tela." });
      return;
    }

    res.json({ ok: true, alterado: true, sessoesCriadas });
  } catch (error) {
    handleError(res, error, "manter-sessao-pendente");
  }
});

// Só desfaz enquanto o envio ainda está pendente — nunca depois de já ter ido/travado
// no Senior, pra não apagar algo que já pode existir do outro lado.
apontamentosRouter.delete("/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const sessaoId = Number(req.params.id);
    if (!Number.isFinite(sessaoId)) {
      res.status(400).json({ error: "Id inválido" });
      return;
    }
    const ctx = await contextoDoUsuario(req);
    if (!ctx) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    const codfor = ctx.contexto.consultor?.codfor;
    // Admin pode excluir sessão de qualquer consultor (mesmo espírito de podeExecutarAcao
    // em Confirmar) — os demais continuam restritos à própria (codfor exato), como antes.
    const souAdmin = ctx.role === "admin";
    if (!souAdmin && !codfor) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }

    const sessao = await prisma.atividadeSessaoExecucao.findUnique({
      where: { id: sessaoId },
      include: { atividade: true, ratItem: true },
    });
    if (!sessao || (!souAdmin && sessao.atividade.codfor !== codfor)) {
      res.status(404).json({ error: "Apontamento não encontrado" });
      return;
    }
    if (sessao.excluidaEm != null) {
      res.status(400).json({ error: "Apontamento já excluído" });
      return;
    }
    if (sessao.ratItem?.numrat != null) {
      res.status(400).json({ error: "Já confirmado no Senior — não é possível excluir" });
      return;
    }
    const pendencia = await prisma.sincronizacaoPendente.findFirst({
      where: { tipo: "criar_apontamento", atividadeId: sessao.atividadeId },
      orderBy: { id: "desc" },
    });
    if (sessao.ratItem && pendencia && pendencia.status !== "pendente") {
      res.status(400).json({ error: "Envio já em andamento ou bloqueado — não é possível excluir" });
      return;
    }

    // Pedido de ajuste de horário aguardando o gestor vai junto com o apontamento (04/11/2026), mas só depois do aviso: sem
    // `?excluirAjuste=1` a resposta é 409 "ajuste_pendente" e nada muda (ver domain/exclusaoApontamento.ts).
    const ajustes = await prisma.solicitacaoAjusteApontamento.findMany({
      where: { sessaoId },
      select: { id: true, status: true, inicioSolicitado: true, fimSolicitado: true, motivo: true, criadoEm: true },
    });
    const decisao = decidirExclusaoComAjuste(ajustes, confirmouExcluirAjuste(req.query.excluirAjuste));
    if (!decisao.ok) {
      res.status(decisao.status).json(decisao.body);
      return;
    }
    const ajustesExcluidos = ajustes.filter((a) => decisao.ajustesAExcluir.includes(a.id));

    // Exclusão LÓGICA da sessão: antes isto desfazia a confirmação, e o apontamento voltava
    // pra fila de "a confirmar" — quem queria apagar via o item reaparecer. Agora a sessão
    // é marcada e sai de vista, do realizado e da fila de confirmação.
    //
    // O RatItem, ao contrário, é apagado de verdade: ele é espelho de um documento do ERP,
    // e guardar um "excluído" que nunca chegou lá não descreve nada. Só existe quando a
    // sessão já tinha sido confirmada — a exclusão vale também pra sessão que nunca foi.
    const ratItemId = sessao.ratItem?.id ?? null;
    const fato =
      `excluiu o apontamento de ${descreverIntervaloSessao(sessao.inicio, sessao.fim)}` +
      (ajustesExcluidos.length > 0 ? " e o pedido de ajuste de horário pendente" : "");

    await prisma.$transaction(async (tx) => {
      await tx.atividadeSessaoExecucao.update({
        where: { id: sessaoId },
        data: { excluidaEm: new Date(), excluidaPorId: ctx!.user.id, confirmada: false, ratItemId: null },
      });
      if (pendencia) await tx.sincronizacaoPendente.delete({ where: { id: pendencia.id } });
      if (ratItemId) await tx.ratItem.delete({ where: { id: ratItemId } });
      // Exclusão física do pedido pendente (pedido do Vitor); o que foi pedido fica na auditoria abaixo (`ajustesExcluidos`).
      // `status: "pendente"` de novo aqui: se o gestor decidiu entre a leitura acima e agora, o pedido decidido fica como histórico.
      if (ajustesExcluidos.length > 0) {
        await tx.solicitacaoAjusteApontamento.deleteMany({
          where: { id: { in: ajustesExcluidos.map((a) => a.id) }, status: "pendente" },
        });
      }
      await tx.atividadeHistoricoMovimentacao.create({
        data: { atividadeId: sessao.atividadeId, tipo: "apontamento_excluido", descricao: fato, userId: ctx!.user.id },
      });
      await criarEventoAuditoria(
        {
          origem: "tela",
          usuarioId: ctx!.user.id,
          codemp: sessao.atividade.codemp,
          codpro: sessao.atividade.codpro,
          entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
          entidadeId: entidadeIdAtividade(sessao.atividadeId),
          entidadeRotulo: `Atividade — Proposta ${sessao.atividade.codpro}`,
          eventoTipo: EVENTOS_AUDITORIA.APONTAMENTO_EXCLUIDO,
          alteracoes: null,
          metadata: {
            inicio: sessao.inicio.toISOString(),
            fim: sessao.fim?.toISOString() ?? null,
            estavaConfirmada: sessao.confirmada,
            ratItemRemovido: ratItemId,
            ...(ajustesExcluidos.length > 0
              ? {
                  ajustesExcluidos: ajustesExcluidos.map((a) => ({
                    id: a.id,
                    inicioSolicitado: a.inicioSolicitado.toISOString(),
                    fimSolicitado: a.fimSolicitado.toISOString(),
                    motivo: a.motivo,
                    criadoEm: a.criadoEm.toISOString(),
                  })),
                }
              : {}),
          },
          correlationId: req.correlationId!,
        },
        tx
      );
    });

    res.status(204).send();
  } catch (error) {
    handleError(res, error, "excluir");
  }
});
