import { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest, requireAuth } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { categoriaNaoIgnoradaSql } from "../domain/hcmCategoriasIgnoradas";
import { podeAcessarRh } from "../domain/rh/acesso";
import { ImportacaoInvalida, importarRelatorio } from "../domain/treinamento/importacao";
import { DIAS_VENCE_EM_BREVE, lerRelatorioSenior, RelatorioInvalido, SITUACAO_CERTIFICACAO_ROTULO, SituacaoCertificacao } from "../domain/treinamento/relatorioSenior";
import { chaveColaborador, lerChaveColaborador } from "../domain/treinamento/vinculo";
import { linhasDoXlsx } from "../domain/treinamento/xlsx";
import { ErroEntradaConsulta } from "../consultas/consultaColunas";
import { col, registrarListaConsultavel } from "./listaConsultavel";
import { custoDoCurso, CursoInvalido, lerCurso, lerParticipante, MODALIDADES } from "../domain/treinamento/cursos";
import { cursosSql, sugerirValorHora } from "../domain/treinamento/cursosDados";
import { hojeIso } from "../domain/eficienciaAcoes";

// Treinamento (menu de topo, 11/12/2026). Fase 1: certificações da Universidade Corporativa Senior (importadas do relatório xlsx pelo DHO),
// catálogo de badges e vínculo aluno ↔ colaborador do HCM. Gerir = admin ou gestor do DHO (mesma regra de Pessoas, domain/rh/acesso.ts).
// Fase 2: cursos e treinamentos com custo (Treinamento › Treinamentos). Fase seguinte (PDI da Senior X com Start/Stop) entra aqui com acesso próprio (o consultor verá o próprio PDI).
// Plano: nota do vault "caxhub-modulo-treinamento".
export const treinamentoRouter = Router();
treinamentoRouter.use(requireAuth);

