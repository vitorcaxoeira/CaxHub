import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Response, Router } from "express";
import multer from "multer";
import { PlanoApuracaoAnexo } from "@prisma/client";
import { AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { EVENTOS_AUDITORIA } from "../audit/taxonomia";
import { hojeIso } from "../domain/eficienciaAcoes";
import { carregarNomesDeConsultores } from "../domain/planoEvolucao/planoEvolucaoDados";
import {
  CategoriaAnexo,
  MAX_ANEXOS_POR_CATEGORIA,
  ROTULO_CATEGORIA,
  TAMANHO_MAX_ANEXO_MB,
  categoriaValida,
  contarPorCategoria,
  evidenciasFaltantes,
  recusaDeAnexo,
} from "../domain/planoEvolucao/evidencias";
import { PLANO_EVIDENCIAS_DIR } from "../config/uploads";
import { CicloComIndicadores, acessoDe, auditar, exigirAdminOuGestor, handleError, idDoParametro, isoDaData, rotuloCiclo } from "./planoEvolucaoComum";
import { calendarioEfetivoDo, lancamentosDaLinha, podeGerir, resolverAlvo } from "./planoEvolucaoApuracao";

// Plano de Evolução — anexos de evidência da apuração (regulamento 11.2). Montado dentro de planoEvolucaoRouter (já exige login e resolve o acesso).
// Quem anexa: o gestor (as 4 categorias) e o próprio consultor, pelo Meu plano (certificado e case). Regras de prazo e de "Cumprido só com anexo":
// domain/planoEvolucao/evidencias.ts. O arquivo fica em disco (PLANO_EVIDENCIAS_DIR) e só sai por download autenticado.
export const planoAnexosRouter = Router();

const MIMES_EVIDENCIA = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(PLANO_EVIDENCIAS_DIR, { recursive: true });
      cb(null, PLANO_EVIDENCIAS_DIR);
    },
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: TAMANHO_MAX_ANEXO_MB * 1024 * 1024 },
  // O multer lê o nome do arquivo como latin1 por padrão: "Certificação.pdf" chegava como "CertificaÃ§Ã£o.pdf". Os navegadores mandam UTF-8.
  defParamCharset: "utf8",
  fileFilter: (_req, file, cb) => {
    if (MIMES_EVIDENCIA.has(file.mimetype)) cb(null, true);
    else cb(new Error("Tipo de arquivo não permitido (use PDF, imagem, Word, PowerPoint ou Excel)"));
  },
});

const receberArquivo = (req: AuthenticatedRequest, res: Response, next: () => void) =>
  upload.single("arquivo")(req, res, (err: unknown) => {
    if (!err) return next();
    const grande = (err as { code?: string }).code === "LIMIT_FILE_SIZE";
    res.status(grande ? 413 : 400).json({ error: grande ? `O arquivo passa de ${TAMANHO_MAX_ANEXO_MB} MB.` : err instanceof Error ? err.message : "Falha no envio do arquivo." });
  });

const anexoDto = (a: PlanoApuracaoAnexo) => ({
  id: a.id,
  categoria: a.categoria as CategoriaAnexo,
  categoriaRotulo: ROTULO_CATEGORIA[a.categoria as CategoriaAnexo] ?? a.categoria,
  nomeArquivo: a.nomeArquivo,
  tamanhoBytes: a.tamanhoBytes,
  enviadoEm: a.enviadoEm,
  enviadoPeloConsultor: a.enviadoPeloConsultor,
});

const descartar = (req: AuthenticatedRequest) => {
  if (req.file) fs.unlink(req.file.path, () => undefined);
};

