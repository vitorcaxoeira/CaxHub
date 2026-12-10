import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db/prisma";
import { executarVagas } from "./vagasSync";
import { executarRequisicoes } from "./requisicoesSync";
import { executarIndicadores } from "./indicadoresSync";

// Teste de INTEGRAÇÃO dos jobs da Senior X contra o Postgres LOCAL, com uma Senior de mentira (nada de rede, nenhuma senha). Só roda com
// PERMITIR_TESTE_DB=1 e banco em localhost. Todo dado de teste tem id com o prefixo TAG e é apagado no fim. Como a marcação de "removidas" age em
// TODA a tabela, o teste se recusa a rodar se já houver vagas reais lá.
const TAG = "TESTE-SENIORX-";
const permitido = process.env.PERMITIR_TESTE_DB === "1" && /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "");
const opcoes = { skip: permitido ? false : "defina PERMITIR_TESTE_DB=1 e use um banco em localhost" };

let vagasReaisNaTabela = 0;

async function limpar() {
  await prisma.seniorxVagaInterrupcao.deleteMany({ where: { vagaId: { startsWith: TAG } } });
  await prisma.seniorxVaga.deleteMany({ where: { id: { startsWith: TAG } } });
  await prisma.seniorxRequisicao.deleteMany({ where: { id: { startsWith: TAG } } });
  await prisma.seniorxIndicadorMes.deleteMany({ where: { ano: 1999 } });
  await prisma.seniorxTempoContratacao.deleteMany({ where: { rotulo: { startsWith: TAG } } });
  await prisma.seniorxFotoDiaria.deleteMany({ where: { data: new Date("1999-01-01T00:00:00.000Z") } });
}

before(async () => {
  if (!permitido) return;
  vagasReaisNaTabela = await prisma.seniorxVaga.count({ where: { id: { not: { startsWith: TAG } } } });
  if (vagasReaisNaTabela === 0) await limpar();
});
beforeEach(async () => {
  if (permitido && vagasReaisNaTabela === 0) await limpar();
});
after(async () => {
  if (permitido && vagasReaisNaTabela === 0) await limpar();
  await prisma.$disconnect();
});

const lista = (id: string, extra: object = {}) => ({ id: TAG + id, title: "Vaga " + id, location: "Matriz", requester: "Solicitante", createdDate: "2026-05-10T12:00:00Z", subscribes: 3, selecteds: 1, sla: "5 dias", unreadMessages: 0, code: 100, typeSituation: "X", fromRecruitment: false, filledPositions: 0, talentPool: false, ...extra });
const detalhe = (id: string, cargo = "Analista") => ({ id: TAG + id, typeReason: "REPLACEMENT", positions: 1, jobPosition: { id: "c1", name: cargo }, headOffice: { code: 1, name: "Soeltech" }, branchOffice: { code: 2, name: "Filial" }, employeeToReplace: { registerNumber: 55, person: { name: "Ex" } }, settingsStageModel: { id: "m", settingsStages: [{ id: "s1", name: "Triagem", sequence: 1, typeStage: "SCREENING" }] } });

function senior(cenario: { listas: Record<string, any[]>; semDetalhe?: string[]; listaFalha?: boolean }) {
  return {
    async listarTodasVagas(situacao: string) {
      if (cenario.listaFalha) throw new Error("Senior X recusou listVacancies");
      return cenario.listas[situacao] ?? [];
    },
    async detalheDaVaga(id: string) {
      if (cenario.semDetalhe?.includes(id)) throw new Error("403");
      return detalhe(id.replace(TAG, ""), "Cargo novo");
    },
    async interrupcoesDaVaga(id: string) {
      return [{ id: id + "-i1", vacancyId: id, dateWhen: "2026-08-01T10:00:00Z", suspended: true, comment: "Congelamento", type: "SUSPENSION" }];
    },
  };
}

