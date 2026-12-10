import { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { AuthenticatedRequest, requireAuth } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { podeAcessarRh } from "../domain/rh/acesso";
import { ImportacaoInvalida, importarRelatorio } from "../domain/treinamento/importacao";
import { DIAS_VENCE_EM_BREVE, lerRelatorioSenior, RelatorioInvalido, SITUACAO_CERTIFICACAO_ROTULO, SituacaoCertificacao } from "../domain/treinamento/relatorioSenior";
import { chaveColaborador, lerChaveColaborador } from "../domain/treinamento/vinculo";
import { linhasDoXlsx } from "../domain/treinamento/xlsx";
import { ErroEntradaConsulta } from "../consultas/consultaColunas";
import { col, registrarListaConsultavel } from "./listaConsultavel";

// Treinamento (menu de topo, 11/12/2026). Fase 1: certificações da Universidade Corporativa Senior (importadas do relatório xlsx pelo DHO),
// catálogo de badges e vínculo aluno ↔ colaborador do HCM. Gerir = admin ou gestor do DHO (mesma regra de Pessoas, domain/rh/acesso.ts).
// Fases seguintes (cursos e custos, PDI da Senior X com Start/Stop) entram aqui com acesso próprio (o consultor verá o próprio PDI).
// Plano: nota do vault "caxhub-modulo-treinamento".
export const treinamentoRouter = Router();
treinamentoRouter.use(requireAuth);

function handleError(res: Response, error: unknown, label: string) {
  if (error instanceof RelatorioInvalido || error instanceof ImportacaoInvalida) {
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
           c.aproveitamento::float8 AS aproveitamento, c.removida_no_relatorio AS "removidaNoRelatorio"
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
      AND (${incluirRemovidas} OR NOT c.removida_no_relatorio)`;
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

// GET /certificacoes-resumo: contagem por situação para os cartões da tela (mesmos filtros de aluno/trilha, sem o de situação).
treinamentoRouter.get("/certificacoes-resumo", exigirGestao, async (req, res) => {
  try {
    const alunoId = lerInteiro(req.query.alunoId);
    const trilhaId = lerInteiro(req.query.trilhaId);
    const linhas = await prisma.$queryRaw<{ situacao: string; n: number }[]>(Prisma.sql`
      SELECT b."situacaoCodigo" AS situacao, count(*)::int AS n FROM (${certificacoesSql(Prisma.sql`NOT c.removida_no_relatorio
        AND (${alunoId}::int IS NULL OR a.id = ${alunoId}::int) AND (${trilhaId}::int IS NULL OR t.id = ${trilhaId}::int)`)}) b GROUP BY 1`);
    const ultima = await prisma.treinamentoImportacao.findFirst({ orderBy: { importadoEm: "desc" }, select: { importadoEm: true, emitidoEm: true, arquivo: true } });
    res.json({ porSituacao: Object.fromEntries(SITUACOES.map((s) => [s, linhas.find((l) => l.situacao === s)?.n ?? 0])), ultimaImportacao: ultima });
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
    const lista = await prisma.$queryRaw<{ numemp: number; tipcol: number; numcad: number; nomfun: string | null; sitafa: number | null }[]>(Prisma.sql`
      SELECT numemp, tipcol, numcad, nomfun, sitafa FROM hcm_colaboradores WHERE removido_em_senior IS NULL ORDER BY nomfun, numcad`);
    res.json(lista.map((c) => ({ chave: chaveColaborador(c), nome: c.nomfun ?? `#${c.numcad}`, demitido: c.sitafa === 7 })));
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
