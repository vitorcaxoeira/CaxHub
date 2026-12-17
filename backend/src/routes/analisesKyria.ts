import { NextFunction, Request, Response, Router } from "express";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest, requireAuth } from "../auth/middleware";
import { escopoDoUsuario, escopoSql } from "../domain/bonificacaoAcesso";
import { bancoDoMesSql, filtroKyriaNoMesSql, filtroPontoTrabalhadoSql } from "../domain/bonificacaoHoras";
import { TIPCOL_CLT, minutosApontadosPjSql } from "../domain/analiseTempos";
import { categoriaNaoIgnoradaSql } from "../domain/hcmCategoriasIgnoradas";
import { competenciaDe } from "../domain/descontos";
import { hojeBrasil } from "../domain/descontosDados";
import { horasKyriaPorTime, isoDia } from "../domain/bonificacaoDados";
import { casoSql, col, registrarListaConsultavel } from "./listaConsultavel";
import { DEPEXE_LABELS } from "../domain/propostasDominio";
import { analisesKyriaChamadosRouter } from "./analisesKyriaChamados";

// Análises Kyria (02/12/2026) › Análise de Tempos: uma linha por consultor ligado ao Kyria (kyria_members → consultores), com as horas apontadas
// no mês (CLT: ponto + extras do banco; PJ: horas do CaxHub), as horas no Kyria, o ocioso e o %. Mesmo acesso da Gestão de Bonificação
// (domain/bonificacaoAcesso.ts): admin e administrativo veem todos, gestor de área o time, consultor só a si. Regras em domain/analiseTempos.ts.
// Lista do kit (filtro e ordem por coluna, rodapé, CSV, Excel, impressão e PDF). Os comprovantes são os da lista Horas Kyria x Trabalhadas.

export const analisesKyriaRouter = Router();
analisesKyriaRouter.use(requireAuth);

// Quem não tem nada a ver com o módulo (nem administra, nem gerencia time, nem é consultor) leva 403.
analisesKyriaRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const r = req as AuthenticatedRequest;
    const escopo = await escopoDoUsuario(r.user!.userId, r.user!.role as string);
    if (!escopo) {
      res.status(404).json({ error: "Usuário não encontrado" });
      return;
    }
    if (!(escopo.administra || escopo.ehGestor || escopo.proprio)) {
      res.status(403).json({ error: "Sem acesso às Análises Kyria" });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
});

// Indicadores de Chamados (16/12/2026): recorte próprio, mais estreito que o das outras Análises Kyria (só admin, administrativo e gestor).
analisesKyriaRouter.use("/chamados", analisesKyriaChamadosRouter);

const qTexto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const qInteiro = (v: unknown) => (typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : null);

/** "AAAA-MM" → dia 1 do mês (UTC); qualquer outra coisa fica de fora. */
function competenciaDaQuery(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})$/.exec(v);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
}