function handleError(res: Response, error: unknown, label: string) {
  if (error instanceof RelatorioInvalido || error instanceof ImportacaoInvalida || error instanceof CursoInvalido) {
    res.status(400).json({ error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[treinamento:${label}]`, message);
  res.status(500).json({ error: message });
}

const acessos = new WeakMap<Request, Promise<boolean>>();
function gereTreinamento(req: Request): Promise<boolean> {
  let p = acessos.get(req);
  if (!p) {
    const r = req as AuthenticatedRequest;
    p = podeAcessarRh(r.user!.userId, r.user!.role as string);
    acessos.set(req, p);
  }
  return p;
}

async function exigirGestao(req: Request, res: Response, next: NextFunction) {
  try {
    if (!(await gereTreinamento(req))) {
      res.status(403).json({ error: "Sem permissão: a gestão de treinamento é do admin e do gestor do DHO" });
      return;
    }
    next();
  } catch (error) {
    handleError(res, error, "acesso");
  }
}

// GET /meu-acesso: o que o menu mostra.
treinamentoRouter.get("/meu-acesso", async (req, res) => {
  try {
    res.json({ gere: await gereTreinamento(req) });
  } catch (error) {
    handleError(res, error, "meu-acesso");
  }
});

// ─── Certificações (lista do kit) ──────────────────────────────────────────────────────────────────────────────────────────────

/** Situação em SQL, a mesma regra de situacaoDaCertificacao (relatorioSenior.ts): filtro e ordem por coluna precisam dela no banco. */
const situacaoSql = (hoje: Prisma.Sql) => Prisma.sql`CASE
  WHEN c.certificado AND c.equivalencia AND c.validade IS NULL THEN 'equivalencia'
  WHEN c.certificado AND c.validade IS NULL THEN 'vigente'
  WHEN c.certificado AND c.validade < ${hoje} THEN 'vencida'
  WHEN c.certificado AND c.validade - ${hoje} <= ${DIAS_VENCE_EM_BREVE} THEN 'vencendo'
  WHEN c.certificado THEN 'vigente'
  WHEN c.validade IS NOT NULL AND c.validade < ${hoje} THEN 'vencida'
  WHEN ult.situacao ILIKE 'reprovad%' THEN 'reprovada'
  ELSE 'nao_concluida' END`;
const HOJE_BR = Prisma.sql`(now() AT TIME ZONE 'America/Sao_Paulo')::date`;
const rotuloSituacaoSql = (s: Prisma.Sql) =>
  Prisma.sql`CASE ${s} ${Prisma.join(
    Object.entries(SITUACAO_CERTIFICACAO_ROTULO).map(([k, v]) => Prisma.sql`WHEN ${k} THEN ${v}`),
    " "
  )} END`;

/** Consulta-base das certificações (uma linha por aluno × trilha) com a última tentativa e o colaborador vinculado. */
export function certificacoesSql(filtros: Prisma.Sql = Prisma.sql`TRUE`): Prisma.Sql {
  const sit = situacaoSql(HOJE_BR);
  return Prisma.sql`
    SELECT c.id, a.id AS "alunoId", a.nome AS aluno, col.nomfun AS colaborador,
           CASE WHEN a.numcad IS NULL THEN 'Sem vínculo' WHEN col.sitafa = 7 THEN 'Demitido' ELSE 'Ativo' END AS "vinculoSituacao",
           t.id AS "trilhaId", t.nome AS trilha, ${sit} AS "situacaoCodigo", ${rotuloSituacaoSql(sit)} AS situacao,
           c.certificado, c.equivalencia, c.validade, (c.validade - ${HOJE_BR})::int AS "diasParaVencer",
           c.ultima_tentativa_em AS "ultimaTentativaEm", ult.situacao AS "ultimaSituacao", ult.nota::float8 AS "ultimaNota",
           (SELECT count(*)::int FROM treinamento_recursos r JOIN treinamento_tentativas x ON x.recurso_id = r.id WHERE r.certificacao_id = c.id) AS tentativas,
           c.aproveitamento::float8 AS aproveitamento, c.removida_no_relatorio AS "removidaNoRelatorio",
           (SELECT string_agg(DISTINCT b.bloco, ' · ') FROM treinamento_badge_provas bp JOIN treinamento_badges b ON b.id = bp.badge_id WHERE bp.trilha_id = t.id) AS bloco
    FROM treinamento_certificacoes c
    JOIN treinamento_alunos a ON a.id = c.aluno_id
    JOIN treinamento_trilhas t ON t.id = c.trilha_id
    LEFT JOIN hcm_colaboradores col ON col.numemp = a.numemp AND col.tipcol = a.tipcol AND col.numcad = a.numcad
    LEFT JOIN LATERAL (
      SELECT x.situacao, x.nota FROM treinamento_recursos r JOIN treinamento_tentativas x ON x.recurso_id = r.id
      WHERE r.certificacao_id = c.id ORDER BY COALESCE(x.realizada_em, DATE '0001-01-01') DESC, r.ordem DESC, x.ordem DESC LIMIT 1
    ) ult ON TRUE
    WHERE ${filtros}`;
}

const SITUACOES = Object.keys(SITUACAO_CERTIFICACAO_ROTULO) as SituacaoCertificacao[];
const lerLista = (v: unknown): string[] => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);
const lerInteiro = (v: unknown): number | null => (typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : null);

/** Valor do filtro de bloco para as trilhas que não estão em nenhuma prova da matriz de badges (mesmo valor em pages/treinamento/comum.tsx). */
const SEM_BLOCO = "__sem_bloco__";
/** Filtro por bloco da matriz de badges (bloco → badge → prova → trilha), sobre o alias `t` (trilha) de certificacoesSql. */
function filtroBlocoSql(v: unknown): Prisma.Sql {
  const bloco = typeof v === "string" ? v.trim().slice(0, 120) : "";
  if (!bloco) return Prisma.sql`TRUE`;
  if (bloco === SEM_BLOCO) return Prisma.sql`NOT EXISTS (SELECT 1 FROM treinamento_badge_provas bp WHERE bp.trilha_id = t.id)`;
  return Prisma.sql`EXISTS (SELECT 1 FROM treinamento_badge_provas bp JOIN treinamento_badges b ON b.id = bp.badge_id WHERE bp.trilha_id = t.id AND b.bloco = ${bloco})`;
}

registrarListaConsultavel(
  treinamentoRouter,
  "/certificacoes",
  async (req) => {
    if (!(await gereTreinamento(req))) throw new ErroEntradaConsulta("Sem permissão: a gestão de treinamento é do admin e do gestor do DHO", 403);
    const q = req.query;
    const situacoes = lerLista(q.situacao).filter((s): s is SituacaoCertificacao => SITUACOES.includes(s as SituacaoCertificacao));
    const alunoId = lerInteiro(q.alunoId);
    const trilhaId = lerInteiro(q.trilhaId);
    const incluirRemovidas = q.removidas === "1";
    const filtros = Prisma.sql`(${alunoId}::int IS NULL OR a.id = ${alunoId}::int)
      AND (${trilhaId}::int IS NULL OR t.id = ${trilhaId}::int)
      AND (${incluirRemovidas} OR NOT c.removida_no_relatorio)
      AND ${filtroBlocoSql(q.bloco)}`;
    const base = certificacoesSql(filtros);
    return {
      interna: situacoes.length
        ? Prisma.sql`SELECT * FROM (${base}) b WHERE b."situacaoCodigo" IN (${Prisma.join(situacoes)})`
        : base,
      colunas: [
        col.texto("aluno", { obrigatoria: true }),
        col.texto("colaborador"),
        col.texto("vinculoSituacao"),
        col.texto("trilha", { obrigatoria: true }),
        col.texto("bloco"),
        col.texto("situacao"),
        col.data("validade"),
        col.inteiro("diasParaVencer"),
        col.data("ultimaTentativaEm"),
        col.texto("ultimaSituacao"),
        col.decimal("ultimaNota"),
        col.inteiro("tentativas"),
        col.decimal("aproveitamento"),
      ],
      ordemPadrao: Prisma.sql`x."validade" ASC NULLS LAST, x."aluno" ASC, x."trilha" ASC`,
      pageSizePadrao: 50,
    };
  },
  "treinamento-certificacoes"
);

// GET /certificacoes-resumo: contagem por situação para os cartões da tela (mesmos filtros de aluno/trilha/bloco, sem o de situação) e os blocos
// da matriz de badges, na ordem da planilha, para os chips de filtro.
treinamentoRouter.get("/certificacoes-resumo", exigirGestao, async (req, res) => {
  try {
    const alunoId = lerInteiro(req.query.alunoId);
    const trilhaId = lerInteiro(req.query.trilhaId);
    const linhas = await prisma.$queryRaw<{ situacao: string; n: number }[]>(Prisma.sql`
      SELECT b."situacaoCodigo" AS situacao, count(*)::int AS n FROM (${certificacoesSql(Prisma.sql`NOT c.removida_no_relatorio
        AND (${alunoId}::int IS NULL OR a.id = ${alunoId}::int) AND (${trilhaId}::int IS NULL OR t.id = ${trilhaId}::int)
        AND ${filtroBlocoSql(req.query.bloco)}`)}) b GROUP BY 1`);
    const blocos = await prisma.$queryRaw<{ bloco: string }[]>`SELECT bloco FROM treinamento_badges GROUP BY bloco ORDER BY min(id)`;
    const ultima = await prisma.treinamentoImportacao.findFirst({ orderBy: { importadoEm: "desc" }, select: { importadoEm: true, emitidoEm: true, arquivo: true } });
    res.json({ porSituacao: Object.fromEntries(SITUACOES.map((s) => [s, linhas.find((l) => l.situacao === s)?.n ?? 0])), ultimaImportacao: ultima, blocos: blocos.map((b) => b.bloco) });
  } catch (error) {
    handleError(res, error, "certificacoes-resumo");
  }
});

// GET /certificacoes/:id: a trilha do aluno com provas e tentativas (modal).
treinamentoRouter.get("/certificacoes/:id(\\d+)", exigirGestao, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [linha] = await prisma.$queryRaw<Record<string, unknown>[]>(certificacoesSql(Prisma.sql`c.id = ${id}`));
    if (!linha) {
      res.status(404).json({ error: "Certificação não encontrada" });
      return;
    }
    const recursos = await prisma.treinamentoRecurso.findMany({
      where: { certificacaoId: id },
      orderBy: { ordem: "asc" },
      include: { tentativas: { orderBy: { ordem: "asc" } } },
    });
    res.json({ ...linha, recursos });
  } catch (error) {
    handleError(res, error, "certificacao");
  }
});

// ─── Importação do relatório ───────────────────────────────────────────────────────────────────────────────────────────────────

const TAMANHO_MAX_MB = 10;
const MIMES_XLSX = new Set(["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"]);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAMANHO_MAX_MB * 1024 * 1024 },
  defParamCharset: "utf8",
  fileFilter: (_req, file, cb) => {
    if (MIMES_XLSX.has(file.mimetype) && /\.xlsx$/i.test(file.originalname)) cb(null, true);
    else cb(new Error("Envie o relatório em Excel (.xlsx), como a Universidade Corporativa exporta."));
  },
});
const receberArquivo = (req: Request, res: Response, next: NextFunction) =>
  upload.single("arquivo")(req, res, (err: unknown) => {
    if (!err) return next();
    const grande = (err as { code?: string }).code === "LIMIT_FILE_SIZE";
    res.status(grande ? 413 : 400).json({ error: grande ? `O arquivo passa de ${TAMANHO_MAX_MB} MB.` : err instanceof Error ? err.message : "Falha no envio do arquivo." });
  });

/** `vinculos` chega como JSON no campo do formulário: { "<aluno normalizado>": "numemp:tipcol:numcad" | "" }. */
function lerVinculos(v: unknown): Record<string, string> | undefined {
  if (typeof v !== "string" || !v.trim()) return undefined;
  let o: unknown;
  try {
    o = JSON.parse(v);
  } catch {
    throw new ImportacaoInvalida("Vínculos inválidos.");
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new ImportacaoInvalida("Vínculos inválidos.");
  const r: Record<string, string> = {};
  for (const [k, x] of Object.entries(o as Record<string, unknown>)) {
    if (typeof x !== "string" || (x !== "" && !lerChaveColaborador(x))) throw new ImportacaoInvalida(`Vínculo inválido para "${k}".`);
    r[k] = x;
  }
  return r;
}

// POST /importacoes (multipart: arquivo, simular=1|0, vinculos=JSON): simular devolve o plano; sem simular grava e devolve o plano com o id.
treinamentoRouter.post("/importacoes", exigirGestao, receberArquivo, async (req: AuthenticatedRequest, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: "Envie o arquivo do relatório." });
      return;
    }
    const rel = lerRelatorioSenior(await linhasDoXlsx(req.file.buffer));
    const gravar = req.body?.simular === "0" || req.body?.simular === "false";
    const plano = await importarRelatorio(rel, { arquivo: req.file.originalname, gravar, vinculos: lerVinculos(req.body?.vinculos), usuarioId: req.user!.userId });
    res.status(gravar ? 201 : 200).json(plano);
  } catch (error) {
    handleError(res, error, "importacao");
  }
});

// GET /importacoes: histórico (mais recentes primeiro).
treinamentoRouter.get("/importacoes", exigirGestao, async (_req, res) => {
  try {
    const lista = await prisma.treinamentoImportacao.findMany({ orderBy: { importadoEm: "desc" }, take: 50, include: { usuario: { select: { nome: true } } } });
    res.json(lista.map(({ usuario, ...i }) => ({ ...i, importadoPorNome: usuario?.nome ?? null })));
  } catch (error) {
    handleError(res, error, "importacoes");
  }
});

// ─── Alunos e vínculo com o HCM ────────────────────────────────────────────────────────────────────────────────────────────────

treinamentoRouter.get("/alunos", exigirGestao, async (_req, res) => {
  try {
    const alunos = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT a.id, a.nome, a.numemp, a.tipcol, a.numcad, a.vinculo_origem AS "vinculoOrigem", col.nomfun AS colaborador, (col.sitafa = 7) AS demitido,
             (SELECT count(*)::int FROM treinamento_certificacoes c WHERE c.aluno_id = a.id AND NOT c.removida_no_relatorio) AS trilhas,
             (SELECT count(*)::int FROM treinamento_certificacoes c WHERE c.aluno_id = a.id AND NOT c.removida_no_relatorio AND c.certificado) AS certificadas
      FROM treinamento_alunos a
      LEFT JOIN hcm_colaboradores col ON col.numemp = a.numemp AND col.tipcol = a.tipcol AND col.numcad = a.numcad
      ORDER BY (a.numcad IS NOT NULL), a.nome`);
    res.json(alunos.map((a) => ({ ...a, chaveColaborador: a.numcad != null ? chaveColaborador(a as { numemp: number; tipcol: number; numcad: number }) : null })));
  } catch (error) {
    handleError(res, error, "alunos");
  }
});

