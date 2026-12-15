import { AtividadeConsultor, Prisma, QuadroColuna } from "@prisma/client";
import { prisma } from "../db/prisma";
import { criarEventoAuditoria } from "../audit/registrarEvento";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA } from "../audit/taxonomia";
import { entidadeIdAtividade } from "../audit/identidadeEntidade";
import { limiteDaSessaoAberta, MotivoLimite } from "./limiteSessao";
import { diaSemanaDaSessao } from "./jornadaConsultor";
import { MAX_DESCRICAO, descricaoHerdada, referenciasDaAtividade } from "./descricaoApontamento";
import { permiteExecucaoSimultanea } from "./configuracaoApontamento";

// Nomes reais das raias do quadro (ver backend/prisma/seed.ts) — mesma regra de negócio
// espelhada em frontend/src/lib/atividade-acoes.ts. Duas runtimes diferentes (sem pacote
// compartilhado neste monorepo), mas é UMA regra só: mudar aqui exige mudar lá também.
export const RAIA_A_FAZER = "A Fazer";
export const RAIA_EM_ANDAMENTO = "Em Andamento";

// Coluna efetiva de um card. `AtividadeConsultor.colunaId` nulo significa "nunca foi
// movida", e vale como a primeira raia do quadro — hoje 99% das atividades estão assim
// (2.206 de 2.227 na base local), porque só quem foi arrastado ganhou coluna gravada.
//
// Função pura, e uma só, de propósito: a listagem já aplicava esse fallback pra renderizar
// o card em "A Fazer", mas a validação de Iniciar/Parar lia o `colunaId` cru. O resultado
// era o card aparecer em "A Fazer" e o start recusar dizendo que ele não estava lá. Quem
// mostra e quem valida têm que enxergar a MESMA coluna.
export function colunaEfetiva(colunaDaAtividade: QuadroColuna | null, primeiraColuna: QuadroColuna | null): QuadroColuna | null {
  return colunaDaAtividade ?? primeiraColuna;
}

export function podeIniciar(nomeColunaAtual: string | null | undefined): boolean {
  return nomeColunaAtual === RAIA_A_FAZER;
}

export function podeParar(nomeColunaAtual: string | null | undefined): boolean {
  return nomeColunaAtual === RAIA_EM_ANDAMENTO;
}

// Tamanho de AtividadeSessaoExecucao.observacao e de RatItem.desati — o texto passa pelos
// dois. Exportado (28/08/2026) pro mesmo corte valer na rota de salvar nota de progresso
// (routes/atividades.ts, PATCH /:id/observacao).
export const LIMITE_OBSERVACAO = MAX_DESCRICAO;

// A descrição "da atividade" é a mais específica que existir: o nome do nó no cronograma
// descreve a atividade em si; o `despro` descreve o item da proposta inteiro, e é o que
// sobra quando a proposta não usa estrutura. Em proposta de cliente só serve de INFORMAÇÃO na
// tela — desde 27/11/2026 não é copiada pra observação de uma sessão (ver
// descricaoApontamento.ts, que também compara o texto do consultor contra ela). Em proposta
// interna ela continua sendo herdada por quem fecha sem texto.
export function escolherDescricaoPadrao(estruturaNome: string | null, itemDescricao: string | null): string | null {
  const nome = estruturaNome?.trim();
  if (nome) return nome.slice(0, LIMITE_OBSERVACAO);
  const descricao = itemDescricao?.trim();
  return descricao ? descricao.slice(0, LIMITE_OBSERVACAO) : null;
}

