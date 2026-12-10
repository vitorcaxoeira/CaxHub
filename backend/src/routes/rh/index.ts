import { NextFunction, Router, Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest, requireAuth } from "../../auth/middleware";
import { prisma } from "../../db/prisma";
import { podeAcessarRh } from "../../domain/rh/acesso";
import {
  DOMINIO_CATEGORIA,
  categoriaNaoIgnoradaSql,
  contagemPorCategoria,
  contarCategoriasIgnoradas,
  lerCategorias,
  listarCategoriasIgnoradas,
  montarCategorias,
  salvarCategoriasIgnoradas,
} from "../../domain/hcmCategoriasIgnoradas";
import { getFieldDomainValues } from "../../soap/metadata";
import { comCache } from "../../soap/metadataCache";
import { FiltroRh, lerFiltro, lerMes, lerPessoa, veIndividual } from "../../domain/rh/filtros";
import { TIPO_COLABORADOR } from "../../domain/rh/dominios";
import { detalheQuadro, INDICADORES_QUADRO, quadro } from "../../domain/rh/quadro";
import { PedidoDeDetalhe, PedidoInvalido } from "../../domain/rh/comum";
import { detalheFolha, folha, INDICADORES_FOLHA } from "../../domain/rh/folha";
import { detalheRescisoes, INDICADORES_RESCISOES, rescisoes } from "../../domain/rh/rescisoes";
import { detalheReajustes, INDICADORES_REAJUSTES, reajustes } from "../../domain/rh/reajustes";
import { detalheIndicadorTurnover, detalheTurnover, INDICADORES_TURNOVER, turnover } from "../../domain/rh/turnover";
import { absenteismo, detalheAbsenteismo, detalheIndicadorAbsenteismo, INDICADORES_ABSENTEISMO } from "../../domain/rh/absenteismo";
import { detalhePonto, INDICADORES_PONTO, ponto } from "../../domain/rh/ponto";
import { detalheJornada, INDICADORES_JORNADA, jornada } from "../../domain/rh/jornada";
import { detalheFerias, ferias, INDICADORES_FERIAS } from "../../domain/rh/ferias";
import { detalheDre, dre, INDICADORES_DRE } from "../../domain/rh/dre";
import { ComplementoInvalido, detalheRecrutamento, INDICADORES_RECRUTAMENTO, recrutamento, salvarComplemento } from "../../domain/rh/recrutamento";
import { detalheTreinamento, INDICADORES_TREINAMENTO, treinamento } from "../../domain/rh/treinamento";

// Módulo RH (Senior HCM): todas as telas leem do espelho local (hcm_*), nunca do Senior ao vivo (a configuração só consulta o DICIONÁRIO
// do HCM, para os nomes das categorias eSocial).
// Acessam o admin e o gestor do departamento 11 (DHO) (dado sensível: folha, salário individual, rescisão), e os
// dois veem tudo, inclusive nome e valor individual. Um papel só-agregado, se vier, usa a supressão de grupos
// pequenos de domain/rh/comum.ts.
export const rhRouter = Router();

async function exigirAdminOuGestorDho(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!(await podeAcessarRh(req.user!.userId, req.user!.role))) {
      res.status(403).json({ error: "Sem permissão para acessar este recurso" });
      return;
    }
    next();
  } catch (error) {
    handleError(res, error, "acesso");
  }
}

rhRouter.use(requireAuth, exigirAdminOuGestorDho);