// GET /colaboradores: matrículas do HCM para o seletor de vínculo.
treinamentoRouter.get("/colaboradores", exigirGestao, async (_req, res) => {
  try {
    // Categoria eSocial ignorada: marcada no seletor, não escondida (mesmo critério do Vínculo de Consultores).
    const lista = await prisma.$queryRaw<{ numemp: number; tipcol: number; numcad: number; nomfun: string | null; sitafa: number | null; ignorado: boolean }[]>(Prisma.sql`
      SELECT c.numemp, c.tipcol, c.numcad, c.nomfun, c.sitafa, NOT ${categoriaNaoIgnoradaSql("c")} AS ignorado
      FROM hcm_colaboradores c WHERE c.removido_em_senior IS NULL ORDER BY c.nomfun, c.numcad`);
    res.json(lista.map((c) => ({ chave: chaveColaborador(c), nome: c.nomfun ?? `#${c.numcad}`, demitido: c.sitafa === 7, ignorado: c.ignorado })));
  } catch (error) {
    handleError(res, error, "colaboradores");
  }
});

// PUT /alunos/:id/vinculo { colaborador: "numemp:tipcol:numcad" | null }
treinamentoRouter.put("/alunos/:id(\\d+)/vinculo", exigirGestao, async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    const bruto = req.body?.colaborador;
    const k = bruto == null || bruto === "" ? null : lerChaveColaborador(bruto);
    if (bruto != null && bruto !== "" && !k) {
      res.status(400).json({ error: "Colaborador inválido (numemp:tipcol:numcad)" });
      return;
    }
    if (k) {
      const existe = await prisma.hcmColaborador.findFirst({ where: { numemp: k.numemp, tipcol: k.tipcol, numcad: k.numcad }, select: { numcad: true } });
      if (!existe) {
        res.status(400).json({ error: "Colaborador não encontrado no HCM" });
        return;
      }
    }
    const aluno = await prisma.treinamentoAluno.update({
      where: { id },
      data: {
        numemp: k?.numemp ?? null,
        tipcol: k?.tipcol ?? null,
        numcad: k?.numcad ?? null,
        vinculoOrigem: k ? "manual" : null,
        vinculadoEm: k ? new Date() : null,
        vinculadoPor: k ? req.user!.userId : null,
      },
    });
    res.json(aluno);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(404).json({ error: "Aluno não encontrado" });
      return;
    }
    handleError(res, error, "aluno-vinculo");
  }
});

