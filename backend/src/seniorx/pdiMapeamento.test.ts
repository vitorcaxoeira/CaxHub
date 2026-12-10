import { test } from "node:test";
import assert from "node:assert/strict";
import { colaboradoresDoNome, dataDoDia, dataHoraSenior, juntarObjetivos, lerRegistration, mapearObjetivo, mapearObjetivoDoFiltro } from "./pdiMapeamento";

// Amostra anonimizada do formato real (sondagem de 11/12/2026).
const ID_A = "048E40F82724438AB2CE8BA95A7C67ED";
const ID_B = "916D2193E80844ED87C3E0CB3C36188A";
const agora = new Date("2026-12-11T12:00:00Z");

test("lerRegistration: numemp/tipcol/numcad", () => {
  assert.deepEqual(lerRegistration("1/1/52"), { numemp: 1, tipcol: 1, numcad: 52 });
  assert.deepEqual(lerRegistration(" 2 / 1 / 7 "), { numemp: 2, tipcol: 1, numcad: 7 });
  assert.equal(lerRegistration("1-1-52"), null);
  assert.equal(lerRegistration(null), null);
});

test("colaboradoresDoNome: só nome idêntico (sem acento/caixa), homônimos voltam todos, sem repetir id", () => {
  const r = colaboradoresDoNome("Fulana de Tal", [
    { id: "A1", name: "FULANA DE TÁL", registration: "1/1/52" },
    { id: "A2", name: "Fulana de Tal Souza", registration: "1/1/53" },
    { id: "A3", name: "Fulana  de tal", registration: "x" },
    { id: "A1", name: "Fulana de Tal", registration: "1/1/52" },
  ]);
  assert.deepEqual(
    r.map((c) => [c.employeeId, c.chave?.numcad ?? null]),
    [
      ["A1", 52],
      ["A3", null],
    ]
  );
});

test("datas: dia sem fuso; data-hora sem fuso é Brasília; com fuso respeita", () => {
  assert.equal(dataDoDia("2026-06-30")?.toISOString(), "2026-06-30T00:00:00.000Z");
  assert.equal(dataDoDia("30/06/2026"), null);
  assert.equal(dataHoraSenior("2026-04-22T16:03:08.629686")?.toISOString(), "2026-04-22T19:03:08.629Z");
  assert.equal(dataHoraSenior("2026-04-22T16:03:08Z")?.toISOString(), "2026-04-22T16:03:08.000Z");
  assert.equal(dataHoraSenior(""), null);
});

test("mapearObjetivo: objetivo + ações, percentual com 2 casas, situação desconhecida vira NOT_STARTED", () => {
  const { objetivo, acoes } = mapearObjetivo(
    {
      id: ID_A,
      description: "Formação UCS - Trilha X",
      endDate: "2026-06-30",
      percentageOfAchievement: 33.3333,
      state: "IN_PROGRESS",
      from: { personId: "p", personName: "Gestor" },
      employeeSummary: { name: "Fulana de Tal" },
      lastUpdatedDate: "2026-04-22T16:03:08.629686",
      actions: [
        { id: ID_B, description: "Módulo 1", endDate: "2026-06-30", state: "NOT_STARTED", percentageOfAchievement: 0, lastUpdatedDate: "2026-04-22T16:02:54.374130" },
        { id: "", description: "sem id" },
        { id: "C3", description: "Módulo 2", state: "QUALQUER" },
      ],
    },
    { employeeId: "E1", nome: "Fulana de Tal", chave: { numemp: 1, tipcol: 1, numcad: 52 } },
    agora
  );
  assert.equal(objetivo.id, ID_A);
  assert.equal(objetivo.numcad, 52);
  assert.equal(objetivo.percentual, 33.33);
  assert.equal(objetivo.situacao, "IN_PROGRESS");
  assert.equal(objetivo.criadoPorNome, "Gestor");
  assert.equal(objetivo.prazo?.toISOString().slice(0, 10), "2026-06-30");
  assert.equal(acoes.length, 2);
  assert.equal(acoes[0].objetivoId, ID_A);
  assert.equal(acoes[0].percentual, 0);
  assert.equal(acoes[1].situacao, "NOT_STARTED");
});

test("mapearObjetivoDoFiltro e juntarObjetivos", () => {
  const f = mapearObjetivoDoFiltro({ id: ID_A, employeeName: "Fulana", fromName: "Gestor", situation: "CANCELLED", description: "Obj" }, null, agora);
  assert.equal(f.situacao, "CANCELLED");
  assert.equal(f.employeeId, "");
  assert.equal(f.numcad, null);
  const j = juntarObjetivos([{ id: "A", n: 1 }, { id: "B" }], [{ id: "A", n: 2 }, { id: "C" }, { semId: true }]);
  assert.deepEqual(
    j.map((o) => [o.id, o.n ?? null]),
    [
      ["A", 1],
      ["B", null],
      ["C", null],
    ]
  );
});
