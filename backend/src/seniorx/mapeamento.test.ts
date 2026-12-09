import { test } from "node:test";
import assert from "node:assert/strict";
import { mapearEtapas, mapearFotoDiaria, mapearIndicadorMes, mapearInterrupcao, mapearRequisicao, mapearTrimestre, mapearVaga, mesDoRotulo, paraData } from "./mapeamento";

const visto = new Date("2026-12-09T09:45:00.000Z");

// Formato real de listVacancies (SUSPENDED): sem finalizationDate; recruiter.person vem vazio.
const listaSuspensa = {
  id: "v-1",
  title: "Analista de Suporte",
  location: "Matriz",
  requester: "Fulano de Tal",
  createdDate: "2026-05-10T12:00:00Z",
  recruiter: { person: {}, excluded: false },
  subscribes: 18,
  selecteds: 4,
  sla: "12 dias",
  unreadMessages: 2,
  code: 215,
  typeSituation: "SUSPENDED",
  fromRecruitment: false,
  filledPositions: 0,
  talentPool: false,
};

// Formato real de getVacancy (recorte).
const detalhe = {
  id: "v-1",
  title: "Analista de Suporte",
  typeReason: "REPLACEMENT",
  justification: "Desligamento do titular",
  admissionDate: "2026-07-01T00:00:00Z",
  positions: 2,
  filledPositions: 1,
  requesterWorkstation: { employee: { person: { id: "p", name: "Fulano de Tal", username: "fulano" }, registerNumber: 1234, jobPosition: { id: "j", name: "Gerente" } } },
  jobPosition: { id: "cargo-9", name: "Analista de Suporte", code: "AS01" },
  workstationGroup: { id: "g", code: "TI-01", name: "Suporte" },
  headOffice: { id: "h", code: 1, name: "Soeltech" },
  branchOffice: { id: "b", code: 2, name: "Filial Sul" },
  department: { id: "d", code: "11", name: "Tecnologia" },
  employeeToReplace: { id: "e", person: { id: "p2", name: "Ex Colaborador" }, registerNumber: 777 },
  staffRequisition: "req-5",
  suspendedDays: 12,
  pcd: false,
  talentPool: false,
  settingsStageModel: {
    id: "m-1",
    settingsStages: [
      { id: "s2", name: "Entrevista", sequence: 2, typeStage: "INTERVIEW" },
      { id: "s1", name: "Triagem", sequence: 1, typeStage: "SCREENING" },
    ],
  },
};

test("mapearVaga junta lista e detalhe e usa a situação da lista consultada", () => {
  const v = mapearVaga(listaSuspensa, detalhe, "SUSPENDED", visto);
  assert.equal(v.id, "v-1");
  assert.equal(v.codigo, 215);
  assert.equal(v.situacao, "SUSPENDED");
  assert.equal(v.motivo, "REPLACEMENT");
  assert.equal(v.solicitante, "Fulano de Tal");
  assert.equal(v.solicitanteMatricula, 1234);
  assert.equal(v.cargo, "Analista de Suporte");
  assert.equal(v.empresaCodigo, 1);
  assert.equal(v.filialCodigo, 2);
  assert.equal(v.departamento, "Tecnologia");
  assert.equal(v.substituidoMatricula, 777);
  assert.equal(v.requisicaoId, "req-5");
  assert.equal(v.vagas, 2);
  assert.equal(v.preenchidas, 1);
  assert.equal(v.inscritos, 18);
  assert.equal(v.triados, 4);
  assert.equal(v.diasSuspensa, 12);
  assert.equal(v.semDetalhe, false);
  assert.equal(v.concluidaEm, null);
  assert.deepEqual(v.abertaEm, new Date("2026-05-10T12:00:00Z"));
  assert.deepEqual(v.vistoEmSync, visto);
});

test("recruiter.person vazio não vira nome", () => {
  assert.equal(mapearVaga(listaSuspensa, detalhe, "SUSPENDED", visto).recrutadorNome, null);
  const comNome = { ...listaSuspensa, recruiter: { person: { name: "Recrutadora" }, excluded: false } };
  assert.equal(mapearVaga(comNome, detalhe, "SUSPENDED", visto).recrutadorNome, "Recrutadora");
});

test("as etapas do modelo saem ordenadas pela sequência", () => {
  const v = mapearVaga(listaSuspensa, detalhe, "SUSPENDED", visto);
  assert.deepEqual(v.etapas?.map((e) => e.nome), ["Triagem", "Entrevista"]);
  assert.equal(v.modeloEtapasId, "m-1");
  assert.equal(mapearEtapas(undefined), null);
});

test("sem detalhe (getVacancy falhou) grava só a lista e marca semDetalhe", () => {
  const v = mapearVaga(listaSuspensa, null, "FINALIZED", visto);
  assert.equal(v.semDetalhe, true);
  assert.equal(v.situacao, "FINALIZED");
  assert.equal(v.titulo, "Analista de Suporte");
  assert.equal(v.cargo, null);
  assert.equal(v.etapas, null);
  assert.equal(v.inscritos, 18);
});