// ─── Trilhas e badges ──────────────────────────────────────────────────────────────────────────────────────────────────────────

treinamentoRouter.get("/trilhas", exigirGestao, async (_req, res) => {
  try {
    res.json(await prisma.treinamentoTrilha.findMany({ orderBy: { nome: "asc" }, select: { id: true, nome: true } }));
  } catch (error) {
    handleError(res, error, "trilhas");
  }
});

/** Situações que contam como "tem a prova" para o badge. */
const VALE_PARA_BADGE: SituacaoCertificacao[] = ["vigente", "vencendo", "equivalencia"];

// GET /badges: catálogo com quem tem cada prova (vigente, vence em breve ou equivalência) e quem completou o badge.
treinamentoRouter.get("/badges", exigirGestao, async (_req, res) => {
  try {
    const badges = await prisma.treinamentoBadge.findMany({
      orderBy: [{ ordem: "asc" }, { id: "asc" }],
      include: { provas: { orderBy: [{ ordem: "asc" }, { id: "asc" }], include: { trilha: { select: { id: true, nome: true } } } } },
    });
    const titulares = await prisma.$queryRaw<{ trilhaId: number; alunoId: number; aluno: string; situacaoCodigo: string; situacao: string; validade: Date | null }[]>(Prisma.sql`
      SELECT b."trilhaId", b."alunoId", b.aluno, b."situacaoCodigo", b.situacao, b.validade FROM (${certificacoesSql(Prisma.sql`NOT c.removida_no_relatorio`)}) b
      WHERE b."situacaoCodigo" IN (${Prisma.join(VALE_PARA_BADGE)})`);
    const porTrilha = new Map<number, typeof titulares>();
    for (const t of titulares) porTrilha.set(t.trilhaId, [...(porTrilha.get(t.trilhaId) ?? []), t]);

    res.json(
      badges.map((b) => {
        const provas = b.provas.map((p) => ({
          id: p.id,
          modulo: p.modulo,
          prova: p.prova,
          semLiberacao: p.semLiberacao,
          trilha: p.trilha,
          titulares: p.trilha ? (porTrilha.get(p.trilha.id) ?? []).map((t) => ({ alunoId: t.alunoId, nome: t.aluno, situacao: t.situacao, situacaoCodigo: t.situacaoCodigo, validade: t.validade })) : [],
        }));
        const exigidas = provas.filter((p) => !p.semLiberacao);
        const contaveis = exigidas.filter((p) => p.trilha);
        // Completo = tem TODAS as provas exigidas do badge; badge com prova exigida sem trilha casada não dá para afirmar (fica sem "completos").
        let completos: { alunoId: number; nome: string }[] = [];
        if (contaveis.length && contaveis.length === exigidas.length) {
          const contagem = new Map<number, { nome: string; n: number }>();
          for (const p of contaveis) for (const t of p.titulares) contagem.set(t.alunoId, { nome: t.nome, n: (contagem.get(t.alunoId)?.n ?? 0) + 1 });
          completos = [...contagem.entries()].filter(([, v]) => v.n === contaveis.length).map(([alunoId, v]) => ({ alunoId, nome: v.nome }));
        }
        return { id: b.id, bloco: b.bloco, nome: b.nome, provas, provasSemTrilha: exigidas.length - contaveis.length, completos };
      })
    );
  } catch (error) {
    handleError(res, error, "badges");
  }
});

