import { Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest, requireAuth } from "../auth/middleware";
import { prisma } from "../db/prisma";
import {
  escopoDaEquipe,
  euNoPdi,
  objetivosDoColaborador,
  pdiSincronizadoEm,
  podeVerColaborador,
  resumoDaEquipe,
  sessoesDoColaborador,
  type EuNoPdi,
} from "../domain/treinamento/pdiDados";
import { fimDoDiaDaSessao, lerAjusteDeSessao, motivoParaNaoIniciar, SessaoPdiInvalida } from "../domain/treinamento/pdiSessoes";
import { chaveColaborador, lerChaveColaborador } from "../domain/treinamento/vinculo";
import { AtualizacaoPdiRecusada, dispararPdiPessoal, pararPdiPessoal, statusPdiPessoal } from "../seniorx/pdiSyncColaborador";
import { chaveDoLote, dispararPdiDaEquipe, pararPdiDaEquipe, statusPdiDaEquipe, ultimaAtualizacaoDoLote, type EscopoLote } from "../seniorx/pdiSyncEquipe";
import { guardaAutomatico } from "./guardaAutomatico";

// Treinamento › Meu PDI e PDIs da equipe (fase 3, 11/12/2026). O PDI vem da Senior X (espelho só leitura, seniorx/pdiSync.ts); aqui só se
// registra o TEMPO de estudo de cada ação (Start/Stop), que alimenta o painel de Pessoas e, na fase 4, a Bonificação.
// Acesso: qualquer usuário logado vê o PRÓPRIO PDI (pelo vínculo consultor -> HCM); gestor vê o time (codforsDoTime); admin e gestor do DHO
// veem todos. Ajustar/excluir sessão: quem enxerga a pessoa na equipe (nunca a própria sessão: quem ajusta é o gestor, com registro de quem).
// Regras puras em domain/treinamento/pdiSessoes.ts. Nota do vault "caxhub-modulo-treinamento".
export const treinamentoPdiRouter = Router();
treinamentoPdiRouter.use(requireAuth);