test("datas vazias ou inválidas viram null, nunca Invalid Date", () => {
  assert.equal(paraData(""), null);
  assert.equal(paraData("lixo"), null);
  assert.equal(paraData(undefined), null);
  assert.equal(paraData(12345), null);
  const v = mapearVaga({ ...listaSuspensa, createdDate: "lixo", finalizationDate: "" }, { ...detalhe, createdDate: undefined, admissionDate: "nao-e-data" }, "CANCELED", visto);
  assert.equal(v.abertaEm, null);
  assert.equal(v.concluidaEm, null);
  assert.equal(v.admissaoPrevista, null);
});

test("vaga sem título ganha um rótulo, não quebra o NOT NULL", () => {
  assert.equal(mapearVaga({ id: "x" }, null, "CANCELED", visto).titulo, "(sem título)");
});

test("mapearInterrupcao e mapearRequisicao usam os campos reais", () => {
  const i = mapearInterrupcao("v-1", { id: "i1", vacancyId: "v-1", dateWhen: "2026-08-01T10:00:00Z", suspended: true, comment: "Congelamento de contratações", type: "SUSPENSION" });
  assert.deepEqual(i, { id: "i1", vagaId: "v-1", quando: new Date("2026-08-01T10:00:00Z"), suspensa: true, tipo: "SUSPENSION", comentario: "Congelamento de contratações" });

  const r = mapearRequisicao(
    { id: "r1", requester: "Gerente", jobPosition: { id: "c", name: "Analista", code: "AN01" }, reason: "Aumento de quadro", createdAt: "2026-03-02T00:00:00Z", status: "APPROVED", sequenceStaffrequisitionVacancy: 14, createdByVacancyManagement: true },
    visto
  );
  assert.equal(r.cargoCodigo, "AN01");
  assert.equal(r.sequenciaVaga, 14);
  assert.equal(r.criadaPelaGestaoVagas, true);
  assert.deepEqual(r.criadaEm, new Date("2026-03-02T00:00:00Z"));
});

test("mesDoRotulo entende os 12 meses em português e descarta o que não for rótulo", () => {
  assert.deepEqual(mesDoRotulo("jan/2026"), { ano: 2026, mes: 1 });
  assert.deepEqual(mesDoRotulo("dez/2025"), { ano: 2025, mes: 12 });
  assert.deepEqual(mesDoRotulo("Ago/2026"), { ano: 2026, mes: 8 });
  assert.equal(mesDoRotulo("xyz/2026"), null);
  assert.equal(mesDoRotulo("2026-01"), null);
  assert.equal(mesDoRotulo(undefined), null);
});

test("mapearIndicadorMes usa o formato real; rótulo ruim descarta a linha", () => {
  assert.deepEqual(mapearIndicadorMes({ month: "mai/2026", closed: 1, canceled: 0, opened: 4, balance: 6 }), { ano: 2026, mes: 5, abertas: 4, fechadas: 1, canceladas: 0, saldo: 6 });
  assert.equal(mapearIndicadorMes({ month: "???", opened: 1 }), null);
});

test("mapearTrimestre arredonda os dias e descarta valor ou data inválidos", () => {
  const q = mapearTrimestre({ quarter: "out-dez/2026", value: 27.988715277777775, startDate: "2026-10-01", endDate: "2026-12-31" });
  assert.equal(q?.dias, 27.99);
  assert.equal(q?.rotulo, "out-dez/2026");
  assert.deepEqual(q?.inicio, new Date("2026-10-01"));
  assert.equal(mapearTrimestre({ quarter: "x", value: "27", startDate: "2026-10-01", endDate: "2026-12-31" }), null);
  assert.equal(mapearTrimestre({ quarter: "x", value: 1, startDate: "lixo", endDate: "2026-12-31" }), null);
});

test("mapearFotoDiaria junta os três agregados com os números reais do Analytics", () => {
  const f = mapearFotoDiaria("2026-12-09", { vacancies: 3, replacement: 1, staffIncrease: 2 }, { resumes: 485, incompleteResumes: 323 }, { total: 69, inProgress: 0, suspended: 3, canceled: 29, finalized: 37 });
  assert.deepEqual(f, {
    data: new Date("2026-12-09T00:00:00.000Z"),
    vagasAbertas: 3,
    aumentoQuadro: 2,
    substituicao: 1,
    curriculos: 485,
    curriculosIncompletos: 323,
    totalVagas: 69,
    emAndamento: 0,
    suspensas: 3,
    canceladas: 29,
    finalizadas: 37,
  });
  // Resposta vazia não quebra: tudo zero.
  assert.equal(mapearFotoDiaria("2026-12-09", undefined, undefined, undefined).totalVagas, 0);
});