// PUT /badges/provas/:id { trilhaId: number | null }: acerta a trilha casada com a prova da matriz.
treinamentoRouter.put("/badges/provas/:id(\\d+)", exigirGestao, async (req, res) => {
  try {
    const trilhaId = req.body?.trilhaId == null ? null : Number(req.body.trilhaId);
    if (trilhaId != null && (!Number.isInteger(trilhaId) || !(await prisma.treinamentoTrilha.findUnique({ where: { id: trilhaId } })))) {
      res.status(400).json({ error: "Trilha não encontrada" });
      return;
    }
    res.json(await prisma.treinamentoBadgeProva.update({ where: { id: Number(req.params.id) }, data: { trilhaId } }));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(404).json({ error: "Prova não encontrada" });
      return;
    }
    handleError(res, error, "badge-prova");
  }
});

// ─── Treinamentos e custos (fase 2) ────────────────────────────────────────────────────────────────────────────────────────────

const lerAno = (v: unknown): number | null => (typeof v === "string" && /^\d{4}$/.test(v) ? Number(v) : null);

registrarListaConsultavel(
  treinamentoRouter,
  "/cursos",
  async (req) => {
    if (!(await gereTreinamento(req))) throw new ErroEntradaConsulta("Sem permissão: a gestão de treinamento é do admin e do gestor do DHO", 403);
    const ano = lerAno(req.query.ano);
    const modalidade = typeof req.query.modalidade === "string" && MODALIDADES.includes(req.query.modalidade as never) ? req.query.modalidade : null;
    return {
      interna: cursosSql(Prisma.sql`(${ano}::int IS NULL OR cu.ano = ${ano}::int) AND (${modalidade}::text IS NULL OR cu.modalidade = ${modalidade}::text)`),
      colunas: [
        col.texto("nome", { obrigatoria: true }),
        col.texto("modalidade"),
        col.inteiro("ano"),
        col.data("inicio"),
        col.inteiro("participantes"),
        col.decimal("horas"),
        col.decimal("custoHoras"),
        col.decimal("valorCurso"),
        col.decimal("investimento"),
        col.inteiro("pendentes"),
        col.texto("notaFiscal"),
      ],
      ordemPadrao: Prisma.sql`x."inicio" DESC NULLS LAST, x."nome" ASC`,
      pageSizePadrao: 50,
    };
  },
  "treinamento-cursos"
);

