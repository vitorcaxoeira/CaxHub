import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { esperaDoAutomatico, INTERVALO_MINIMO_AUTOMATICO_MS, MOTIVO_INTERROMPIDA, novoEstado, pararAtualizacao, registrarFimDoLote, type EstadoAtualizacaoBase } from "../sync/atualizacaoEtapas";
import { etapasIniciaisDoLote, executarPdiDaEquipe, unidadesDoLote, type EscopoLote } from "./pdiSyncEquipe";

const ANA = { chave: { numemp: 1, tipcol: 1, numcad: 10 }, nome: "Ana Souza" };
const BIA = { chave: { numemp: 1, tipcol: 1, numcad: 20 }, nome: "Bia Lima" };
const CAU = { chave: { numemp: 1, tipcol: 1, numcad: 30 }, nome: "Cau Reis" };
const FILTRO = [
  { id: "o1", employeeName: "Ana Souza", status: "IN_PROGRESS", description: "A" },
  { id: "o2", employeeName: "Bia Lima", status: "IN_PROGRESS", description: "B" },
  { id: "o3", employeeName: "Bia Lima", status: "CANCELLED", description: "B cancelado" },
  { id: "o9", employeeName: "Fora do Time", status: "IN_PROGRESS", description: "X" },
];
const REGISTRO: Record<string, string> = { "Ana Souza": "1/1/10", "Bia Lima": "1/1/20", "Cau Reis": "1/1/30", "Fora do Time": "1/1/99" };

function fakes(opts: { falhaEm?: string; aoLer?: (nome: string) => void } = {}) {
  const cliente = {
    listarObjetivosPdi: mock.fn(async () => FILTRO),
    buscarColaboradorHcm: mock.fn(async (nome: string) => {
      opts.aoLer?.(nome);
      if (nome === opts.falhaEm) throw new Error("timeout");
      return [{ id: `emp-${nome}`, name: nome, registration: REGISTRO[nome] }];
    }),
    objetivosPdiDoColaborador: mock.fn(async (emp: string) => FILTRO.filter((f) => `emp-${f.employeeName}` === emp && f.status !== "CANCELLED").map((f) => ({ id: f.id, description: f.description, status: f.status }))),
    objetivosPdiPendentes: mock.fn(async () => []),
  };
  const upserts: string[] = [];
  const db = {
    seniorxPdiObjetivo: {
      findMany: mock.fn(async () => []),
      upsert: mock.fn(async (a: any) => {
        upserts.push(a.where.id);
        return {};
      }),
    },
    seniorxPdiAcao: { upsert: mock.fn(async () => ({})), updateMany: mock.fn(async () => ({ count: 0 })) },
  };
  return { cliente, db, upserts };
}

const rodar = (estado: EstadoAtualizacaoBase, escopo: EscopoLote, f: ReturnType<typeof fakes>) =>
  executarPdiDaEquipe(estado, escopo, f.cliente as any, f.db as any, () => new Date("2026-12-11T12:00:00Z"));
const estado = () => novoEstado<EstadoAtualizacaoBase>(etapasIniciaisDoLote(), {});

describe("unidadesDoLote", () => {
  it("gestor: só quem do time tem PDI (nome no filtro ou PDI gravado)", () => {
    const u = unidadesDoLote({ todos: false, pessoas: [CAU, BIA, ANA] }, FILTRO, new Set(["1:1:30"]));
    assert.deepEqual(
      u.map((x) => x.nome),
      ["Ana Souza", "Bia Lima", "Cau Reis"]
    );
    assert.deepEqual(unidadesDoLote({ todos: false, pessoas: [CAU] }, FILTRO, new Set()), []);
  });
  it("todos: cada nome do filtro uma vez, sem matrícula", () => {
    const u = unidadesDoLote({ todos: true, pessoas: [] }, FILTRO, new Set());
    assert.deepEqual(
      u.map((x) => [x.nome, x.chave]),
      [
        ["Ana Souza", null],
        ["Bia Lima", null],
        ["Fora do Time", null],
      ]
    );
  });
});

describe("executarPdiDaEquipe", () => {
  it("gestor: uma etapa por pessoa e os cancelados do time pela situação do filtro; quem é de fora não entra", async () => {
    const f = fakes();
    const e = estado();
    await rodar(e, { todos: false, pessoas: [ANA, BIA, CAU] }, f);
    assert.deepEqual(
      e.etapas.map((x) => [x.rotulo, x.status]),
      [
        ["Quem tem PDI na Senior X", "ok"],
        ["Ana Souza", "ok"],
        ["Bia Lima", "ok"],
        ["Situação dos demais objetivos", "ok"],
      ]
    );
    assert.equal(e.erro, null);
    assert.deepEqual(f.upserts.sort(), ["o1", "o2", "o3"]);
  });

  it("falha de uma pessoa não para as outras e o lote termina com falha", async () => {
    const f = fakes({ falhaEm: "Ana Souza" });
    const e = estado();
    await rodar(e, { todos: true, pessoas: [] }, f);
    assert.deepEqual(
      e.etapas.map((x) => x.status),
      ["ok", "erro", "ok", "ok", "ok"]
    );
    assert.equal(e.erro, "1 de 3 pessoa(s) com falha");
  });

  it("Parar entre pessoas: a em curso termina, as demais e a última etapa são puladas sem erro", async () => {
    const e = estado();
    const f = fakes({ aoLer: (nome) => nome === "Ana Souza" && pararAtualizacao(e) });
    await rodar(e, { todos: true, pessoas: [] }, f);
    assert.deepEqual(
      e.etapas.map((x) => x.status),
      ["ok", "ok", "pulada", "pulada", "pulada"]
    );
    assert.equal(e.etapas[4].detalhe, MOTIVO_INTERROMPIDA);
    assert.equal(e.erro, null);
  });

  it("filtro falhou: nenhuma pessoa é lida", async () => {
    const f = fakes();
    f.cliente.listarObjetivosPdi.mock.mockImplementation(async () => {
      throw new Error("401");
    });
    const e = estado();
    await rodar(e, { todos: true, pessoas: [] }, f);
    assert.deepEqual(
      e.etapas.map((x) => x.status),
      ["erro", "pulada"]
    );
    assert.equal(f.cliente.buscarColaboradorHcm.mock.callCount(), 0);
  });
});

describe("esperaDoAutomatico", () => {
  it("libera depois do mínimo, contando do que terminou por último (gravado ou lote deste processo)", async () => {
    const agora = Date.parse("2026-12-11T12:00:00Z");
    assert.equal(await esperaDoAutomatico("t1", async () => null, () => agora), 0);
    assert.equal(await esperaDoAutomatico("t1", async () => new Date(agora - 4 * 60_000).toISOString(), () => agora), INTERVALO_MINIMO_AUTOMATICO_MS - 4 * 60_000);
    const e = novoEstado<EstadoAtualizacaoBase>([], {});
    e.terminouEm = new Date(agora - 60_000).toISOString();
    registrarFimDoLote("t2", e);
    assert.equal(await esperaDoAutomatico("t2", async () => null, () => agora), INTERVALO_MINIMO_AUTOMATICO_MS - 60_000);
  });
});