test("vagas: grava lista, detalhe, etapas e suspensões; vaga sem detalhe entra só com a lista", opcoes, async (t) => {
  if (vagasReaisNaTabela > 0) return t.skip("já existem vagas reais na tabela");
  const cli = senior({ listas: { SUSPENDED: [lista("v1"), lista("v2")], FINALIZED: [lista("v3", { finalizationDate: "2026-09-01T00:00:00Z" })] }, semDetalhe: [TAG + "v2"] });
  const msg = await executarVagas(cli, prisma);
  assert.match(msg, /3 vagas, 1 sem detalhe, 3 suspensões, 0 removidas/);

  const v1 = await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v1" } });
  assert.equal(v1.situacao, "SUSPENDED");
  assert.equal(v1.cargo, "Cargo novo");
  assert.equal(v1.filialCodigo, 2);
  assert.equal(v1.substituidoMatricula, 55);
  assert.equal(v1.semDetalhe, false);
  assert.deepEqual(v1.etapas, [{ id: "s1", nome: "Triagem", ordem: 1, tipo: "SCREENING" }]);

  const v2 = await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v2" } });
  assert.equal(v2.semDetalhe, true);
  assert.equal(v2.cargo, null);
  assert.equal(v2.inscritos, 3);

  const v3 = await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v3" } });
  assert.equal(v3.situacao, "FINALIZED");
  assert.ok(v3.concluidaEm);
  assert.equal(await prisma.seniorxVagaInterrupcao.count({ where: { vagaId: { startsWith: TAG } } }), 3);
});

test("vagas: rodar de novo é idempotente (sem duplicar suspensões)", opcoes, async (t) => {
  if (vagasReaisNaTabela > 0) return t.skip("já existem vagas reais na tabela");
  const cli = senior({ listas: { SUSPENDED: [lista("v1"), lista("v2")], FINALIZED: [lista("v3")] }, semDetalhe: [TAG + "v2"] });
  await executarVagas(cli, prisma);
  await executarVagas(cli, prisma);
  assert.equal(await prisma.seniorxVaga.count({ where: { id: { startsWith: TAG } } }), 3);
  assert.equal(await prisma.seniorxVagaInterrupcao.count({ where: { vagaId: { startsWith: TAG } } }), 3);
});