function handleError(res: Response, error: unknown, label: string) {
  if (error instanceof SessaoPdiInvalida || error instanceof AtualizacaoPdiRecusada) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[treinamento-pdi:${label}]`, message);
  res.status(500).json({ error: message });
}

async function eu(req: AuthenticatedRequest): Promise<EuNoPdi> {
  const e = await euNoPdi(req.user!.userId, req.user!.role as string);
  if (!e) throw new SessaoPdiInvalida("Usuário não encontrado", 404);
  return e;
}

const SEM_VINCULO =
  "Seu usuário não está ligado a um colaborador do HCM (cadastro de consultor + vínculo com a matrícula). Peça ao administrador para fazer o vínculo.";

/** Sessão aberta do usuário, no formato que o vigia e a tela usam. */
async function sessaoAbertaDe(usuarioId: number) {
  const s = await prisma.treinamentoPdiSessao.findFirst({
    where: { usuarioId, fim: null, excluidaEm: null },
    include: { acao: { select: { descricao: true, objetivo: { select: { descricao: true } } } } },
  });
  if (!s) return null;
  return {
    id: s.id,
    acaoId: s.acaoId,
    acao: s.acao.descricao,
    objetivo: s.acao.objetivo.descricao,
    inicio: s.inicio.toISOString(),
    limite: fimDoDiaDaSessao(s.inicio).toISOString(),
    fechamentoSolicitadoEm: s.fechamentoSolicitadoEm,
  };
}

// GET /meu-acesso: o que o menu mostra (Meu PDI para quem tem vínculo; PDIs da equipe para gestor/DHO/admin).
treinamentoPdiRouter.get("/meu-acesso", async (req: AuthenticatedRequest, res) => {
  try {
    const e = await eu(req);
    const escopo = await escopoDaEquipe(e);
    res.json({ meuPdi: e.colaborador != null, equipe: escopo.gestor });
  } catch (error) {
    handleError(res, error, "meu-acesso");
  }
});

// GET /meu: os objetivos e ações do próprio PDI, com as horas registradas, e a sessão aberta.
treinamentoPdiRouter.get("/meu", async (req: AuthenticatedRequest, res) => {
  try {
    const e = await eu(req);
    const sincronizadoEm = await pdiSincronizadoEm();
    if (!e.colaborador) {
      res.json({ colaborador: null, aviso: SEM_VINCULO, objetivos: [], sessaoAberta: null, sessoes: [], sincronizadoEm });
      return;
    }
    const [objetivos, sessaoAberta, sessoes] = await Promise.all([
      objetivosDoColaborador(e.colaborador, new Date()),
      sessaoAbertaDe(e.usuarioId),
      sessoesDoColaborador(e.colaborador, undefined, 30),
    ]);
    res.json({ colaborador: { chave: chaveColaborador(e.colaborador), nome: e.colaborador.nome }, aviso: null, objetivos, sessaoAberta, sessoes, sincronizadoEm });
  } catch (error) {
    handleError(res, error, "meu");
  }
});

// "Atualizar da Senior X" do Meu PDI: o próprio PDI, nunca o de outra pessoa (a chave vem do vínculo do usuário logado, não da URL).
// GET status (polling do painel de etapas), POST dispara em segundo plano (202), POST /parar vale entre etapas.
async function meuColaborador(req: AuthenticatedRequest) {
  const e = await eu(req);
  if (!e.colaborador) throw new SessaoPdiInvalida(SEM_VINCULO, 403);
  const { numemp, tipcol, numcad, nome } = e.colaborador;
  return { chave: { numemp, tipcol, numcad }, nome };
}

treinamentoPdiRouter.get("/meu/atualizar/status", async (req: AuthenticatedRequest, res) => {
  try {
    res.json(await statusPdiPessoal((await meuColaborador(req)).chave));
  } catch (error) {
    handleError(res, error, "atualizar-status");
  }
});

treinamentoPdiRouter.post("/meu/atualizar", async (req: AuthenticatedRequest, res) => {
  try {
    res.status(202).json({ estado: await dispararPdiPessoal(await meuColaborador(req)) });
  } catch (error) {
    handleError(res, error, "atualizar");
  }
});

treinamentoPdiRouter.post("/meu/atualizar/parar", async (req: AuthenticatedRequest, res) => {
  try {
    res.json({ parando: pararPdiPessoal((await meuColaborador(req)).chave) });
  } catch (error) {
    handleError(res, error, "atualizar-parar");
  }
});

// GET /minha-sessao: consultada a cada 30 s pelo vigia em qualquer tela. Se a página tinha pedido para fechar (pagehide) e o app está aqui
// perguntando, a intenção não se confirmou: cancela o pedido (é isso que tolera F5, Voltar e outra aba, igual às atividades).
treinamentoPdiRouter.get("/minha-sessao", async (req: AuthenticatedRequest, res) => {
  try {
    const s = await sessaoAbertaDe(req.user!.userId);
    if (s?.fechamentoSolicitadoEm) await prisma.treinamentoPdiSessao.update({ where: { id: s.id }, data: { fechamentoSolicitadoEm: null } });
    res.json({ sessao: s ? { ...s, fechamentoSolicitadoEm: undefined } : null });
  } catch (error) {
    handleError(res, error, "minha-sessao");
  }
});

// POST /acoes/:id/start { observacao? }: abre a sessão de estudo numa ação do próprio PDI.
treinamentoPdiRouter.post("/acoes/:id/start", async (req: AuthenticatedRequest, res) => {
  try {
    const e = await eu(req);
    if (!e.colaborador) throw new SessaoPdiInvalida(SEM_VINCULO, 403);
    const acao = await prisma.seniorxPdiAcao.findUnique({ where: { id: String(req.params.id) }, include: { objetivo: true } });
    const k = e.colaborador;
    const [temSessaoPdiAberta, temAtividadeAberta] = await Promise.all([
      prisma.treinamentoPdiSessao.count({ where: { usuarioId: e.usuarioId, fim: null, excluidaEm: null } }).then((n) => n > 0),
      e.codfor == null ? Promise.resolve(false) : prisma.atividadeSessaoExecucao.count({ where: { fim: null, atividade: { codfor: e.codfor } } }).then((n) => n > 0),
    ]);
    const motivo = motivoParaNaoIniciar({
      acao: acao && {
        situacao: acao.situacao,
        removidoEmSenior: acao.removidoEmSenior,
        objetivoRemovido: acao.objetivo.removidoEmSenior != null,
        objetivoSituacao: acao.objetivo.situacao,
        doColaborador: acao.objetivo.numemp === k.numemp && acao.objetivo.tipcol === k.tipcol && acao.objetivo.numcad === k.numcad,
      },
      temSessaoPdiAberta,
      temAtividadeAberta,
    });
    if (motivo) throw new SessaoPdiInvalida(motivo.mensagem, motivo.status);
    const obs = typeof req.body?.observacao === "string" ? req.body.observacao.trim().slice(0, 1000) : "";
    await prisma.treinamentoPdiSessao.create({
      data: {
        usuarioId: e.usuarioId,
        codemp: e.codemp,
        codfor: e.codfor,
        numemp: k.numemp,
        tipcol: k.tipcol,
        numcad: k.numcad,
        acaoId: acao!.id,
        inicio: new Date(),
        observacao: obs || null,
      },
    });
    res.status(201).json({ sessao: await sessaoAbertaDe(e.usuarioId) });
  } catch (error) {
    // Duas abas clicando Start ao mesmo tempo: o índice único parcial segura a segunda.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      res.status(409).json({ error: "Você já tem um estudo do PDI em andamento. Pare antes de iniciar outro." });
      return;
    }
    handleError(res, error, "start");
  }
});

// POST /sessoes/:id/stop { observacao? }: encerra a própria sessão aberta.
treinamentoPdiRouter.post("/sessoes/:id(\\d+)/stop", async (req: AuthenticatedRequest, res) => {
  try {
    const obs = typeof req.body?.observacao === "string" ? req.body.observacao.trim().slice(0, 1000) : undefined;
    const r = await prisma.treinamentoPdiSessao.updateMany({
      where: { id: Number(req.params.id), usuarioId: req.user!.userId, fim: null, excluidaEm: null },
      data: { fim: new Date(), motivoParada: "manual", fechamentoSolicitadoEm: null, ...(obs ? { observacao: obs } : {}) },
    });
    if (r.count === 0) throw new SessaoPdiInvalida("Não há estudo em andamento para parar.", 409);
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "stop");
  }
});

// POST /sessoes/:id/agendar-parada: o `pagehide` avisa que a página pode estar fechando (fetch keepalive). Não para: a varredura
// (sync/pararSessoesPdi.ts) fecha no instante deste aviso se o app não voltar a consultar /minha-sessao em 90 s.
treinamentoPdiRouter.post("/sessoes/:id(\\d+)/agendar-parada", async (req: AuthenticatedRequest, res) => {
  try {
    await prisma.treinamentoPdiSessao.updateMany({
      where: { id: Number(req.params.id), usuarioId: req.user!.userId, fim: null, excluidaEm: null },
      data: { fechamentoSolicitadoEm: new Date() },
    });
    res.status(204).send();
  } catch (error) {
    handleError(res, error, "agendar-parada");
  }
});

// GET /equipe: uma linha por pessoa do escopo (gestor: o time; DHO/admin: todos com PDI).
treinamentoPdiRouter.get("/equipe", async (req: AuthenticatedRequest, res) => {
  try {
    const escopo = await escopoDaEquipe(await eu(req));
    if (!escopo.gestor) throw new SessaoPdiInvalida("Só gestor, DHO e admin veem os PDIs da equipe.", 403);
    res.json({ pessoas: await resumoDaEquipe(escopo, new Date()), todos: escopo.todos, sincronizadoEm: await pdiSincronizadoEm() });
  } catch (error) {
    handleError(res, error, "equipe");
  }
});

// "Atualizar da Senior X" de PDIs da equipe (11/12/2026). Mesma permissão da tela (escopo.gestor): o gestor atualiza o time; DHO/admin, todos.
// Lote do cabeçalho: GET status, POST (com o "Atualizar automaticamente": `automatico: true` cedo demais volta "recente"), POST /parar.
async function loteDaEquipe(req: AuthenticatedRequest): Promise<{ chave: string; escopo: EscopoLote }> {
  const e = await eu(req);
  const escopo = await escopoDaEquipe(e);
  if (!escopo.gestor) throw new SessaoPdiInvalida("Só gestor, DHO e admin atualizam os PDIs da equipe.", 403);
  const chave = chaveDoLote(escopo.todos, e.usuarioId);
  if (escopo.todos) return { chave, escopo: { todos: true, pessoas: [] } };
  const chaves = [...escopo.chaves].map(lerChaveColaborador).filter((k): k is NonNullable<typeof k> => k != null);
  const nomes = chaves.length
    ? await prisma.hcmColaborador.findMany({ where: { OR: chaves.map((k) => ({ ...k })) }, select: { numemp: true, tipcol: true, numcad: true, nomfun: true } })
    : [];
  const nomeDe = new Map(nomes.map((n) => [chaveColaborador(n), n.nomfun]));
  return { chave, escopo: { todos: false, pessoas: chaves.map((k) => ({ chave: k, nome: nomeDe.get(chaveColaborador(k)) ?? null })) } };
}

treinamentoPdiRouter.get("/equipe/atualizar/status", async (req: AuthenticatedRequest, res) => {
  try {
    res.json(await statusPdiDaEquipe((await loteDaEquipe(req)).chave));
  } catch (error) {
    handleError(res, error, "equipe-atualizar-status");
  }
});

treinamentoPdiRouter.post(
  "/equipe/atualizar",
  guardaAutomatico<AuthenticatedRequest>(async (req) => (await loteDaEquipe(req)).chave, ultimaAtualizacaoDoLote),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { chave, escopo } = await loteDaEquipe(req);
      res.status(202).json({ estado: await dispararPdiDaEquipe(chave, escopo) });
    } catch (error) {
      handleError(res, error, "equipe-atualizar");
    }
  }
);

treinamentoPdiRouter.post("/equipe/atualizar/parar", async (req: AuthenticatedRequest, res) => {
  try {
    res.json({ parando: pararPdiDaEquipe((await loteDaEquipe(req)).chave) });
  } catch (error) {
    handleError(res, error, "equipe-atualizar-parar");
  }
});

// Uma pessoa da equipe (o botão do modal): as mesmas etapas do Meu PDI, com a trava da pessoa (se ela própria estiver atualizando, 409).
async function pessoaDaEquipe(req: AuthenticatedRequest) {
  const k = lerChaveColaborador(req.params.colaborador);
  if (!k) throw new SessaoPdiInvalida("Colaborador inválido (numemp:tipcol:numcad).");
  const escopo = await escopoDaEquipe(await eu(req));
  if (!podeVerColaborador(escopo, chaveColaborador(k))) throw new SessaoPdiInvalida("Essa pessoa não está na sua equipe.", 403);
  const c = await prisma.hcmColaborador.findFirst({ where: k, select: { nomfun: true } });
  return { chave: k, nome: c?.nomfun ?? null };
}

treinamentoPdiRouter.get("/equipe/:colaborador/atualizar/status", async (req: AuthenticatedRequest, res) => {
  try {
    res.json(await statusPdiPessoal((await pessoaDaEquipe(req)).chave));
  } catch (error) {
    handleError(res, error, "pessoa-atualizar-status");
  }
});

treinamentoPdiRouter.post("/equipe/:colaborador/atualizar", async (req: AuthenticatedRequest, res) => {
  try {
    res.status(202).json({ estado: await dispararPdiPessoal(await pessoaDaEquipe(req), false) });
  } catch (error) {
    handleError(res, error, "pessoa-atualizar");
  }
});

treinamentoPdiRouter.post("/equipe/:colaborador/atualizar/parar", async (req: AuthenticatedRequest, res) => {
  try {
    res.json({ parando: pararPdiPessoal((await pessoaDaEquipe(req)).chave) });
  } catch (error) {
    handleError(res, error, "pessoa-atualizar-parar");
  }
});

// GET /equipe/:colaborador (numemp:tipcol:numcad): o PDI e as sessões de uma pessoa do escopo.
treinamentoPdiRouter.get("/equipe/:colaborador", async (req: AuthenticatedRequest, res) => {
  try {
    const k = lerChaveColaborador(req.params.colaborador);
    if (!k) throw new SessaoPdiInvalida("Colaborador inválido (numemp:tipcol:numcad).");
    const escopo = await escopoDaEquipe(await eu(req));
    if (!podeVerColaborador(escopo, chaveColaborador(k))) throw new SessaoPdiInvalida("Essa pessoa não está na sua equipe.", 403);
    const [objetivos, sessoes, c] = await Promise.all([
      objetivosDoColaborador(k, new Date()),
      sessoesDoColaborador(k),
      prisma.hcmColaborador.findFirst({ where: k, select: { nomfun: true } }),
    ]);
    res.json({ colaborador: { chave: chaveColaborador(k), nome: c?.nomfun ?? null }, objetivos, sessoes });
  } catch (error) {
    handleError(res, error, "equipe-pessoa");
  }
});

/** A sessão (encerrada) de alguém do escopo de quem pede, nunca a própria. */
async function sessaoDaEquipe(req: AuthenticatedRequest) {
  const s = await prisma.treinamentoPdiSessao.findUnique({ where: { id: Number(req.params.id) } });
  if (!s || s.excluidaEm) throw new SessaoPdiInvalida("Sessão não encontrada.", 404);
  if (s.usuarioId === req.user!.userId) throw new SessaoPdiInvalida("A correção da sua própria sessão é feita pelo seu gestor.", 403);
  if (!s.fim) throw new SessaoPdiInvalida("A sessão ainda está em andamento.", 409);
  const escopo = await escopoDaEquipe(await eu(req));
  if (!podeVerColaborador(escopo, chaveColaborador(s))) throw new SessaoPdiInvalida("Essa pessoa não está na sua equipe.", 403);
  return s;
}

// PUT /sessoes/:id { inicio, fim, observacao? }: gestor/DHO corrige o horário (fica registrado quem e quando).
treinamentoPdiRouter.put("/sessoes/:id(\\d+)", async (req: AuthenticatedRequest, res) => {
  try {
    const s = await sessaoDaEquipe(req);
    const a = lerAjusteDeSessao(req.body, new Date());
    await prisma.treinamentoPdiSessao.update({
      where: { id: s.id },
      data: { inicio: a.inicio, fim: a.fim, observacao: a.observacao ?? s.observacao, ajustadaPor: req.user!.userId, ajustadaEm: new Date(), motivoParada: s.motivoParada ?? "ajuste" },
    });
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "sessao-ajustar");
  }
});

// DELETE /sessoes/:id: exclusão lógica (a sessão deixa de contar; fica quem excluiu e quando).
treinamentoPdiRouter.delete("/sessoes/:id(\\d+)", async (req: AuthenticatedRequest, res) => {
  try {
    const s = await sessaoDaEquipe(req);
    await prisma.treinamentoPdiSessao.update({ where: { id: s.id }, data: { excluidaEm: new Date(), excluidaPor: req.user!.userId } });
    res.status(204).send();
  } catch (error) {
    handleError(res, error, "sessao-excluir");
  }
});