function handleError(res: Response, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[rh:${label}]`, message);
  res.status(500).json({ error: message });
}

// Telas que medem a jornada CLT (ponto, absenteísmo, férias): sem escolha do usuário, só empregados.
// Terceiros e parceiros não têm férias por período aquisitivo e o ponto deles distorce o índice (na
// Soeltech, os "terceiros" têm 67% de ausência por falta lançada sem escala real).
const SO_EMPREGADOS = [1];
// Turnover abre com o recorte da planilha do DHO: parceiros ficam de fora enquanto o usuário não escolher o tipo.
const EMPREGADOS_E_TERCEIROS = [1, 2];

type Calculo = (f: FiltroRh, individual: boolean) => Promise<object>;

function tela(caminho: string, rotulo: string, calcular: Calculo, tipcolPadrao?: number[]) {
  rhRouter.get(caminho, async (req: Request, res: Response) => {
    try {
      const f = lerFiltro(req, tipcolPadrao);
      const individual = veIndividual(req);
      const [dados, categoriasIgnoradas] = await Promise.all([calcular(f, individual), contarCategoriasIgnoradas()]);
      res.json({
        ...dados,
        categoriasIgnoradas,
        acesso: { individual },
        filtro: { ...f, tipcol: f.tipcol ?? null },
      });
    } catch (error) {
      handleError(res, error, rotulo);
    }
  });
}

tela("/quadro", "quadro", quadro);
tela("/folha", "folha", folha);
tela("/rescisoes", "rescisoes", rescisoes);
tela("/reajustes", "reajustes", reajustes);
tela("/turnover", "turnover", turnover, EMPREGADOS_E_TERCEIROS);
tela("/absenteismo", "absenteismo", absenteismo, SO_EMPREGADOS);
tela("/ponto", "ponto", ponto, SO_EMPREGADOS);
tela("/jornada", "jornada", jornada, SO_EMPREGADOS);
tela("/ferias", "ferias", ferias, SO_EMPREGADOS);
tela("/dre", "dre", dre, SO_EMPREGADOS);
// Vagas da Senior X: o tipo de colaborador não se aplica (vaga não tem tipo), só período, empresa e filial.
tela("/recrutamento", "recrutamento", recrutamento);
// Certificações da Universidade Corporativa (Treinamento › Importar): situação de hoje + provas do período, pessoas pelo colaborador ligado.
tela("/treinamento", "treinamento", (f, individual) => treinamento(f, individual));

type CalculoDoDetalhe = (f: FiltroRh, pedido: PedidoDeDetalhe, individual: boolean) => Promise<object>;

/** GET <tela>/detalhe?indicador=...&grupo=...&mes=...: as linhas por trás de um indicador da tela, com o mesmo filtro e o mesmo recorte
 * padrão dela. `indicador` vem de uma lista fechada; `grupo` é o rótulo da barra ou da fatia clicada. Com `semIndicadorSegue`, o pedido
 * sem `indicador` passa para o detalhe próprio da tela registrado no mesmo caminho. */
function detalhe(caminho: string, rotulo: string, indicadores: readonly string[], calcular: CalculoDoDetalhe, tipcolPadrao?: number[], semIndicadorSegue = false) {
  rhRouter.get(caminho, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const f = lerFiltro(req, tipcolPadrao);
      const { indicador, grupo } = req.query;
      if (indicador === undefined && semIndicadorSegue) {
        next();
        return;
      }
      if (typeof indicador !== "string" || !indicadores.includes(indicador)) {
        res.status(400).json({ error: "Indicador desconhecido" });
        return;
      }
      if (grupo !== undefined && (typeof grupo !== "string" || !grupo || grupo.length > 200)) {
        res.status(400).json({ error: "Grupo inválido" });
        return;
      }
      if (req.query.mes !== undefined && !lerMes(req.query.mes, f)) {
        res.status(400).json({ error: "Informe um mês do período (AAAA-MM)" });
        return;
      }
      const pedido: PedidoDeDetalhe = { indicador, grupo: grupo as string | undefined, mes: lerMes(req.query.mes, f) ?? undefined };
      const individual = veIndividual(req);
      const [dados, categoriasIgnoradas] = await Promise.all([calcular(f, pedido, individual), contarCategoriasIgnoradas()]);
      res.json({ ...dados, categoriasIgnoradas, acesso: { individual }, filtro: { ...f, tipcol: f.tipcol ?? null } });
    } catch (error) {
      if (error instanceof PedidoInvalido) {
        res.status(400).json({ error: error.message });
        return;
      }
      handleError(res, error, rotulo);
    }
  });
}

detalhe("/quadro/detalhe", "quadro-detalhe", INDICADORES_QUADRO, detalheQuadro);
detalhe("/folha/detalhe", "folha-detalhe", INDICADORES_FOLHA, detalheFolha);
detalhe("/rescisoes/detalhe", "rescisoes-detalhe", INDICADORES_RESCISOES, detalheRescisoes);
detalhe("/reajustes/detalhe", "reajustes-detalhe", INDICADORES_REAJUSTES, detalheReajustes);
detalhe("/turnover/detalhe", "turnover-detalhe", INDICADORES_TURNOVER, detalheIndicadorTurnover, EMPREGADOS_E_TERCEIROS, true);
detalhe("/absenteismo/detalhe", "absenteismo-detalhe", INDICADORES_ABSENTEISMO, detalheIndicadorAbsenteismo, SO_EMPREGADOS, true);
detalhe("/ponto/detalhe", "ponto-detalhe", INDICADORES_PONTO, detalhePonto, SO_EMPREGADOS);
detalhe("/jornada/detalhe", "jornada-detalhe", INDICADORES_JORNADA, detalheJornada, SO_EMPREGADOS);
detalhe("/ferias/detalhe", "ferias-detalhe", INDICADORES_FERIAS, detalheFerias, SO_EMPREGADOS);
detalhe("/dre/detalhe", "dre-detalhe", INDICADORES_DRE, detalheDre, SO_EMPREGADOS);
detalhe("/recrutamento/detalhe", "recrutamento-detalhe", INDICADORES_RECRUTAMENTO, detalheRecrutamento);
detalhe("/treinamento/detalhe", "treinamento-detalhe", INDICADORES_TREINAMENTO, (f, p, individual) => detalheTreinamento(f, p, individual));

// GET /absenteismo/detalhe?pessoa=numemp:tipcol:numcad: os dias de ausência de uma pessoa do ranking, com o mesmo filtro da tela.
rhRouter.get("/absenteismo/detalhe", async (req: Request, res: Response) => {
  try {
    const individual = veIndividual(req);
    if (!individual) {
      res.status(403).json({ error: "O detalhe nominal de ausências fica com o papel RH" });
      return;
    }
    const pessoa = lerPessoa(req.query.pessoa);
    if (!pessoa) {
      res.status(400).json({ error: "Informe a pessoa (numemp:tipcol:numcad)" });
      return;
    }
    const f = lerFiltro(req, SO_EMPREGADOS);
    res.json({
      ...(await detalheAbsenteismo(f, pessoa)),
      categoriasIgnoradas: await contarCategoriasIgnoradas(),
      acesso: { individual },
      filtro: { ...f, tipcol: f.tipcol ?? null },
    });
  } catch (error) {
    handleError(res, error, "absenteismo-detalhe");
  }
});

// GET /turnover/detalhe?nomeLocal=...&mes=AAAA-MM: as pessoas e os números de uma célula de "Turnover por local". O parâmetro não se chama
// `local` porque o filtro da tela vai na mesma query e já usa esse nome.
rhRouter.get("/turnover/detalhe", async (req: Request, res: Response) => {
  try {
    const individual = veIndividual(req);
    if (!individual) {
      res.status(403).json({ error: "O detalhe nominal do turnover fica com o papel RH" });
      return;
    }
    const f = lerFiltro(req, EMPREGADOS_E_TERCEIROS);
    const { nomeLocal } = req.query;
    const mes = lerMes(req.query.mes, f);
    if (typeof nomeLocal !== "string" || !nomeLocal || !mes) {
      res.status(400).json({ error: "Informe o local e um mês do período (AAAA-MM)" });
      return;
    }
    res.json({
      ...(await detalheTurnover(f, nomeLocal, mes)),
      categoriasIgnoradas: await contarCategoriasIgnoradas(),
      acesso: { individual },
      filtro: { ...f, tipcol: f.tipcol ?? null },
    });
  } catch (error) {
    handleError(res, error, "turnover-detalhe");
  }
});

// Pessoas › Configurações: categorias eSocial ignoradas nos dashboards do HCM. As opções vêm do dicionário (metadado, 12 h em cache) e as
// contagens do espelho, com todos os colaboradores.
rhRouter.get("/configuracao/categorias-esocial", async (_req, res) => {
  try {
    const [dominio, contagens, marcadas] = await Promise.all([
      comCache(`dominio:hcm:${DOMINIO_CATEGORIA}`, () => getFieldDomainValues(DOMINIO_CATEGORIA, "hcm")),
      contagemPorCategoria(),
      listarCategoriasIgnoradas(),
    ]);
    res.json(montarCategorias(dominio, contagens, marcadas));
  } catch (error) {
    handleError(res, error, "categorias-esocial");
  }
});

rhRouter.put("/configuracao/categorias-esocial", async (req: AuthenticatedRequest, res) => {
  try {
    const categorias = lerCategorias(req.body?.ignoradas);
    if (!categorias) {
      res.status(400).json({ error: "Informe ignoradas: lista com os códigos das categorias" });
      return;
    }
    await salvarCategoriasIgnoradas(categorias, req.user!.userId);
    res.json({ ok: true });
  } catch (error) {
    handleError(res, error, "categorias-esocial-salvar");
  }
});

// PUT /recrutamento/vagas/:id/complemento: o que a Senior X não guarda (propostas, indicação, vaga interna, admitido), preenchido pelo DHO.
rhRouter.put("/recrutamento/vagas/:id/complemento", async (req: AuthenticatedRequest, res) => {
  try {
    const r = await salvarComplemento(String(req.params.id), req.body, req.user!.userId);
    if (!r) {
      res.status(404).json({ error: "Vaga não encontrada" });
      return;
    }
    res.json(r);
  } catch (error) {
    if (error instanceof ComplementoInvalido) {
      res.status(400).json({ error: error.message });
      return;
    }
    handleError(res, error, "recrutamento-complemento");
  }
});

// GET /filtros: opções do filtro único + até onde os dados vão. Centros de custo, locais e cargos
// aparecem só se há (ou houve) colaborador neles.
rhRouter.get("/filtros", async (_req, res) => {
  try {
    const contado = categoriaNaoIgnoradaSql("c");
    const [empresas, filiais, centros, locais, cargos, situacoes, limites, sync] = await Promise.all([
      prisma.$queryRaw<{ valor: number; rotulo: string }[]>(Prisma.sql`
        SELECT e.numemp AS valor, COALESCE(NULLIF(btrim(e.apeemp), ''), btrim(e.nomemp)) AS rotulo FROM hcm_empresas e ORDER BY 2`),
      prisma.$queryRaw<{ valor: number; empresa: number; rotulo: string }[]>(Prisma.sql`
        SELECT fl.codfil AS valor, fl.numemp AS empresa, COALESCE(NULLIF(btrim(fl.nomfil), ''), btrim(fl.razsoc)) AS rotulo FROM hcm_filiais fl ORDER BY 3`),
      prisma.$queryRaw<{ valor: string; empresa: number; rotulo: string }[]>(Prisma.sql`
        SELECT cc.codccu AS valor, cc.numemp AS empresa, COALESCE(NULLIF(btrim(cc.nomccu), ''), cc.codccu) AS rotulo
        FROM hcm_centros_custo cc WHERE EXISTS (SELECT 1 FROM hcm_colaboradores c WHERE c.removido_em_senior IS NULL AND ${contado} AND c.numemp = cc.numemp AND c.codccu = cc.codccu) ORDER BY 3`),
      prisma.$queryRaw<{ valor: number; rotulo: string }[]>(Prisma.sql`
        SELECT l.numloc AS valor, COALESCE(NULLIF(btrim(l.nomloc), ''), l.numloc::text) AS rotulo
        FROM hcm_locais l WHERE EXISTS (SELECT 1 FROM hcm_colaboradores c WHERE c.removido_em_senior IS NULL AND ${contado} AND c.taborg = l.taborg AND c.numloc = l.numloc) ORDER BY 2`),
      prisma.$queryRaw<{ valor: string; rotulo: string }[]>(Prisma.sql`
        SELECT (ca.estcar::text || ':' || ca.codcar) AS valor, COALESCE(NULLIF(btrim(ca.titred), ''), ca.codcar) AS rotulo
        FROM hcm_cargos ca WHERE EXISTS (SELECT 1 FROM hcm_colaboradores c WHERE c.removido_em_senior IS NULL AND ${contado} AND c.estcar = ca.estcar AND c.codcar = ca.codcar) ORDER BY 2`),
      prisma.$queryRaw<{ valor: number; rotulo: string }[]>(Prisma.sql`
        SELECT DISTINCT c.sitafa AS valor, COALESCE(NULLIF(btrim(s.dessit), ''), c.sitafa::text) AS rotulo
        FROM hcm_colaboradores c LEFT JOIN hcm_situacoes s ON s.codsit = c.sitafa
        WHERE c.removido_em_senior IS NULL AND ${contado} AND c.sitafa IS NOT NULL ORDER BY 1`),
      prisma.$queryRaw<{ primeira_admissao: Date | null; ultima_apuracao: Date | null; ultima_competencia: Date | null }[]>(Prisma.sql`
        SELECT (SELECT min(c.datadm) FROM hcm_colaboradores c WHERE c.removido_em_senior IS NULL AND ${contado}) AS primeira_admissao,
               (SELECT max(ap.datapu) FROM hcm_apuracao_ponto ap WHERE ap.removido_em_senior IS NULL) AS ultima_apuracao,
               (SELECT max(cal.perref) FROM hcm_calculos_folha cal WHERE cal.removido_em_senior IS NULL AND cal.sitcal IN ('T', 'P')) AS ultima_competencia`),
      prisma.$queryRaw<{ ultima: Date | null }[]>(Prisma.sql`
        SELECT max("runAt") AS ultima FROM "SyncLog" WHERE "jobName" LIKE 'hcm-%' AND status = 'success'`),
    ]);
    res.json({
      empresas,
      filiais,
      centrosDeCusto: centros,
      locais,
      cargos,
      situacoes,
      tiposDeColaborador: Object.entries(TIPO_COLABORADOR).map(([valor, rotulo]) => ({ valor: Number(valor), rotulo })),
      dados: {
        primeiraAdmissao: limites[0]?.primeira_admissao ?? null,
        ultimaApuracaoDePonto: limites[0]?.ultima_apuracao ?? null,
        ultimaCompetenciaDeFolha: limites[0]?.ultima_competencia ?? null,
        ultimaSincronizacao: sync[0]?.ultima ?? null,
      },
    });
  } catch (error) {
    handleError(res, error, "filtros");
  }
});