/** Data de referência do valor/hora: início do curso; sem data, hoje (ano corrente) ou dezembro do ano do curso. */
function referenciaDoCurso(c: { inicio: Date | null; ano: number }): string {
  if (c.inicio) return c.inicio.toISOString().slice(0, 10);
  const hoje = hojeIso();
  return Number(hoje.slice(0, 4)) === c.ano ? hoje : `${c.ano}-12-01`;
}

interface ParticipanteDoCurso {
  id: number;
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
  demitido: boolean | null;
  horas: number | null;
  valorHoraSugerido: number | null;
  valorHoraOrigem: string | null;
  valorHoraAjustado: number | null;
  concluido: boolean;
  observacao: string | null;
}

async function detalheDoCurso(id: number) {
  const curso = await prisma.treinamentoCurso.findUnique({ where: { id } });
  if (!curso) return null;
  const participantes = await prisma.$queryRaw<ParticipanteDoCurso[]>(Prisma.sql`
    SELECT p.id, p.numemp, p.tipcol, p.numcad, col.nomfun AS nome, (col.sitafa = 7) AS demitido, p.horas::float8 AS horas,
           p.valor_hora_sugerido::float8 AS "valorHoraSugerido", p.valor_hora_origem AS "valorHoraOrigem",
           p.valor_hora_ajustado::float8 AS "valorHoraAjustado", p.concluido, p.observacao
    FROM treinamento_participantes p
    LEFT JOIN hcm_colaboradores col ON col.numemp = p.numemp AND col.tipcol = p.tipcol AND col.numcad = p.numcad
    WHERE p.curso_id = ${id}
    ORDER BY col.nomfun NULLS LAST, p.id`);
  const lista = participantes.map((p) => ({ ...p, chaveColaborador: chaveColaborador(p) }));
  const totais = custoDoCurso({
    valorInscricao: Number(curso.valorInscricao),
    valorViagem: Number(curso.valorViagem),
    participantes: lista,
  });
  return {
    ...curso,
    inicio: curso.inicio?.toISOString().slice(0, 10) ?? null,
    fim: curso.fim?.toISOString().slice(0, 10) ?? null,
    cargaHoraria: curso.cargaHoraria == null ? null : Number(curso.cargaHoraria),
    valorInscricao: Number(curso.valorInscricao),
    valorViagem: Number(curso.valorViagem),
    participantes: lista,
    totais,
  };
}

