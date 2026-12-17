import { Router, Response, NextFunction, Request } from "express";
import { AuthenticatedRequest } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { criarEventoAuditoria } from "../audit/registrarEvento";
import { ENTIDADES_AUDITORIA, EVENTOS_AUDITORIA, type EventoAuditoriaTipo } from "../audit/taxonomia";
import { vigenciaSobreposta } from "../domain/bonificacao";
import { escopoDosChamados } from "../domain/chamadosKyriaDados";
import { feriadosNacionaisNomeados } from "../domain/feriasCalculo";
import { PRIORIDADES, CHAVE_NATUREZA } from "../domain/chamadosKyria";
import { lerData } from "./parametrosConsulta";

// Análises Kyria › Configuração de SLA (16/12/2026): regras por vigência (prazos, expediente, naturezas, status que pausam) e feriados extras.
// Montado em /analises-kyria/chamados/sla-config. Só admin e administrativo. Toda mudança vai para a trilha de auditoria.

export const configSlaKyriaRouter = Router();

configSlaKyriaRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const r = req as AuthenticatedRequest;
    const escopo = await escopoDosChamados(r.user!.userId, r.user!.role as string);
    if (!escopo?.administra) {
      res.status(403).json({ error: "Só administrador e administrativo configuram o SLA" });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
});

function falha(res: Response, erro: unknown, rotulo: string) {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  console.error(`[sla-kyria:${rotulo}]`, mensagem);
  res.status(500).json({ error: mensagem });
}

const dia = (d: Date) => d.toISOString().slice(0, 10);
const data = (s: string) => new Date(`${s}T00:00:00.000Z`);

interface Bloco {
  de: string;
  ate: string;
}
interface DadosRegra {
  vigenciaInicio: Date;
  vigenciaFim: Date | null;
  expediente: Bloco[];
  percentualRisco: number;
  observacao: string | null;
  prazos: { prioridade: (typeof PRIORIDADES)[number]; solucaoHoras: number; inicioHoras: number }[];
  naturezas: { natureza: string; mede: "solucao" | "inicio" }[];
  pausas: string[];
}

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

function lerRegra(body: Record<string, unknown>, statusValidos: Set<string>): { dados: DadosRegra } | { erro: string } {
  const inicio = lerData(body.vigenciaInicio);
  if (!inicio) return { erro: "Informe o início da vigência" };
  const fim = body.vigenciaFim ? lerData(body.vigenciaFim) : null;
  if (body.vigenciaFim && !fim) return { erro: "Fim da vigência inválido" };
  if (fim && fim < inicio) return { erro: "O fim da vigência não pode ser antes do início" };

  const blocos = Array.isArray(body.expediente) ? (body.expediente as Bloco[]) : [];
  if (!blocos.length || blocos.length > 4) return { erro: "Informe de 1 a 4 blocos de expediente" };
  const expediente = blocos.map((b) => ({ de: String(b?.de ?? ""), ate: String(b?.ate ?? "") })).sort((a, b) => a.de.localeCompare(b.de));
  for (const [i, b] of expediente.entries()) {
    if (!HORA.test(b.de) || !HORA.test(b.ate) || b.de >= b.ate) return { erro: `Bloco de expediente ${i + 1} inválido` };
    if (i > 0 && b.de < expediente[i - 1].ate) return { erro: "Os blocos de expediente não podem se sobrepor" };
  }

  const percentualRisco = Number(body.percentualRisco);
  if (!Number.isInteger(percentualRisco) || percentualRisco < 1 || percentualRisco > 100) return { erro: "O percentual de risco vai de 1 a 100" };

  const prazosBody = Array.isArray(body.prazos) ? (body.prazos as Record<string, unknown>[]) : [];
  const prazos: DadosRegra["prazos"] = [];
  for (const prioridade of PRIORIDADES) {
    const p = prazosBody.find((x) => x?.prioridade === prioridade);
    const solucaoHoras = Number(p?.solucaoHoras);
    const inicioHoras = Number(p?.inicioHoras);
    if (!(solucaoHoras > 0 && solucaoHoras <= 9999) || !(inicioHoras > 0 && inicioHoras <= 9999)) return { erro: "Informe os prazos de solução e de início de todas as prioridades (maiores que zero)" };
    prazos.push({ prioridade, solucaoHoras, inicioHoras });
  }

  const naturezas = (Array.isArray(body.naturezas) ? (body.naturezas as Record<string, unknown>[]) : [])
    .filter((n) => typeof n?.natureza === "string" && n.natureza)
    .map((n) => ({ natureza: String(n.natureza).slice(0, 64), mede: n.mede === "inicio" ? ("inicio" as const) : ("solucao" as const) }));

  const pausas = [...new Set(Array.isArray(body.pausas) ? (body.pausas as unknown[]).filter((s): s is string => typeof s === "string" && statusValidos.has(s)) : [])];

  const observacao = typeof body.observacao === "string" && body.observacao.trim() ? body.observacao.trim().slice(0, 500) : null;
  return { dados: { vigenciaInicio: data(inicio), vigenciaFim: fim ? data(fim) : null, expediente, percentualRisco, observacao, prazos, naturezas, pausas } };
}