registrarListaConsultavel(
  analisesKyriaRouter,
  "/tempos",
  async (req) => {
    const r = req as AuthenticatedRequest;
    const escopo = await escopoDoUsuario(r.user!.userId, r.user!.role as string);
    if (!escopo) throw new Error("Usuário não encontrado");
    const q = req.query;
    // Sem competência, o mês anterior ao de hoje (o fechamento normal é do mês que acabou), igual à Horas Kyria x Trabalhadas.
    const competencia = competenciaDaQuery(qTexto(q.competencia)) ?? competenciaDe(new Date(Date.UTC(hojeBrasil().getUTCFullYear(), hojeBrasil().getUTCMonth() - 1, 1)));
    const ini = isoDia(competencia);
    const fim = isoDia(new Date(Date.UTC(competencia.getUTCFullYear(), competencia.getUTCMonth() + 1, 1)));
    const codfor = qInteiro(q.codfor);
    const vinculoTexto = qTexto(q.vinculo);
    const vinculo = vinculoTexto === "CLT" || vinculoTexto === "PJ" ? vinculoTexto : null;
    const NO_MES_KYRIA = filtroKyriaNoMesSql(ini, fim);
    // "sim" (padrão): só quem tem atendente no Kyria (kyria_members.codusu, o mesmo vínculo da tela de Vínculo de Consultores). "nao": o contrário.
    const atendenteKyria = qTexto(q.atendenteKyria) === "nao" ? "nao" : "sim";
    const DEPEXES = Object.keys(DEPEXE_LABELS).map(Number);

    return {
      interna: Prisma.sql`
        SELECT c.codemp, c.codfor, c.codusu, COALESCE(c.nomcom, c.nomfor, 'Fornecedor ' || c.codfor) AS consultor,
               CASE WHEN c.conhab = 1 THEN 'Sim' ELSE 'Não' END AS "contaHabilitada",
               CASE WHEN c.depexe IS NULL THEN '—' ELSE ${casoSql(Prisma.sql`c.depexe`, DEPEXES, (v) => DEPEXE_LABELS[v], Prisma.sql`('Depto. ' || c.depexe::text)`)} END AS departamento,
               CASE WHEN hc.tipcol = ${TIPCOL_CLT} THEN 'CLT' ELSE 'PJ' END AS vinculo,
               CASE WHEN hc.tipcol = ${TIPCOL_CLT} THEN pt.minutos END AS "minutosPonto",
               CASE WHEN hc.tipcol = ${TIPCOL_CLT} THEN bh.creditos END AS "saldoBanco",
               CASE WHEN hc.tipcol = ${TIPCOL_CLT} THEN COALESCE(bh.creditos, 0) END AS "minutosExtras",
               ap.minutos AS "minutosApontados",
               ky.minutos AS "minutosKyria",
               CASE WHEN ap.minutos > 0 THEN round((ap.minutos - ky.minutos)::numeric, 2)::float8 END AS "minutosOcioso",
               CASE WHEN ap.minutos > 0 THEN round((ky.minutos * 100 / ap.minutos)::numeric, 4)::float8 END AS percentual,
               CASE WHEN hc.tipcol = ${TIPCOL_CLT} AND COALESCE(pt.minutos, 0) = 0 THEN 'Sem horas trabalhadas no ponto neste mês'
                    WHEN hc.tipcol IS DISTINCT FROM ${TIPCOL_CLT} AND ap.minutos = 0 THEN 'Sem horas apontadas no CaxHub neste mês' END AS motivo
        FROM consultores c
        LEFT JOIN consultor_vinculos v ON v.codemp = c.codemp AND v.codusu = c.codusu
        LEFT JOIN hcm_colaboradores hc ON hc.numemp = v.hcm_numemp AND hc.tipcol = v.hcm_tipcol AND hc.numcad = v.hcm_numcad
          AND ${categoriaNaoIgnoradaSql("hc")}
        LEFT JOIN LATERAL (
          SELECT COALESCE(sum(sp.qtdhor), 0)::float8 AS minutos FROM hcm_situacao_ponto sp JOIN hcm_situacoes st ON st.codsit = sp.codsit
          WHERE v.hcm_numcad IS NOT NULL AND ${filtroPontoTrabalhadoSql(Prisma.sql`v.hcm_numemp`, Prisma.sql`v.hcm_tipcol`, Prisma.sql`v.hcm_numcad`, ini, fim)}
        ) pt ON TRUE
        LEFT JOIN LATERAL (${bancoDoMesSql(Prisma.sql`v.hcm_numemp`, Prisma.sql`v.hcm_tipcol`, Prisma.sql`v.hcm_numcad`, ini, fim)}) bh ON TRUE
        LEFT JOIN LATERAL (
          SELECT COALESCE(sum(en.minutes), 0)::float8 AS minutos FROM kyria_time_entries en JOIN kyria_members m ON m.id = en.user_id
          WHERE m.codusu = c.codusu AND ${NO_MES_KYRIA}
        ) ky ON TRUE
        LEFT JOIN LATERAL (SELECT ${minutosApontadosPjSql(Prisma.sql`c.codemp`, Prisma.sql`c.codfor`, ini, fim)} AS minutos) pj ON TRUE
        CROSS JOIN LATERAL (
          SELECT (CASE WHEN hc.tipcol = ${TIPCOL_CLT} THEN COALESCE(pt.minutos, 0) + COALESCE(bh.creditos, 0) ELSE COALESCE(pj.minutos, 0) END)::float8 AS minutos
        ) ap
        WHERE c.removido_em_senior IS NULL
          AND ${atendenteKyria === "sim" ? Prisma.sql`EXISTS (SELECT 1 FROM kyria_members km WHERE km.codusu = c.codusu)` : Prisma.sql`NOT EXISTS (SELECT 1 FROM kyria_members km WHERE km.codusu = c.codusu)`}
          AND ${escopoSql(escopo, Prisma.sql`c.codfor`)}
          AND (${codfor}::int IS NULL OR c.codfor = ${codfor}::int)
          AND (${vinculo}::text IS NULL OR (CASE WHEN hc.tipcol = ${TIPCOL_CLT} THEN 'CLT' ELSE 'PJ' END) = ${vinculo}::text)`,
      colunas: [
        col.inteiro("codfor", { obrigatoria: true }),
        col.texto("consultor", { obrigatoria: true }),
        col.texto("vinculo"),
        col.texto("contaHabilitada"),
        col.texto("departamento"),
        col.decimal("minutosPonto", { formato: "horasMinutos" }),
        col.decimal("saldoBanco", { formato: "horasMinutos" }),
        col.decimal("minutosExtras", { formato: "horasMinutos" }),
        col.decimal("minutosApontados", { formato: "horasMinutos" }),
        col.decimal("minutosKyria", { formato: "horasMinutos" }),
        col.decimal("minutosOcioso", { formato: "horasMinutos" }),
        col.decimal("percentual"),
        col.texto("motivo"),
        col.inteiro("codemp"),
        col.inteiro("codusu"),
      ],
      totais: ["minutosPonto", "minutosExtras", "minutosApontados", "minutosKyria", "minutosOcioso"],
      ordemPadrao: Prisma.sql`x."consultor" ASC`,
      pageSizePadrao: 25,
      // Detalhe por time do chamado e, dentro do time, por área (mesma leitura da Horas Kyria x Trabalhadas).
      decorar: async (linhas) => {
        const porTime = await horasKyriaPorTime(
          linhas.map((l) => l.codusu),
          ini,
          fim
        );
        return linhas.map((l) => ({ ...l, porTime: porTime.get(l.codusu as number) ?? [] }));
      },
      // Impressão/PDF: os times saem sob o consultor quando a tela os tinha abertos (`detalhe` = "codemp-codfor" das linhas abertas).
      detalheImpressao: async (linhas, req) => {
        const chave = (l: Record<string, unknown>) => `${l.codemp}-${l.codfor}`;
        const abertas = new Set(qTexto(req.query.detalhe).split(",").filter(Boolean));
        if (abertas.size === 0) return linhas.map(() => null);
        const porTime = await horasKyriaPorTime(
          linhas.filter((l) => abertas.has(chave(l))).map((l) => l.codusu),
          ini,
          fim
        );
        return linhas.map((l) => {
          if (!abertas.has(chave(l))) return null;
          const total = typeof l.minutosKyria === "number" ? l.minutosKyria : 0;
          const parte = (minutos: number) => (total > 0 ? Math.round((minutos * 10000) / total) / 100 : null);
          return (porTime.get(l.codusu as number) ?? []).flatMap((t) => [
            { consultor: t.time, minutosKyria: t.minutos, percentual: parte(t.minutos) },
            ...t.porArea.map((a) => ({ consultor: `    › ${a.area}`, minutosKyria: a.minutos, percentual: parte(a.minutos) })),
          ]);
        });
      },
    };
  },
  "analises-kyria-tempos"
);
