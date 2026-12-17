import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { hojeBrasil } from "../domain/descontosDados";
import {
  abertura,
  backlog,
  chamadosMaisAntigos,
  clientes,
  esforco,
  DIMENSOES_FILTRO,
  PRIORIDADES,
  ROTULO_PRIORIDADE,
  valorDaDimensao,
  passaDimensoes,
  mesesEfetivos,
  periodoDe,
  type Chamado,
  type FiltrosChamados,
  type ResumoHistorico,
} from "../domain/chamadosKyria";
import {
  carregarCatalogoStatus,
  carregarChamados,
  carregarFeriados,
  carregarHistoricos,
  carregarHoras,
  carregarRegrasSla,
  escopoDosChamados,
  type EscopoChamados,
} from "../domain/chamadosKyriaDados";
import { alertaSla, calcularSla, indicadoresSla, regraVigente, resumirHistorico, DIMENSOES_SLA, type ChamadoComSla, type DimensaoSla } from "../domain/slaKyria";
import { NATIVOS_DESDE } from "../kyria/leituraPorChamado";
import { extrasDaConsulta } from "../consultas/camposRelacionados";
import { FONTES_CHAMADOS_KYRIA } from "../domain/fontesDeCampos";
import { col, registrarListaConsultavel } from "./listaConsultavel";
import { configSlaKyriaRouter } from "./analisesKyriaSlaConfig";

// Análises Kyria › Indicadores de Chamados (16/12/2026): abertura (réplica do BI antigo), SLA, backlog e resolução, esforço e clientes.
// Montado em /analises-kyria/chamados (ver analisesKyria.ts). Acesso: admin e administrativo (todos os times) e gestor de área (os times do seu
// departamento); os demais levam 403. Regras em domain/chamadosKyria.ts e domain/slaKyria.ts.

export const analisesKyriaChamadosRouter = Router();

type RequisicaoChamados = AuthenticatedRequest & { escopoChamados?: EscopoChamados };

const escopoDoPedido = async (req: Request) => {
  const r = req as AuthenticatedRequest;
  return escopoDosChamados(r.user!.userId, r.user!.role as string);
};

function falha(res: Response, erro: unknown, rotulo: string) {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  console.error(`[chamados-kyria:${rotulo}]`, mensagem);
  res.status(500).json({ error: mensagem });
}

/** Decide o item de menu: nunca devolve 403. */
analisesKyriaChamadosRouter.get("/meu-acesso", async (req, res) => {
  try {
    const escopo = await escopoDoPedido(req);
    res.json({ visualiza: !!escopo, administra: escopo?.administra ?? false });
  } catch (error) {
    falha(res, error, "meu-acesso");
  }
});

analisesKyriaChamadosRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const escopo = await escopoDoPedido(req);
    if (!escopo) {
      res.status(403).json({ error: "Os indicadores de chamados são para administradores e gestores de área com time do Kyria ligado" });
      return;
    }
    (req as RequisicaoChamados).escopoChamados = escopo;
    next();
  } catch (error) {
    next(error);
  }
});

analisesKyriaChamadosRouter.use("/sla-config", configSlaKyriaRouter);

const hojeDia = () => hojeBrasil().toISOString().slice(0, 10);

/** `recorte` (JSON) leva as listas dos filtros: nome de cliente pode ter vírgula. */
function lerFiltros(q: Request["query"]): FiltrosChamados {
  const anoQ = Number(q.ano);
  const ano = Number.isInteger(anoQ) && anoQ >= 2000 && anoQ <= 2100 ? anoQ : Number(hojeDia().slice(0, 4));
  const meses = String(q.meses ?? "")
    .split(",")
    .map(Number)
    .filter((m) => Number.isInteger(m) && m >= 1 && m <= 12);
  let recorte: Record<string, unknown> = {};
  if (typeof q.recorte === "string" && q.recorte) {
    try {
      recorte = JSON.parse(q.recorte) as Record<string, unknown>;
    } catch {
      recorte = {};
    }
  }
  const lista = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return { ano, meses: [...new Set(meses)], ...(Object.fromEntries(DIMENSOES_FILTRO.map((d) => [d, lista(recorte?.[d])])) as Record<(typeof DIMENSOES_FILTRO)[number], string[]>) };
}

