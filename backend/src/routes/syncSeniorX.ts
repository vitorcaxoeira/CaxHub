import { Router } from "express";
import { requireAuth, requireRole } from "../auth/middleware";
import { prisma } from "../db/prisma";
import { SENIORX_SYNC_JOBS } from "../seniorx/registry";
import { ModoSeniorX, resumoDaConexao, seniorx, seniorxChaveConfigurada, seniorxUsuarioConfigurado } from "../seniorx/client";
import { jobAtivo } from "../seniorx/jobAtivo";
import { proximaExecucao } from "../sync/cronUtils";

// Painel de administração dos jobs de sincronização Senior X -> CaxHub. Mesmo padrão de disparo "fire and forget" de syncKyria.ts.
// Só admin: a tela mostra a conexão (sempre sem senha, segredo ou token) e dispara logins na Senior X.
export const syncSeniorXRouter = Router();
syncSeniorXRouter.use(requireAuth, requireRole("admin"));

const jobsEmAndamento = new Set<string>();
let sincronizandoTodos = false;

function handleError(res: import("express").Response, error: unknown, label: string) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[sync-seniorx:${label}]`, message);
  res.status(500).json({ error: message });
}

syncSeniorXRouter.get("/", async (_req, res) => {
  try {
    const jobNames = SENIORX_SYNC_JOBS.map((j) => j.jobName);
    const logs = await prisma.syncLog.findMany({ where: { jobName: { in: jobNames } }, orderBy: { runAt: "desc" } });
    const ultimoPorJob = new Map<string, (typeof logs)[number]>();
    for (const log of logs) if (!ultimoPorJob.has(log.jobName)) ultimoPorJob.set(log.jobName, log);

    const contagens = await Promise.all(SENIORX_SYNC_JOBS.map((job) => job.contarRegistros()));
    const configs = await prisma.seniorxSyncConfig.findMany();
    const inativos = new Set(configs.filter((c) => !c.ativo).map((c) => c.jobName));
    const agora = new Date();

    res.json({
      sincronizandoTodos,
      conexao: resumoDaConexao(),
      jobs: SENIORX_SYNC_JOBS.map((job, indice) => {
        const ultimo = ultimoPorJob.get(job.jobName);
        return {
          jobName: job.jobName,
          displayName: job.displayName,
          path: job.path,
          modo: job.modo,
          modoConfigurado: job.modo === "usuario" ? seniorxUsuarioConfigurado() : seniorxChaveConfigurada(),
          ordemExecucao: indice + 1,
          ativo: !inativos.has(job.jobName),
          totalRegistros: contagens[indice],
          ultimaSincronizacao: ultimo?.runAt ?? null,
          ultimoStatus: ultimo?.status ?? null,
          ultimaMensagem: ultimo?.message ?? null,
          ultimaDuracaoMs: ultimo?.duracaoMs ?? null,
          proximaExecucao: proximaExecucao(job.cronExpr, agora),
          emAndamento: jobsEmAndamento.has(job.jobName),
        };
      }),
    });
  } catch (error) {
    handleError(res, error, "list");
  }
});

syncSeniorXRouter.patch("/:jobName/ativo", async (req, res) => {
  try {
    const job = SENIORX_SYNC_JOBS.find((j) => j.jobName === req.params.jobName);
    if (!job) {
      res.status(404).json({ error: "Job não encontrado" });
      return;
    }
    if (typeof req.body?.ativo !== "boolean") {
      res.status(400).json({ error: "Informe ativo (true/false)" });
      return;
    }
    await prisma.seniorxSyncConfig.upsert({ where: { jobName: job.jobName }, create: { jobName: job.jobName, ativo: req.body.ativo }, update: { ativo: req.body.ativo } });
    res.json({ jobName: job.jobName, ativo: req.body.ativo });
  } catch (error) {
    handleError(res, error, "ativo");
  }
});

syncSeniorXRouter.post("/:jobName/run", async (req, res) => {
  try {
    const job = SENIORX_SYNC_JOBS.find((j) => j.jobName === req.params.jobName);
    if (!job) {
      res.status(404).json({ error: "Job não encontrado" });
      return;
    }
    if (!(await jobAtivo(job.jobName))) {
      res.status(409).json({ error: "Tabela inativa — ative-a para sincronizar" });
      return;
    }
    if (sincronizandoTodos || jobsEmAndamento.has(job.jobName)) {
      res.status(409).json({ error: "Sincronização já em andamento" });
      return;
    }
    jobsEmAndamento.add(job.jobName);
    job
      .run()
      .catch((error) => console.error(`[sync-seniorx:${job.jobName}] falhou:`, error instanceof Error ? error.message : error))
      .finally(() => jobsEmAndamento.delete(job.jobName));
    res.status(202).json({ status: "iniciado" });
  } catch (error) {
    handleError(res, error, "run");
  }
});

syncSeniorXRouter.post("/run-all", async (_req, res) => {
  try {
    if (sincronizandoTodos || jobsEmAndamento.size > 0) {
      res.status(409).json({ error: "Já existe uma sincronização em andamento" });
      return;
    }
    sincronizandoTodos = true;
    (async () => {
      for (const job of SENIORX_SYNC_JOBS) {
        if (!(await jobAtivo(job.jobName))) continue;
        jobsEmAndamento.add(job.jobName);
        try {
          await job.run();
        } finally {
          jobsEmAndamento.delete(job.jobName);
        }
      }
    })()
      .catch((error) => console.error("[sync-seniorx:run-all] falhou:", error instanceof Error ? error.message : error))
      .finally(() => {
        sincronizandoTodos = false;
      });
    res.status(202).json({ status: "iniciado" });
  } catch (error) {
    handleError(res, error, "run-all");
  }
});

// "Testar conexão": faz o login do modo pedido (usuario | chave) e devolve só ok/mensagem e a validade. Nunca devolve token.
// Atenção: falha de login trava o usuário na Senior X; o cliente já se recusa a tentar de novo por 10 minutos depois de uma falha.
syncSeniorXRouter.post("/conexao/testar", async (req, res) => {
  const modo = req.body?.modo as ModoSeniorX;
  if (modo !== "usuario" && modo !== "chave") {
    res.status(400).json({ error: 'Informe modo ("usuario" ou "chave")' });
    return;
  }
  try {
    const { expiraEmS } = await seniorx.testarLogin(modo);
    res.json({ ok: true, modo, expiraEmDias: Math.round((expiraEmS / 86400) * 10) / 10 });
  } catch (error) {
    res.status(200).json({ ok: false, modo, mensagem: error instanceof Error ? error.message : String(error) });
  }
});