/** Tudo o que a tela precisa saber sobre o prazo e o que ainda falta: o mesmo contrato para o gestor e para o consultor. */
async function estadoDosAnexos(ciclo: CicloComIndicadores, participanteId: number, linha: Parameters<typeof calendarioEfetivoDo>[1], quem: "gestor" | "consultor") {
  const anexos = await prisma.planoApuracaoAnexo.findMany({ where: { cicloId: ciclo.id, participanteId }, orderBy: { id: "asc" } });
  const corte = calendarioEfetivoDo(ciclo, linha).corteEvidencias;
  const hoje = hojeIso();
  return {
    anexos: anexos.map(anexoDto),
    corteEvidencias: corte,
    // Trancado = o prazo de certificado e case passou, ou a apuração já foi fechada.
    prazoEncerrado: hoje > corte,
    apuracaoFechada: linha != null && linha.status !== "rascunho",
    categoriasPermitidas: (["certificado", "case", "aprovacao_case", "competencias"] as CategoriaAnexo[]).filter((c) => !recusaDeAnexo({ categoria: c, quem, statusCiclo: ciclo.status, statusApuracao: linha?.status ?? null, hoje, corteEfetivo: corte })),
    faltando: evidenciasFaltantes(lancamentosDaLinha(linha), contarPorCategoria(anexos)),
  };
}

type Alvo = NonNullable<Awaited<ReturnType<typeof resolverAlvo>>>;

async function gravar(req: AuthenticatedRequest, res: Response, alvo: Alvo, quem: "gestor" | "consultor") {
  const { ciclo, participante, linha } = alvo;
  if (!req.file) return void res.status(400).json({ error: "Escolha o arquivo a anexar." });
  const categoria = req.body?.categoria;
  if (!categoriaValida(categoria)) {
    descartar(req);
    return void res.status(400).json({ error: "Escolha o tipo de evidência: certificado, case, aprovação do case ou competências." });
  }
  const recusa = recusaDeAnexo({ categoria, quem, statusCiclo: ciclo.status, statusApuracao: linha?.status ?? null, hoje: hojeIso(), corteEfetivo: calendarioEfetivoDo(ciclo, linha).corteEvidencias });
  if (recusa) {
    descartar(req);
    return void res.status(409).json({ error: recusa, codigo: "ANEXO_RECUSADO" });
  }
  const ja = await prisma.planoApuracaoAnexo.count({ where: { cicloId: ciclo.id, participanteId: participante.id, categoria } });
  if (ja >= MAX_ANEXOS_POR_CATEGORIA) {
    descartar(req);
    return void res.status(409).json({ error: `Já há ${MAX_ANEXOS_POR_CATEGORIA} arquivos nesta categoria. Exclua algum antes de enviar outro.` });
  }
  const nomes = await carregarNomesDeConsultores([participante.codfor]);
  const rotulo = `Evidência ${rotuloCiclo(ciclo)}: ${nomes.get(participante.codfor)?.nome ?? participante.codfor}`;
  const criado = await prisma.$transaction(async (tx) => {
    const a = await tx.planoApuracaoAnexo.create({
      data: {
        cicloId: ciclo.id,
        participanteId: participante.id,
        categoria,
        nomeArquivo: req.file!.originalname.slice(0, 255),
        caminhoArquivo: req.file!.filename,
        tamanhoBytes: req.file!.size,
        mimeType: req.file!.mimetype,
        enviadoPor: req.user!.userId,
        enviadoPeloConsultor: quem === "consultor",
      },
    });
    await auditar(tx, req, { tipo: "participante", id: participante.id, rotulo }, EVENTOS_AUDITORIA.PLANO_ANEXO_ADICIONADO, { metadata: { anexoId: a.id, categoria, nomeArquivo: a.nomeArquivo, cicloId: ciclo.id, pelo: quem } });
    return a;
  });
  res.status(201).json({ anexo: anexoDto(criado), ...(await estadoDosAnexos(ciclo, participante.id, linha, quem)) });
}