const escopoDe = (req: Request) => (req as RequisicaoChamados).escopoChamados!;

analisesKyriaChamadosRouter.get("/opcoes", async (req, res) => {
  try {
    const chamados = await carregarChamados(escopoDe(req));
    const distintos = (d: (typeof DIMENSOES_FILTRO)[number]) => [...new Set(chamados.map((c) => valorDaDimensao(c, d)))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    const anos = [...new Set([Number(hojeDia().slice(0, 4)), ...chamados.map((c) => Number(c.abertoDia.slice(0, 4)))])].sort((a, b) => b - a);
    res.json({
      anos,
      situacao: distintos("situacao"),
      time: distintos("time"),
      modulo: distintos("modulo"),
      processo: distintos("processo"),
      servico: distintos("servico"),
      cliente: distintos("cliente"),
      responsavel: distintos("responsavel"),
      prioridade: PRIORIDADES.map((p) => ROTULO_PRIORIDADE[p]),
    });
  } catch (error) {
    falha(res, error, "opcoes");
  }
});

analisesKyriaChamadosRouter.get("/abertura", async (req, res) => {
  try {
    res.json(abertura(await carregarChamados(escopoDe(req)), lerFiltros(req.query), hojeDia()));
  } catch (error) {
    falha(res, error, "abertura");
  }
});

/** Histórico dos chamados que podem ser nativos do Kyria (abertos de NATIVOS_DESDE em diante). */
async function historicosDosNativos(chamados: Chamado[]) {
  const candidatos = chamados.filter((c) => c.abertoDia >= NATIVOS_DESDE);
  const historicos = await carregarHistoricos(candidatos.map((c) => c.id));
  return { candidatos, historicos };
}

analisesKyriaChamadosRouter.get("/backlog", async (req, res) => {
  try {
    const chamados = await carregarChamados(escopoDe(req));
    const [{ candidatos, historicos }, catalogo] = await Promise.all([historicosDosNativos(chamados), carregarCatalogoStatus()]);
    const resumos = new Map<string, ResumoHistorico>();
    for (const c of candidatos) {
      const h = historicos.get(c.id);
      if (h?.nativo) resumos.set(c.id, resumirHistorico(c.abertoEm, h, catalogo));
    }
    res.json(backlog(chamados, lerFiltros(req.query), hojeDia(), resumos));
  } catch (error) {
    falha(res, error, "backlog");
  }
});

/** SLA de cada chamado nativo do escopo + quantos ficaram de fora (sem histórico lido, sem regra de SLA na vigência). Base do /sla e da lista de alerta. */
async function itensDeSla(req: Request, f: FiltrosChamados, hoje: string) {
  const chamados = await carregarChamados(escopoDe(req));
  const [{ candidatos, historicos }, catalogo, regras] = await Promise.all([historicosDosNativos(chamados), carregarCatalogoStatus(), carregarRegrasSla()]);
  const anoAtual = Number(hoje.slice(0, 4));
  const feriados = await carregarFeriados(Array.from({ length: anoAtual - 2025 }, (_, i) => 2026 + i));

  const agora = new Date();
  const itens: ChamadoComSla[] = [];
  let semHistorico = 0;
  let semRegra = 0;
  const meses = new Set(mesesEfetivos(f, hoje));
  const noPeriodo = (c: Chamado) => passaDimensoes(c, f) && periodoDe(c.abertoDia, f.ano, meses) === "atual";
  for (const c of candidatos) {
    const h = historicos.get(c.id);
    if (!h) {
      if (noPeriodo(c)) semHistorico++;
      continue;
    }
    if (!h.nativo) continue;
    const regra = regraVigente(regras, c.abertoDia);
    if (!regra) {
      if (noPeriodo(c)) semRegra++;
      continue;
    }
    itens.push({ c, sla: calcularSla(c, h, regra, catalogo, feriados, agora) });
  }
  return { itens, semHistorico, semRegra, regras };
}

analisesKyriaChamadosRouter.get("/sla", async (req, res) => {
  try {
    const f = lerFiltros(req.query);
    const hoje = hojeDia();
    const dimensao = (DIMENSOES_SLA as readonly string[]).includes(String(req.query.dimensao)) ? (req.query.dimensao as DimensaoSla) : "modulo";
    const { itens, semHistorico, semRegra, regras } = await itensDeSla(req, f, hoje);
    res.json({ ...indicadoresSla(itens, f, hoje, dimensao, regraVigente(regras, hoje)), cobertura: { semHistorico, semRegra } });
  } catch (error) {
    falha(res, error, "sla");
  }
});

analisesKyriaChamadosRouter.get("/esforco", async (req, res) => {
  try {
    const f = lerFiltros(req.query);
    const [chamados, horas] = await Promise.all([carregarChamados(escopoDe(req)), carregarHoras(f.ano)]);
    res.json(esforco(chamados, horas, f, hojeDia()));
  } catch (error) {
    falha(res, error, "esforco");
  }
});

// Clientes: lista do kit (filtro e ordem por coluna, rodapé, CSV, Excel, impressão e PDF) sobre as linhas já calculadas.
registrarListaConsultavel(
  analisesKyriaChamadosRouter,
  "/clientes",
  async (req) => {
    const f = lerFiltros(req.query);
    const [chamados, horas] = await Promise.all([carregarChamados(escopoDe(req)), carregarHoras(f.ano)]);
    const linhas = clientes(chamados, horas, f, hojeDia());
    return {
      interna: Prisma.sql`SELECT * FROM jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb)
        AS t(cliente text, chamados int, "anoAnterior" int, variacao float8, "emAberto" int, minutos float8)`,
      colunas: [
        col.texto("cliente", { obrigatoria: true }),
        col.inteiro("chamados"),
        col.inteiro("anoAnterior"),
        col.decimal("variacao"),
        col.inteiro("emAberto"),
        col.decimal("minutos", { formato: "horasMinutos" }),
      ],
      totais: ["chamados", "anoAnterior", "emAberto", "minutos"],
      ordemPadrao: Prisma.sql`x."chamados" DESC, x."emAberto" DESC, x."cliente" ASC`,
      pageSizePadrao: 25,
    };
  },
  "analises-kyria-clientes"
);

// Memória curta das linhas calculadas: o kit chama a consulta várias vezes por tela (lista, resumo, valores, catálogo, exportação) e o SLA refaz
// histórico e dias úteis de cada chamado. Chave: usuário + filtros do topo; vale 30 segundos.
const VALIDADE_LINHAS_MS = 30_000;
const linhasEmMemoria = new Map<string, { ate: number; linhas: Promise<unknown[]> }>();
export function limparMemoriaDasListas() {
  linhasEmMemoria.clear();
}
function linhasComMemoria<T>(req: Request, lista: string, f: FiltrosChamados, calcular: () => Promise<T[]>): Promise<T[]> {
  const agora = Date.now();
  for (const [k, v] of linhasEmMemoria) if (v.ate <= agora) linhasEmMemoria.delete(k);
  const chave = JSON.stringify([lista, (req as AuthenticatedRequest).user!.userId, f]);
  const guardado = linhasEmMemoria.get(chave);
  if (guardado) return guardado.linhas as Promise<T[]>;
  const linhas = calcular();
  linhasEmMemoria.set(chave, { ate: agora + VALIDADE_LINHAS_MS, linhas });
  // Falha não fica guardada: a próxima chamada tenta de novo.
  linhas.catch(() => linhasEmMemoria.delete(chave));
  return linhas;
}

// As mesmas junções para as duas listas: o chamado do Kyria e as tabelas que ele aponta ("Mais campos (tabela e relacionadas)").
const JUNCOES_CHAMADO = Prisma.sql`JOIN kyria_tickets t ON t.id = j.id
  JOIN kyria_ticket_statuses st ON st.key = t.status_key
  LEFT JOIN kyria_customers cu ON cu.id = t.customer_id
  LEFT JOIN kyria_teams tm ON tm.id = t.team_id
  LEFT JOIN kyria_members m ON m.id = t.responsible_user_id`;

// Backlog: "mais antigos em aberto" (até 20). O recorte Top N e os filtros do topo são do TypeScript; filtro, ordem e campos por coluna são do kit.
registrarListaConsultavel(
  analisesKyriaChamadosRouter,
  "/backlog/antigos",
  async (req) => {
    const f = lerFiltros(req.query);
    const hoje = hojeDia();
    const linhas = await linhasComMemoria(req, "antigos", f, async () => chamadosMaisAntigos(await carregarChamados(escopoDe(req)), f, hoje));
    const extras = extrasDaConsulta(FONTES_CHAMADOS_KYRIA, req.query as Record<string, unknown>);
    return {
      fontes: FONTES_CHAMADOS_KYRIA,
      interna: Prisma.sql`SELECT j.id, j.chamado, j.titulo, j."time", j.modulo, j.processo, j.servico, j.situacao, j.prioridade, j.cliente, j.responsavel,
          j."idadeDias"${extras.selecao}
        FROM jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb)
          AS j(id text, chamado text, titulo text, "time" text, modulo text, processo text, servico text, situacao text, prioridade text, cliente text,
               responsavel text, "idadeDias" int)
        ${JUNCOES_CHAMADO}`,
      colunas: [
        col.texto("chamado", { obrigatoria: true }),
        col.texto("titulo", { obrigatoria: true, semValores: true }),
        col.texto("time"),
        col.texto("modulo"),
        col.texto("processo"),
        col.texto("servico"),
        col.texto("situacao"),
        col.texto("prioridade"),
        col.texto("cliente"),
        col.texto("responsavel"),
        col.inteiro("idadeDias"),
        ...extras.colunas,
      ],
      ordemPadrao: Prisma.sql`x."idadeDias" DESC, x."chamado" ASC`,
      pageSizePadrao: 20,
    };
  },
  "analises-kyria-backlog-antigos"
);

// SLA: abertos estourados e em risco (até 40), do mais consumido do prazo para o menos.
registrarListaConsultavel(
  analisesKyriaChamadosRouter,
  "/sla/alerta",
  async (req) => {
    const f = lerFiltros(req.query);
    const hoje = hojeDia();
    const linhas = await linhasComMemoria(req, "alerta", f, async () => alertaSla((await itensDeSla(req, f, hoje)).itens, f));
    const extras = extrasDaConsulta(FONTES_CHAMADOS_KYRIA, req.query as Record<string, unknown>);
    return {
      fontes: FONTES_CHAMADOS_KYRIA,
      interna: Prisma.sql`SELECT j.id, j.chamado, j.titulo, j.prioridade, j.mede, j.modulo, j.cliente, j.responsavel, j."horasUteis", j."prazoHoras", j.situacao${extras.selecao}
        FROM jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb)
          AS j(id text, chamado text, titulo text, prioridade text, mede text, modulo text, cliente text, responsavel text,
               "horasUteis" float8, "prazoHoras" float8, situacao text)
        ${JUNCOES_CHAMADO}`,
      colunas: [
        col.texto("chamado", { obrigatoria: true }),
        col.texto("titulo", { obrigatoria: true, semValores: true }),
        col.texto("prioridade"),
        col.texto("mede"),
        col.texto("modulo"),
        col.texto("cliente"),
        col.texto("responsavel"),
        col.decimal("horasUteis"),
        col.decimal("prazoHoras"),
        col.texto("situacao", { obrigatoria: true }),
        ...extras.colunas,
      ],
      ordemPadrao: Prisma.sql`x."horasUteis" / NULLIF(x."prazoHoras", 0) DESC NULLS LAST, x."chamado" ASC`,
      pageSizePadrao: 40,
    };
  },
  "analises-kyria-sla-alerta"
);
