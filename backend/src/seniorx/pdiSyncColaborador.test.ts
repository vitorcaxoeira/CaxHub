import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MOTIVO_INTERROMPIDA, novoEstado, pararAtualizacao, type EstadoAtualizacaoBase } from "../sync/atualizacaoEtapas";
import { etapasPdiPessoal, executarPdiDoColaborador } from "./pdiSyncColaborador";

const CHAVE = { numemp: 1, tipcol: 1, numcad: 52 };
const PESSOA = { chave: CHAVE, nome: "Maria da Silva" };

function objetivo(id: string, acoes: string[] = []) {
  return { id, description: `Objetivo ${id}`, status: "IN_PROGRESS", actions: acoes.map((a) => ({ id: a, description: `Ação ${a}`, status: "NOT_STARTED" })) };
}

function fakes(opts: { busca?: any[] | Error; gravados?: string[]; validos?: any[]; pendentes?: any[] } = {}) {
  const cliente = {
    buscarColaboradorHcm: mock.fn(async () => {
      if (opts.busca instanceof Error) throw opts.busca;
      return opts.busca ?? [{ id: "emp-1", name: "Maria da Silva", registration: "1/1/52" }];
    }),
    objetivosPdiDoColaborador: mock.fn(async () => opts.validos ?? [objetivo("o1", ["a1", "a2"])]),
    objetivosPdiPendentes: mock.fn(async () => opts.pendentes ?? [objetivo("o1"), objetivo("o2")]),
  };
  const db = {
    seniorxPdiObjetivo: {
      findMany: mock.fn(async () => (opts.gravados ?? []).map((employeeId) => ({ employeeId }))),
      upsert: mock.fn(async () => ({})),
    },
    seniorxPdiAcao: {
      upsert: mock.fn(async () => ({})),
      updateMany: mock.fn(async () => ({ count: 0 })),
    },
  };
  return { cliente, db };
}

const estado = () => novoEstado<EstadoAtualizacaoBase>(etapasPdiPessoal(), {});
const rodar = (e: EstadoAtualizacaoBase, f: ReturnType<typeof fakes>, pessoa: { chave: typeof CHAVE; nome: string | null } = PESSOA) =>
  executarPdiDoColaborador(e, pessoa, f.cliente as any, f.db as any, () => new Date("2026-12-11T12:00:00Z"));

describe("executarPdiDoColaborador", () => {
  it("roda as 4 etapas e grava os objetivos sem repetir o que veio nas duas listas", async () => {
    const f = fakes();
    const e = estado();
    await rodar(e, f);
    assert.deepEqual(e.etapas.map((x) => x.status), ["ok", "ok", "ok", "ok"]);
    assert.equal(e.erro, null);
    assert.equal(f.db.seniorxPdiObjetivo.upsert.mock.callCount(), 2);
    assert.equal(f.db.seniorxPdiAcao.upsert.mock.callCount(), 2);
    assert.equal(f.db.seniorxPdiAcao.updateMany.mock.callCount(), 1);
    assert.ok(String(e.etapas[3].detalhe).includes("2 objetivo(s)"));
  });

  it("homônimo com outra matrícula não entra", async () => {
    const f = fakes({
      busca: [
        { id: "emp-1", name: "Maria da Silva", registration: "1/1/52" },
        { id: "emp-9", name: "Maria da Silva", registration: "1/1/99" },
      ],
    });
    await rodar(estado(), f);
    assert.equal(f.cliente.objetivosPdiDoColaborador.mock.callCount(), 1);
    assert.deepEqual(f.cliente.objetivosPdiDoColaborador.mock.calls.map((c) => (c.arguments as unknown[])[0]), ["emp-1"]);
  });

  it("sem cadastro na Senior: falha na primeira etapa e pula as demais", async () => {
    const f = fakes({ busca: [] });
    const e = estado();
    await rodar(e, f);
    assert.deepEqual(e.etapas.map((x) => x.status), ["erro", "pulada", "pulada", "pulada"]);
    assert.ok(String(e.erro).includes("Não encontramos"));
    assert.equal(f.db.seniorxPdiObjetivo.upsert.mock.callCount(), 0);
  });

  it("busca por nome falhou, mas o id já gravado pelo job segue", async () => {
    const f = fakes({ busca: new Error("timeout"), gravados: ["emp-1"] });
    const e = estado();
    await rodar(e, f);
    assert.equal(e.etapas[0].status, "ok");
    assert.ok(String(e.etapas[0].detalhe).includes("timeout"));
    assert.equal(e.etapas[3].status, "ok");
  });

  it("sem nome no HCM: não busca, usa o id gravado", async () => {
    const f = fakes({ gravados: ["emp-1"] });
    await rodar(estado(), f, { chave: CHAVE, nome: null });
    assert.equal(f.cliente.buscarColaboradorHcm.mock.callCount(), 0);
    assert.deepEqual(f.cliente.objetivosPdiDoColaborador.mock.calls.map((c) => (c.arguments as unknown[])[0]), ["emp-1"]);
  });

  it("Parar entre etapas: a etapa em curso termina, as seguintes são puladas sem erro e nada é gravado", async () => {
    const f = fakes();
    const e = estado();
    f.cliente.objetivosPdiDoColaborador.mock.mockImplementation(async () => {
      pararAtualizacao(e);
      return [objetivo("o1")];
    });
    await rodar(e, f);
    assert.deepEqual(e.etapas.map((x) => x.status), ["ok", "ok", "pulada", "pulada"]);
    assert.equal(e.etapas[2].detalhe, MOTIVO_INTERROMPIDA);
    assert.equal(e.erro, null);
    assert.equal(f.db.seniorxPdiObjetivo.upsert.mock.callCount(), 0);
  });
});