async function excluir(req: AuthenticatedRequest, res: Response, anexo: PlanoApuracaoAnexo, quem: "gestor" | "consultor") {
  const ciclo = await prisma.planoCiclo.findUnique({ where: { id: anexo.cicloId }, include: { indicadores: true } });
  const participante = await prisma.planoParticipante.findUnique({ where: { id: anexo.participanteId } });
  if (!ciclo || !participante) return void res.status(404).json({ error: "Anexo não encontrado" });
  const linha = await prisma.planoApuracao.findUnique({ where: { cicloId_participanteId: { cicloId: ciclo.id, participanteId: participante.id } } });
  const categoria = anexo.categoria as CategoriaAnexo;
  const recusa = recusaDeAnexo({ categoria, quem, statusCiclo: ciclo.status, statusApuracao: linha?.status ?? null, hoje: hojeIso(), corteEfetivo: calendarioEfetivoDo(ciclo, linha).corteEvidencias });
  if (recusa) return void res.status(409).json({ error: recusa, codigo: "ANEXO_RECUSADO" });
  if (quem === "consultor" && !anexo.enviadoPeloConsultor) return void res.status(403).json({ error: "Você só exclui o que você mesmo enviou." });
  // Não deixa o lançamento "Cumprido" sem a evidência que o sustenta: o gestor muda o lançamento antes.
  const restantes = (await prisma.planoApuracaoAnexo.findMany({ where: { cicloId: ciclo.id, participanteId: participante.id, id: { not: anexo.id } } })).map((a) => ({ categoria: a.categoria }));
  const faltaria = evidenciasFaltantes(lancamentosDaLinha(linha), contarPorCategoria(restantes));
  if (faltaria.length > 0) return void res.status(409).json({ error: `Este arquivo sustenta um lançamento do gestor. Mude o lançamento antes de excluir. ${faltaria[0]}`, codigo: "ANEXO_SUSTENTA_LANCAMENTO" });
  const nomes = await carregarNomesDeConsultores([participante.codfor]);
  const rotulo = `Evidência ${rotuloCiclo(ciclo)}: ${nomes.get(participante.codfor)?.nome ?? participante.codfor}`;
  await prisma.$transaction(async (tx) => {
    await tx.planoApuracaoAnexo.delete({ where: { id: anexo.id } });
    await auditar(tx, req, { tipo: "participante", id: participante.id, rotulo }, EVENTOS_AUDITORIA.PLANO_ANEXO_REMOVIDO, { metadata: { anexoId: anexo.id, categoria, nomeArquivo: anexo.nomeArquivo, cicloId: ciclo.id, pelo: quem } });
  });
  fs.unlink(path.join(PLANO_EVIDENCIAS_DIR, anexo.caminhoArquivo), () => undefined);
  res.json(await estadoDosAnexos(ciclo, participante.id, linha, quem));
}

// ---------------------------------------------------------------- gestor

planoAnexosRouter.get("/apuracoes/:cicloId(\\d+)/:participanteId(\\d+)/anexos", exigirAdminOuGestor, async (req: AuthenticatedRequest, res) => {
  try {
    const alvo = await resolverAlvo(req, res);
    if (!alvo) return;
    res.json(await estadoDosAnexos(alvo.ciclo, alvo.participante.id, alvo.linha, "gestor"));
  } catch (error) {
    handleError(res, error, "listar-anexos");
  }
});

planoAnexosRouter.post("/apuracoes/:cicloId(\\d+)/:participanteId(\\d+)/anexos", exigirAdminOuGestor, receberArquivo, async (req: AuthenticatedRequest, res) => {
  try {
    const alvo = await resolverAlvo(req, res);
    if (!alvo) return void descartar(req);
    await gravar(req, res, alvo, "gestor");
  } catch (error) {
    descartar(req);
    handleError(res, error, "anexar");
  }
});