export interface ContextoMovimentacao {
  atividade: AtividadeConsultor;
  colunaAnterior: QuadroColuna | null;
  colunaNova: QuadroColuna;
  // Nulo só na parada automática, que não nasce de uma ação de ninguém. Tanto o histórico
  // de movimentação quanto o evento de auditoria já aceitam usuário nulo.
  usuarioId: number | null;
  // Fonte da sessão de execução aberta/fechada (AtividadeSessaoExecucao.origem) — não
  // confundir com o `origem` do evento de auditoria (sempre "tela" aqui: as duas fontes
  // nascem de uma ação do usuário numa tela, seja arrastar o card ou clicar Iniciar/Parar).
  origemSessao: "movimentacao_kanban" | "manual";
  correlationId: string;
  // Instante do fechamento da sessão aberta (e da abertura da nova, quando a coluna conta
  // como execução). É `Date` e não "agora implícito" justamente porque a parada
  // automática precisa fechar num instante do PASSADO — o limite de teto ou o fim do
  // expediente — e não na hora em que a varredura percebeu.
  agora: Date;
  // Origem do evento de auditoria. Só a parada automática usa "job"; toda ação nascida de
  // uma tela deixa o padrão.
  origemEvento?: "tela" | "job";
  // Texto livre gravado no metadata do evento de parada — usado pela varredura pra
  // registrar POR QUE parou (teto ou expediente).
  motivoParada?: string;
  // Evidência do que disparou a parada (hoje: o `pagehide` da parada por página fechada) —
  // vai pro metadata do evento como `gatilho`, pra dar pra provar depois o que aconteceu.
  gatilhoParada?: Record<string, unknown> | null;
  // Texto que o PRÓPRIO consultor escreveu ao fechar a sessão (modal "O que foi feito?") —
  // vira a Descrição em Meus Apontamentos.
  //
  // Vazio ou ausente mantém a nota de progresso que ele já tinha salvo na sessão; sem nota,
  // a sessão fica SEM descrição (27/11/2026) — é o caso das paradas automáticas e de quando
  // outra pessoa (gestor/admin) para a atividade dele —, exceto em proposta interna, que
  // herda a descrição da atividade. Quem obriga o texto são as rotas (descricaoApontamento.ts).
  observacaoFechamento?: string | null;
  // O mesmo, para a sessão de OUTRA atividade pausada por esta movimentação. Amarrado ao id
  // da sessão de propósito: se a que estava em andamento já tiver sido fechada por outro
  // caminho, o texto não cai numa sessão diferente da que o consultor descreveu.
  observacaoDaPausada?: { sessaoId: number; texto: string } | null;
  // Execução simultânea (Meta diária, só o admin liga): as sessões abertas que o consultor ESCOLHEU interromper ao iniciar esta,
  // cada uma com o texto que ele escreveu. Com a chave ligada só elas (e as da mesma proposta) são pausadas; as demais seguem abertas.
  interromper?: { sessaoId: number; texto: string }[] | null;
}

export interface AtividadePausada {
  id: number;
  codpro: number;
}

// Mesma proposta = mesma empresa e mesmo número: duas atividades dela não rodam juntas, nem com a execução simultânea ligada.
const mesmaProposta = (a: { codemp: number; codpro: number }, b: { codemp: number; codpro: number }) =>
  a.codemp === b.codemp && a.codpro === b.codpro;

export interface FimAjustadoParaLimite {
  // Quantos minutos além do limite foram descartados ao cortar o fim da sessão.
  minutosDescartados: number;
  motivo: MotivoLimite;
  // O instante em que a sessão de fato fechou (o limite), pra tela poder dizer qual foi.
  fim: Date;
}

// Recado pra quem fechou a execução depois do limite: diz onde ela foi cortada e o que
// fazer se aquele tempo era necessário. Mora aqui (e não em limiteSessao.ts, onde vivem as
// outras mensagens) só porque `FimAjustadoParaLimite` é declarado neste arquivo — colocar
// lá exigiria limiteSessao importar daqui, fechando um ciclo de import.
export function mensagemFimCortado(ajuste: FimAjustadoParaLimite): string {
  const hora = ajuste.fim.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  const motivo = ajuste.motivo === "teto_atingido" ? "o teto de horas" : "o fim do expediente";
  return `A execução foi encerrada às ${hora}, quando ${motivo} foi atingido — ${ajuste.minutosDescartados} min além disso não foram registrados. Se precisava desse tempo, peça horas excedentes ao gestor.`;
}

export interface ResultadoMovimentacao {
  operacoes: Prisma.PrismaPromise<unknown>[];
  duracaoSessaoFechadaMin: number | null;
  // Outra(s) atividade(s) do MESMO consultor que tinham sessão aberta e foram pausadas
  // automaticamente por esta movimentação (ver regra de concorrência abaixo). Normalmente 0
  // ou 1 — mais de uma só existiria se um bug anterior já tivesse deixado o consultor com
  // mais de uma sessão aberta; a função limpa esse estado também, não só previne um novo.
  pausadas: AtividadePausada[];
  // Preenchido quando o fechamento chegou DEPOIS do limite e o fim foi cortado nele (ver
  // clamp abaixo). Null quando não houve corte — que é o caso normal.
  fimAjustadoParaLimite: FimAjustadoParaLimite | null;
}