const dataOuNulo = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);

treinamentoRouter.get("/cursos/:id(\\d+)", exigirGestao, async (req, res) => {
  try {
    const d = await detalheDoCurso(Number(req.params.id));
    if (!d) {
      res.status(404).json({ error: "Treinamento não encontrado" });
      return;
    }
    res.json(d);
  } catch (error) {
    handleError(res, error, "curso");
  }
});

treinamentoRouter.post("/cursos", exigirGestao, async (req: AuthenticatedRequest, res) => {
  try {
    const c = lerCurso(req.body);
    const criado = await prisma.treinamentoCurso.create({
      data: { ...c, inicio: dataOuNulo(c.inicio), fim: dataOuNulo(c.fim), criadoPor: req.user!.userId, atualizadoPor: req.user!.userId },
    });
    res.status(201).json(await detalheDoCurso(criado.id));
  } catch (error) {
    handleError(res, error, "curso-criar");
  }
});

treinamentoRouter.put("/cursos/:id(\\d+)", exigirGestao, async (req: AuthenticatedRequest, res) => {
  try {
    const c = lerCurso(req.body);
    const id = Number(req.params.id);
    await prisma.treinamentoCurso.update({ where: { id }, data: { ...c, inicio: dataOuNulo(c.inicio), fim: dataOuNulo(c.fim), atualizadoPor: req.user!.userId } });
    res.json(await detalheDoCurso(id));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(404).json({ error: "Treinamento não encontrado" });
      return;
    }
    handleError(res, error, "curso-alterar");
  }
});

