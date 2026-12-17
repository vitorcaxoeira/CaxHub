import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { hojeBrasil } from "../domain/descontosDados";
import {
  abertura,
  backlog,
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
import { calcularSla, indicadoresSla, regraVigente, resumirHistorico, DIMENSOES_SLA, type ChamadoComSla, type DimensaoSla } from "../domain/slaKyria";
import { NATIVOS_DESDE } from "../kyria/leituraPorChamado";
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

analisesKyriaChamadosRouter.get("/sla", async (req, res) => {
  try {
    const f = lerFiltros(req.query);
    const hoje = hojeDia();
    const dimensao = (DIMENSOES_SLA as readonly string[]).includes(String(req.query.dimensao)) ? (req.query.dimensao as DimensaoSla) : "modulo";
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