// Monta as operações Prisma de uma movimentação de card (atualizar coluna, log de
// histórico, fechar sessão aberta / abrir sessão nova conforme
// QuadroColuna.contaComoExecucao, eventos de auditoria) — usado tanto por
// PATCH /:id/mover (drag-and-drop, origemSessao "movimentacao_kanban") quanto por
// POST /:id/start e /:id/stop (origemSessao "manual"). Só monta as operações — quem
// chama decide quando/como executar (um array próprio, ou combinado com outra chamada
// desta mesma função, ex.: pausar uma atividade pra iniciar outra na mesma transação).
export async function montarOperacoesMovimentacao(ctx: ContextoMovimentacao): Promise<ResultadoMovimentacao> {
  const { atividade, colunaAnterior, colunaNova, usuarioId, origemSessao, correlationId, agora, observacaoFechamento, origemEvento, motivoParada, gatilhoParada, observacaoDaPausada, interromper } = ctx;

  const sessaoAbertaAntes = await prisma.atividadeSessaoExecucao.findFirst({
    where: { atividadeId: atividade.id, fim: null },
  });

  // CLAMP NO LIMITE: a sessão nunca fecha depois do instante em que deveria ter parado
  // (teto de horas ou fim do expediente). Mora AQUI, na função compartilhada, e não em cada
  // rota: os caminhos manuais (Parar, arrastar o card pra fora de "Em Andamento", iniciar
  // outra atividade, fechar a aba) chegam todos aqui passando `agora` = o instante do
  // clique, e sem isto gravavam o excesso — medido em 14/08/2026: teto às 11:00, clique em
  // Parar às 11:03, sessão gravada com 3h03 contra um teto de 3h. A varredura automática
  // (pararExecucoesAutomaticamente.ts) e POST /:id/encerrar-automatico já passam o próprio
  // limite como `agora`, então pra eles o clamp é no-op.
  //
  // Sem limite calculável (atividade sem teto e consultor sem jornada) não há o que cortar:
  // `agora` vale como veio.
  let fimEfetivo = agora;
  let fimAjustadoParaLimite: FimAjustadoParaLimite | null = null;
  if (sessaoAbertaAntes) {
    const jornada = await prisma.jornadaConsultor.findUnique({
      where: {
        codemp_codfor_diaSemana: {
          codemp: atividade.codemp,
          codfor: atividade.codfor,
          diaSemana: diaSemanaDaSessao(sessaoAbertaAntes.inicio),
        },
      },
    });
    const limite = await limiteDaSessaoAberta(sessaoAbertaAntes, atividade, jornada);
    if (limite && agora.getTime() > limite.instante.getTime()) {
      fimEfetivo = limite.instante;
      fimAjustadoParaLimite = {
        minutosDescartados: Math.round((agora.getTime() - limite.instante.getTime()) / 60000),
        motivo: limite.motivo,
        fim: limite.instante,
      };
    }
  }

  const duracaoSessaoFechadaMin = sessaoAbertaAntes
    ? Math.round((fimEfetivo.getTime() - sessaoAbertaAntes.inicio.getTime()) / 60000)
    : null;

  // O digitado agora ou, na falta, a nota de progresso já salva na sessão (PATCH
  // /:id/observacao — não pode ser perdida numa parada automática, 28/08/2026). Sem nenhum
  // dos dois: em proposta interna herda a descrição da atividade (consulta o banco só aqui);
  // em proposta de cliente a sessão fecha sem descrição, e o consultor precisa descrever em
  // Meus Apontamentos antes de iniciar outra atividade.
  const observacaoDaSessao =
    observacaoFechamento?.trim() ||
    sessaoAbertaAntes?.observacao?.trim() ||
    (sessaoAbertaAntes ? descricaoHerdada(await referenciasDaAtividade(atividade)) : null);

  const entidadeId = entidadeIdAtividade(atividade.id);
  const entidadeRotulo = `Atividade — Proposta ${atividade.codpro}`;
  const ctxEvento = {
    origem: origemEvento ?? ("tela" as const),
    usuarioId,
    codemp: atividade.codemp,
    codpro: atividade.codpro,
    entidadeId,
    correlationId,
  };

  const operacoes: Prisma.PrismaPromise<unknown>[] = [
    prisma.atividadeConsultor.update({ where: { id: atividade.id }, data: { colunaId: colunaNova.id } }),
    prisma.atividadeHistoricoMovimentacao.create({
      data: {
        atividadeId: atividade.id,
        colunaAnteriorId: atividade.colunaId,
        colunaNovaId: colunaNova.id,
        userId: usuarioId,
      },
    }),
    prisma.atividadeSessaoExecucao.updateMany({
      where: { atividadeId: atividade.id, fim: null },
      // `fimEfetivo`, não `agora`: cortado no limite quando o fechamento chegou depois dele.
      data: { fim: fimEfetivo, ...(observacaoDaSessao ? { observacao: observacaoDaSessao } : {}) },
    }),
    ...(colunaNova.contaComoExecucao
      ? [
          // A sessão NOVA começa em `agora` mesmo (e não em `fimEfetivo`): ela nasce no
          // instante do clique e terá o próprio limite calculado a partir daí.
          prisma.atividadeSessaoExecucao.create({
            data: { atividadeId: atividade.id, colunaId: colunaNova.id, inicio: agora, origem: origemSessao },
          }),
        ]
      : []),
    criarEventoAuditoria({
      ...ctxEvento,
      entidadeTipo: ENTIDADES_AUDITORIA.KANBAN_CARD,
      entidadeRotulo,
      eventoTipo: EVENTOS_AUDITORIA.KANBAN_RAIA_ALTERADA,
      alteracoes: { colunaId: { de: atividade.colunaId, para: colunaNova.id, rotulo: "Coluna" } },
      metadata: { raia_de: colunaAnterior?.nome ?? null, raia_para: colunaNova.nome },
    }),
    ...(sessaoAbertaAntes
      ? [
          criarEventoAuditoria({
            ...ctxEvento,
            entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
            entidadeRotulo,
            eventoTipo: EVENTOS_AUDITORIA.ATIVIDADE_PARADA,
            alteracoes: null,
            metadata: {
              coluna: colunaAnterior?.nome ?? null,
              duracaoMinutos: duracaoSessaoFechadaMin,
              observacao: observacaoDaSessao,
              motivo: motivoParada ?? null,
              ...(gatilhoParada ? { gatilho: gatilhoParada } : {}),
            },
          }),
        ]
      : []),
    ...(colunaNova.contaComoExecucao
      ? [
          criarEventoAuditoria({
            ...ctxEvento,
            entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
            entidadeRotulo,
            eventoTipo: EVENTOS_AUDITORIA.ATIVIDADE_INICIADA,
            alteracoes: null,
            metadata: { coluna: colunaNova.nome },
          }),
        ]
      : []),
  ];

  // Regra de concorrência: 1 atividade em andamento por consultor. Só entra em jogo quando
  // ESTA movimentação está abrindo sessão nova (entrando numa coluna que conta como
  // execução) — sair de "Em Andamento" nunca precisa pausar ninguém. Fica AQUI, na função
  // compartilhada por todo caminho que abre sessão (PATCH /:id/mover, POST /:id/start), e
  // não em cada rota — é o que garante a regra valer pra qualquer origem, inclusive uma
  // futura, sem depender de quem escrever o próximo endpoint lembrar de replicar a checagem.
  // Bug real corrigido em 13/08/2026: só o /start tinha essa checagem: arrastar um segundo
  // card pelo quadro (drag-and-drop, sem passar pelo /start) abria uma segunda sessão sem
  // fechar a primeira.
  //
  // Exceção por consultor (`permiteExecucaoSimultanea`, Meta diária): com a chave ligada só pausa as sessões que o consultor escolheu
  // interromper (`interromper`) e as da MESMA proposta, sempre — mesmo que o caminho não tenha passado pela pergunta (defesa). As de
  // outras propostas seguem abertas.
  const pausadas: AtividadePausada[] = [];
  if (colunaNova.contaComoExecucao) {
    const simultanea = await permiteExecucaoSimultanea(atividade.codemp, atividade.codfor);
    const escolhidas = new Map((interromper ?? []).map((i) => [i.sessaoId, i.texto]));
    const todasAbertas = await prisma.atividadeSessaoExecucao.findMany({
      where: { fim: null, atividadeId: { not: atividade.id }, atividade: { codfor: atividade.codfor } },
      include: { atividade: { include: { coluna: true } } },
    });
    const sessoesDeOutras = simultanea
      ? todasAbertas.filter((s) => escolhidas.has(s.id) || mesmaProposta(s.atividade, atividade))
      : todasAbertas;

    if (sessoesDeOutras.length > 0) {
      const colunaAFazer = await prisma.quadroColuna.findFirst({ where: { nome: RAIA_A_FAZER } });
      if (!colunaAFazer) throw new Error(`Raia "${RAIA_A_FAZER}" não configurada no quadro`);

      for (const sessaoOutra of sessoesDeOutras) {
        const atividadeOutra = sessaoOutra.atividade;
        const nomeColunaOutra = atividadeOutra.coluna?.nome ?? null;
        const entidadeIdOutra = entidadeIdAtividade(atividadeOutra.id);
        const entidadeRotuloOutra = `Atividade — Proposta ${atividadeOutra.codpro}`;
        const ctxEventoOutra = {
          origem: origemEvento ?? ("tela" as const),
          usuarioId,
          codemp: atividadeOutra.codemp,
          codpro: atividadeOutra.codpro,
          entidadeId: entidadeIdOutra,
          correlationId,
        };
        // Mesmo clamp da sessão principal: a atividade que está sendo pausada também pode
        // já ter passado do PRÓPRIO limite (é outra atividade, com outro teto e outra
        // jornada), e a pausa não pode gravar o excesso dela.
        const jornadaOutra = await prisma.jornadaConsultor.findUnique({
          where: {
            codemp_codfor_diaSemana: {
              codemp: atividadeOutra.codemp,
              codfor: atividadeOutra.codfor,
              diaSemana: diaSemanaDaSessao(sessaoOutra.inicio),
            },
          },
        });
        const limiteOutra = await limiteDaSessaoAberta(sessaoOutra, atividadeOutra, jornadaOutra);
        const fimOutra =
          limiteOutra && agora.getTime() > limiteOutra.instante.getTime() ? limiteOutra.instante : agora;

        const duracaoOutraMin = Math.round((fimOutra.getTime() - sessaoOutra.inicio.getTime()) / 60000);
        // Mesma regra do fechamento principal acima: o que o consultor digitou agora pra
        // ESTA sessão ou a nota já salva nela; senão, só a interna herda a da atividade.
        const textoDaPausada = (
          escolhidas.get(sessaoOutra.id) ?? (observacaoDaPausada?.sessaoId === sessaoOutra.id ? observacaoDaPausada.texto : "")
        ).trim();
        const observacaoOutra =
          textoDaPausada || sessaoOutra.observacao?.trim() || descricaoHerdada(await referenciasDaAtividade(atividadeOutra));

        operacoes.push(
          prisma.atividadeConsultor.update({ where: { id: atividadeOutra.id }, data: { colunaId: colunaAFazer.id } }),
          prisma.atividadeHistoricoMovimentacao.create({
            data: {
              atividadeId: atividadeOutra.id,
              colunaAnteriorId: atividadeOutra.colunaId,
              colunaNovaId: colunaAFazer.id,
              userId: usuarioId,
            },
          }),
          // `id` + `fim: null` no where, não só `id`: se a sessão já tiver sido fechada por
          // outra requisição concorrente entre a busca acima e esta transação, o update vira
          // no-op em vez de sobrescrever um `fim` que já tinha sido gravado.
          prisma.atividadeSessaoExecucao.updateMany({
            where: { id: sessaoOutra.id, fim: null },
            data: { fim: fimOutra, ...(observacaoOutra ? { observacao: observacaoOutra } : {}) },
          }),
          criarEventoAuditoria({
            ...ctxEventoOutra,
            entidadeTipo: ENTIDADES_AUDITORIA.KANBAN_CARD,
            entidadeRotulo: entidadeRotuloOutra,
            eventoTipo: EVENTOS_AUDITORIA.KANBAN_RAIA_ALTERADA,
            alteracoes: { colunaId: { de: atividadeOutra.colunaId, para: colunaAFazer.id, rotulo: "Coluna" } },
            metadata: { raia_de: nomeColunaOutra, raia_para: colunaAFazer.nome },
          }),
          criarEventoAuditoria({
            ...ctxEventoOutra,
            entidadeTipo: ENTIDADES_AUDITORIA.ATIVIDADE,
            entidadeRotulo: entidadeRotuloOutra,
            eventoTipo: EVENTOS_AUDITORIA.ATIVIDADE_PARADA,
            alteracoes: null,
            metadata: {
              coluna: nomeColunaOutra,
              duracaoMinutos: duracaoOutraMin,
              observacao: observacaoOutra,
              motivo: simultanea
                ? "Interrompida ao iniciar outra atividade (execução simultânea)."
                : "Pausada automaticamente: o mesmo consultor iniciou outra atividade.",
            },
          })
        );
        pausadas.push({ id: atividadeOutra.id, codpro: atividadeOutra.codpro });
      }
    }
  }

  return { operacoes, duracaoSessaoFechadaMin, pausadas, fimAjustadoParaLimite };
}