// DELETE /cursos/:id: cadastro do próprio DHO (não vem de sistema externo); a tela confirma antes. Leva os participantes junto.
treinamentoRouter.delete("/cursos/:id(\\d+)", exigirGestao, async (req, res) => {
  try {
    await prisma.treinamentoCurso.delete({ where: { id: Number(req.params.id) } });
    res.status(204).end();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(404).json({ error: "Treinamento não encontrado" });
      return;
    }
    handleError(res, error, "curso-excluir");
  }
});

// GET /valor-hora?colaborador=numemp:tipcol:numcad&data=AAAA-MM-DD: a sugestão que o formulário mostra antes de gravar.
treinamentoRouter.get("/valor-hora", exigirGestao, async (req, res) => {
  try {
    const k = lerChaveColaborador(req.query.colaborador);
    if (!k) {
      res.status(400).json({ error: "Colaborador inválido" });
      return;
    }
    const data = typeof req.query.data === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.data) ? req.query.data : hojeIso();
    res.json(await sugerirValorHora(k, data));
  } catch (error) {
    handleError(res, error, "valor-hora");
  }
});

async function gravarParticipante(cursoId: number, id: number | null, body: unknown) {
  const curso = await prisma.treinamentoCurso.findUnique({ where: { id: cursoId } });
  if (!curso) throw new CursoInvalido("Treinamento não encontrado.");
  const p = lerParticipante(body as Record<string, unknown>, lerChaveColaborador);
  const existe = await prisma.hcmColaborador.findFirst({ where: p.colaborador, select: { numcad: true } });
  if (!existe) throw new CursoInvalido("Colaborador não encontrado no HCM.");
  const sugestao = await sugerirValorHora(p.colaborador, referenciaDoCurso(curso));
  const dados = {
    ...p.colaborador,
    horas: p.horas,
    valorHoraAjustado: p.valorHoraAjustado,
    concluido: p.concluido,
    observacao: p.observacao,
    valorHoraSugerido: sugestao?.valor ?? null,
    valorHoraOrigem: sugestao?.origem ?? "Sem salário no HCM nem custo-hora de consultor: informe o valor/hora",
  };
  if (id == null) await prisma.treinamentoParticipante.create({ data: { ...dados, cursoId } });
  else await prisma.treinamentoParticipante.update({ where: { id }, data: dados });
}

function erroDeParticipante(res: Response, error: unknown, label: string) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    res.status(409).json({ error: "Esse colaborador já está no treinamento." });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
    res.status(404).json({ error: "Participante não encontrado" });
    return;
  }
  handleError(res, error, label);
}

treinamentoRouter.post("/cursos/:id(\\d+)/participantes", exigirGestao, async (req, res) => {
  try {
    const cursoId = Number(req.params.id);
    await gravarParticipante(cursoId, null, req.body);
    res.status(201).json(await detalheDoCurso(cursoId));
  } catch (error) {
    erroDeParticipante(res, error, "participante-criar");
  }
});

// PUT /participantes/:id: grava e recalcula a sugestão (o salário ou o custo-hora pode ter mudado desde o cadastro).
treinamentoRouter.put("/participantes/:id(\\d+)", exigirGestao, async (req, res) => {
  try {
    const atual = await prisma.treinamentoParticipante.findUnique({ where: { id: Number(req.params.id) } });
    if (!atual) {
      res.status(404).json({ error: "Participante não encontrado" });
      return;
    }
    await gravarParticipante(atual.cursoId, atual.id, req.body);
    res.json(await detalheDoCurso(atual.cursoId));
  } catch (error) {
    erroDeParticipante(res, error, "participante-alterar");
  }
});

treinamentoRouter.delete("/participantes/:id(\\d+)", exigirGestao, async (req, res) => {
  try {
    const removido = await prisma.treinamentoParticipante.delete({ where: { id: Number(req.params.id) } });
    res.json(await detalheDoCurso(removido.cursoId));
  } catch (error) {
    erroDeParticipante(res, error, "participante-excluir");
  }
});