test("vagas: a que sumiu da Senior é marcada como removida (nunca apagada); a que voltou é desmarcada", opcoes, async (t) => {
  if (vagasReaisNaTabela > 0) return t.skip("já existem vagas reais na tabela");
  await executarVagas(senior({ listas: { SUSPENDED: [lista("v1")], FINALIZED: [lista("v3")] } }), prisma);
  const msg = await executarVagas(senior({ listas: { SUSPENDED: [lista("v1")] } }), prisma);
  assert.match(msg, /1 removidas/);
  assert.ok((await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v3" } })).removidaEmSenior);
  assert.equal((await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v1" } })).removidaEmSenior, null);

  await executarVagas(senior({ listas: { SUSPENDED: [lista("v1")], FINALIZED: [lista("v3")] } }), prisma);
  assert.equal((await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v3" } })).removidaEmSenior, null);
});

test("vagas: se o detalhe falhar hoje, o detalhe gravado antes NÃO é apagado", opcoes, async (t) => {
  if (vagasReaisNaTabela > 0) return t.skip("já existem vagas reais na tabela");
  await executarVagas(senior({ listas: { SUSPENDED: [lista("v1")] } }), prisma);
  await executarVagas(senior({ listas: { SUSPENDED: [lista("v1", { subscribes: 9 })] }, semDetalhe: [TAG + "v1"] }), prisma);
  const v = await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v1" } });
  assert.equal(v.cargo, "Cargo novo");
  assert.equal(v.inscritos, 9);
  assert.equal(v.semDetalhe, true);
  assert.ok(Array.isArray(v.etapas));
});

test("vagas: se a LISTA falhar, o job falha e nada é marcado como removido", opcoes, async (t) => {
  if (vagasReaisNaTabela > 0) return t.skip("já existem vagas reais na tabela");
  await executarVagas(senior({ listas: { SUSPENDED: [lista("v1")] } }), prisma);
  await assert.rejects(() => executarVagas(senior({ listas: {}, listaFalha: true }), prisma), /recusou listVacancies/);
  assert.equal((await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v1" } })).removidaEmSenior, null);
});

test("vagas: lista vazia nas 4 situações não marca tudo como removido", opcoes, async (t) => {
  if (vagasReaisNaTabela > 0) return t.skip("já existem vagas reais na tabela");
  await executarVagas(senior({ listas: { SUSPENDED: [lista("v1")] } }), prisma);
  const msg = await executarVagas(senior({ listas: {} }), prisma);
  assert.match(msg, /0 vagas.*0 removidas/);
  assert.equal((await prisma.seniorxVaga.findUniqueOrThrow({ where: { id: TAG + "v1" } })).removidaEmSenior, null);
});

test("requisições: upsert por id, idempotente", opcoes, async () => {
  const cli = { listarRequisicoes: async () => [{ id: TAG + "r1", requester: "Gerente", jobPosition: { id: "c", name: "Analista", code: "AN" }, reason: "Aumento", createdAt: "2026-03-02T00:00:00Z", status: "APPROVED", sequenceStaffrequisitionVacancy: 3, createdByVacancyManagement: true }, { id: TAG + "r2", status: "DRAFT" }] };
  assert.match(await executarRequisicoes(cli, prisma), /2 requisições/);
  await executarRequisicoes({ listarRequisicoes: async () => [{ id: TAG + "r1", status: "CANCELED" }] }, prisma);
  assert.equal(await prisma.seniorxRequisicao.count({ where: { id: { startsWith: TAG } } }), 2);
  assert.equal((await prisma.seniorxRequisicao.findUniqueOrThrow({ where: { id: TAG + "r1" } })).status, "CANCELED");
});

test("indicadores: meses, trimestres e foto do dia; rodar 2x não duplica", opcoes, async () => {
  const cli = {
    vagasPorMes: async () => [{ month: "jan/1999", opened: 2, closed: 1, canceled: 0, balance: 3 }, { month: "lixo", opened: 9 }],
    tempoMedioDeContratacao: async () => [{ quarter: TAG + "T1", value: 12.3456, startDate: "1999-01-01", endDate: "1999-03-31" }],
    totaisDeVagasAbertas: async () => ({ vacancies: 3, replacement: 1, staffIncrease: 2 }),
    resumoDeCurriculos: async () => ({ resumes: 485, incompleteResumes: 323 }),
    contagemDeVagas: async () => ({ total: 69, inProgress: 0, suspended: 3, canceled: 29, finalized: 37 }),
  };
  // 01/01/1999 12:00 UTC = 09:00 no Brasil: a foto é do dia 1999-01-01.
  const agora = () => new Date("1999-01-01T12:00:00.000Z");
  assert.match(await executarIndicadores(cli, prisma, agora), /1 meses, 1 trimestres/);
  await executarIndicadores(cli, prisma, agora);
  assert.equal(await prisma.seniorxIndicadorMes.count({ where: { ano: 1999 } }), 1);
  assert.equal(await prisma.seniorxTempoContratacao.count({ where: { rotulo: { startsWith: TAG } } }), 1);
  const foto = await prisma.seniorxFotoDiaria.findUniqueOrThrow({ where: { data: new Date("1999-01-01T00:00:00.000Z") } });
  assert.equal(foto.totalVagas, 69);
  assert.equal(foto.curriculosIncompletos, 323);
  const q = await prisma.seniorxTempoContratacao.findFirstOrThrow({ where: { rotulo: { startsWith: TAG } } });
  assert.equal(q.dias.toString(), "12.35");
});