const textoRegra = (d: DadosRegra) =>
  `${dia(d.vigenciaInicio)}${d.vigenciaFim ? ` a ${dia(d.vigenciaFim)}` : " em diante"} · ${d.expediente.map((b) => `${b.de}-${b.ate}`).join(" e ")} · ` +
  `${d.prazos.map((p) => `${p.prioridade} ${p.solucaoHoras}h/${p.inicioHoras}h`).join(" | ")} · risco ${d.percentualRisco}% · pausa: ${d.pausas.join(", ") || "nenhuma"}`;

const incluirTudo = { prazos: true, naturezas: true, pausas: true } as const;
type RegraBanco = Awaited<ReturnType<typeof prisma.slaKyriaRegra.findMany<{ include: typeof incluirTudo }>>>[number];

const dadosDoBanco = (r: RegraBanco): DadosRegra => ({
  vigenciaInicio: r.vigenciaInicio,
  vigenciaFim: r.vigenciaFim,
  expediente: r.expediente as unknown as Bloco[],
  percentualRisco: r.percentualRisco,
  observacao: r.observacao,
  prazos: r.prazos.map((p) => ({ prioridade: p.prioridade, solucaoHoras: Number(p.solucaoHoras), inicioHoras: Number(p.inicioHoras) })),
  naturezas: r.naturezas.map((n) => ({ natureza: n.natureza, mede: n.mede === "inicio" ? "inicio" : "solucao" })),
  pausas: r.pausas.map((p) => p.statusKey),
});

function evento(req: AuthenticatedRequest, tipo: EventoAuditoriaTipo, entidadeId: string, rotulo: string, metadata: Record<string, unknown>) {
  return {
    origem: "tela" as const,
    usuarioId: req.user!.userId,
    correlationId: req.correlationId!,
    entidadeTipo: ENTIDADES_AUDITORIA.SLA_KYRIA,
    entidadeId,
    entidadeRotulo: rotulo,
    eventoTipo: tipo,
    metadata,
  };
}

configSlaKyriaRouter.get("/", async (_req, res) => {
  try {
    const [regras, feriados, status, natureza] = await Promise.all([
      prisma.slaKyriaRegra.findMany({ include: incluirTudo, orderBy: { vigenciaInicio: "desc" } }),
      prisma.slaKyriaFeriado.findMany({ orderBy: { data: "desc" } }),
      prisma.kyriaTicketStatus.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { key: true, name: true, category: true } }),
      prisma.kyriaTicketField.findFirst({ where: { key: CHAVE_NATUREZA }, select: { optionsJson: true } }),
    ]);
    let naturezas: { valor: string; rotulo: string }[] = [];
    try {
      naturezas = (JSON.parse(natureza?.optionsJson ?? "[]") as { value: string; label: string }[]).map((o) => ({ valor: o.value, rotulo: o.label }));
    } catch {
      naturezas = [];
    }
    const ano = new Date().getFullYear();
    res.json({
      regras: regras.map((r) => {
        const d = dadosDoBanco(r);
        return { id: r.id, ...d, vigenciaInicio: dia(d.vigenciaInicio), vigenciaFim: d.vigenciaFim ? dia(d.vigenciaFim) : null };
      }),
      feriados: feriados.map((f) => ({ data: dia(f.data), descricao: f.descricao })),
      feriadosNacionais: [...feriadosNacionaisNomeados(ano)].map(([d, nome]) => ({ data: d, descricao: nome })).sort((a, b) => a.data.localeCompare(b.data)),
      status: status.map((s) => ({ chave: s.key, nome: s.name, categoria: s.category })),
      naturezas,
    });
  } catch (error) {
    falha(res, error, "ler");
  }
});

async function statusValidos() {
  return new Set((await prisma.kyriaTicketStatus.findMany({ select: { key: true } })).map((s) => s.key));
}