planoAnexosRouter.delete("/anexos/:id(\\d+)", exigirAdminOuGestor, async (req: AuthenticatedRequest, res) => {
  try {
    const anexo = await prisma.planoApuracaoAnexo.findUnique({ where: { id: Number(req.params.id) }, include: { participante: true } });
    if (!anexo || !(await podeGerir(acessoDe(res), anexo.participante.codfor))) return void res.status(404).json({ error: "Anexo não encontrado" });
    await excluir(req, res, anexo, "gestor");
  } catch (error) {
    handleError(res, error, "excluir-anexo");
  }
});

// Download: o gestor do time (ou admin) e o PRÓPRIO consultor. Qualquer outro recebe 404.
planoAnexosRouter.get("/anexos/:id(\\d+)/download", async (req: AuthenticatedRequest, res) => {
  try {
    const anexo = await prisma.planoApuracaoAnexo.findUnique({ where: { id: Number(req.params.id) }, include: { participante: true } });
    const a = acessoDe(res);
    const ehDono = anexo != null && a.contexto.consultor?.codfor === anexo.participante.codfor;
    if (!anexo || !(ehDono || (await podeGerir(a, anexo.participante.codfor)))) return void res.status(404).json({ error: "Anexo não encontrado" });
    res.download(path.join(PLANO_EVIDENCIAS_DIR, anexo.caminhoArquivo), anexo.nomeArquivo);
  } catch (error) {
    handleError(res, error, "baixar-anexo");
  }
});

// ---------------------------------------------------------------- consultor (Meu plano)

async function alvoDoConsultor(req: AuthenticatedRequest, res: Response): Promise<Alvo | null> {
  const codfor = acessoDe(res).contexto.consultor?.codfor ?? null;
  const cicloId = idDoParametro(req.params.cicloId);
  const participante = codfor == null ? null : await prisma.planoParticipante.findUnique({ where: { codfor } });
  const ciclo = cicloId == null ? null : await prisma.planoCiclo.findUnique({ where: { id: cicloId }, include: { indicadores: true } });
  if (!participante || !ciclo || ciclo.status === "rascunho" || participante.status !== "ativo") {
    res.status(404).json({ error: "Você não participa deste ciclo." });
    return null;
  }
  if (isoDaData(participante.primeiroCicloInicio) > isoDaData(ciclo.fim)) {
    res.status(404).json({ error: "Você não participa deste ciclo." });
    return null;
  }
  const linha = await prisma.planoApuracao.findUnique({ where: { cicloId_participanteId: { cicloId: ciclo.id, participanteId: participante.id } } });
  return { ciclo, participante: participante as Alvo["participante"], linha };
}

planoAnexosRouter.get("/meu/ciclos/:cicloId(\\d+)/anexos", async (req: AuthenticatedRequest, res) => {
  try {
    const alvo = await alvoDoConsultor(req, res);
    if (!alvo) return;
    res.json(await estadoDosAnexos(alvo.ciclo, alvo.participante.id, alvo.linha, "consultor"));
  } catch (error) {
    handleError(res, error, "meus-anexos");
  }
});

planoAnexosRouter.post("/meu/ciclos/:cicloId(\\d+)/anexos", receberArquivo, async (req: AuthenticatedRequest, res) => {
  try {
    const alvo = await alvoDoConsultor(req, res);
    if (!alvo) return void descartar(req);
    await gravar(req, res, alvo, "consultor");
  } catch (error) {
    descartar(req);
    handleError(res, error, "meu-anexar");
  }
});

planoAnexosRouter.delete("/meu/anexos/:id(\\d+)", async (req: AuthenticatedRequest, res) => {
  try {
    const anexo = await prisma.planoApuracaoAnexo.findUnique({ where: { id: Number(req.params.id) }, include: { participante: true } });
    const codfor = acessoDe(res).contexto.consultor?.codfor ?? null;
    if (!anexo || codfor == null || anexo.participante.codfor !== codfor) return void res.status(404).json({ error: "Anexo não encontrado" });
    await excluir(req, res, anexo, "consultor");
  } catch (error) {
    handleError(res, error, "meu-excluir-anexo");
  }
});