/** Grava (cria ou substitui) a regra, barrando vigência que cruza com outra. */
async function salvar(req: AuthenticatedRequest, res: Response, id: number | null) {
  const lido = lerRegra((req.body ?? {}) as Record<string, unknown>, await statusValidos());
  if ("erro" in lido) {
    res.status(400).json({ error: lido.erro });
    return;
  }
  const d = lido.dados;
  const regras = await prisma.slaKyriaRegra.findMany({ include: incluirTudo });
  const atual = id == null ? null : (regras.find((r) => r.id === id) ?? null);
  if (id != null && !atual) {
    res.status(404).json({ error: "Regra não encontrada" });
    return;
  }
  const cruza = vigenciaSobreposta(
    regras.map((r) => ({ id: r.id, inicio: r.vigenciaInicio, fim: r.vigenciaFim })),
    { id: id ?? undefined, inicio: d.vigenciaInicio, fim: d.vigenciaFim }
  );
  if (cruza) {
    res.status(409).json({ error: `A vigência cruza com outra regra (${dia(cruza.inicio)}${cruza.fim ? ` a ${dia(cruza.fim)}` : " em diante"}): encerre a anterior antes` });
    return;
  }

  const campos = { vigenciaInicio: d.vigenciaInicio, vigenciaFim: d.vigenciaFim, expediente: d.expediente as object[], percentualRisco: d.percentualRisco, observacao: d.observacao };
  const filhos = { prazos: { create: d.prazos }, naturezas: { create: d.naturezas }, pausas: { create: d.pausas.map((statusKey) => ({ statusKey })) } };
  const salva = await prisma.$transaction(async (tx) => {
    if (id != null) {
      await tx.slaKyriaPrazo.deleteMany({ where: { regraId: id } });
      await tx.slaKyriaNatureza.deleteMany({ where: { regraId: id } });
      await tx.slaKyriaStatusPausa.deleteMany({ where: { regraId: id } });
    }
    const r = id == null ? await tx.slaKyriaRegra.create({ data: { ...campos, ...filhos } }) : await tx.slaKyriaRegra.update({ where: { id }, data: { ...campos, ...filhos } });
    await criarEventoAuditoria(
      evento(req, id == null ? EVENTOS_AUDITORIA.SLA_KYRIA_REGRA_CRIADA : EVENTOS_AUDITORIA.SLA_KYRIA_REGRA_ALTERADA, String(r.id), `Regra de SLA ${dia(d.vigenciaInicio)}`, {
        ...(atual ? { de: textoRegra(dadosDoBanco(atual)) } : {}),
        para: textoRegra(d),
      }),
      tx
    );
    return r;
  });
  res.status(id == null ? 201 : 200).json({ regra: { id: salva.id } });
}

configSlaKyriaRouter.post("/regras", async (req: AuthenticatedRequest, res) => {
  try {
    await salvar(req, res, null);
  } catch (error) {
    falha(res, error, "regra-criar");
  }
});

configSlaKyriaRouter.put("/regras/:id", async (req: AuthenticatedRequest, res) => {
  try {
    await salvar(req, res, Number(req.params.id) || -1);
  } catch (error) {
    falha(res, error, "regra-alterar");
  }
});

configSlaKyriaRouter.delete("/regras/:id", async (req: AuthenticatedRequest, res) => {
  try {
    const atual = await prisma.slaKyriaRegra.findUnique({ where: { id: Number(req.params.id) || -1 }, include: incluirTudo });
    if (!atual) {
      res.status(404).json({ error: "Regra não encontrada" });
      return;
    }
    await prisma.$transaction(async (tx) => {
      await tx.slaKyriaRegra.delete({ where: { id: atual.id } });
      await criarEventoAuditoria(evento(req, EVENTOS_AUDITORIA.SLA_KYRIA_REGRA_EXCLUIDA, String(atual.id), `Regra de SLA ${dia(atual.vigenciaInicio)}`, { de: textoRegra(dadosDoBanco(atual)) }), tx);
    });
    res.json({ ok: true });
  } catch (error) {
    falha(res, error, "regra-excluir");
  }
});

configSlaKyriaRouter.post("/feriados", async (req: AuthenticatedRequest, res) => {
  try {
    const quando = lerData((req.body as Record<string, unknown>)?.data);
    const descricao = String((req.body as Record<string, unknown>)?.descricao ?? "").trim().slice(0, 120);
    if (!quando || !descricao) {
      res.status(400).json({ error: "Informe a data e a descrição do feriado" });
      return;
    }
    if (await prisma.slaKyriaFeriado.findUnique({ where: { data: data(quando) } })) {
      res.status(409).json({ error: "Já existe um feriado nessa data" });
      return;
    }
    await prisma.$transaction(async (tx) => {
      await tx.slaKyriaFeriado.create({ data: { data: data(quando), descricao } });
      await criarEventoAuditoria(evento(req, EVENTOS_AUDITORIA.SLA_KYRIA_FERIADO_INCLUIDO, quando, descricao, { data: quando, descricao }), tx);
    });
    res.status(201).json({ ok: true });
  } catch (error) {
    falha(res, error, "feriado-incluir");
  }
});

configSlaKyriaRouter.delete("/feriados/:data", async (req: AuthenticatedRequest, res) => {
  try {
    const quando = lerData(req.params.data);
    const atual = quando ? await prisma.slaKyriaFeriado.findUnique({ where: { data: data(quando) } }) : null;
    if (!quando || !atual) {
      res.status(404).json({ error: "Feriado não encontrado" });
      return;
    }
    await prisma.$transaction(async (tx) => {
      await tx.slaKyriaFeriado.delete({ where: { data: atual.data } });
      await criarEventoAuditoria(evento(req, EVENTOS_AUDITORIA.SLA_KYRIA_FERIADO_EXCLUIDO, quando, atual.descricao, { data: quando, descricao: atual.descricao }), tx);
    });
    res.json({ ok: true });
  } catch (error) {
    falha(res, error, "feriado-excluir");
  }
});
