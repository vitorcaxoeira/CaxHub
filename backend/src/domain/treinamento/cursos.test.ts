import { test } from "node:test";
import assert from "node:assert/strict";
import { custoDoCurso, custoDasHoras, CursoInvalido, lerCurso, lerParticipante, numero, rateioDoCurso, valorHoraSugerido } from "./cursos";

const chave = (v: unknown) => {
  const m = typeof v === "string" ? /^(\d+):(\d+):(\d+)$/.exec(v) : null;
  return m ? { numemp: +m[1], tipcol: +m[2], numcad: +m[3] } : null;
};

test("lerCurso valida modalidade, datas e ano (a data de início manda no ano)", () => {
  const c = lerCurso({ nome: " NR01 ", modalidade: "online", inicio: "2026-03-10", fim: "2026-03-11", valorInscricao: "400,00", ano: 2020 });
  assert.equal(c.nome, "NR01");
  assert.equal(c.ano, 2026);
  assert.equal(c.valorInscricao, 400);
  assert.equal(c.valorViagem, 0);
  assert.throws(() => lerCurso({ nome: "x", modalidade: "hibrido", ano: 2026 }), CursoInvalido);
  assert.throws(() => lerCurso({ nome: "x", modalidade: "online" }), /ano/);
  assert.throws(() => lerCurso({ nome: "x", modalidade: "online", inicio: "2026-03-10", fim: "2026-03-01" }), /anterior/);
  assert.throws(() => lerCurso({ nome: "", modalidade: "online", ano: 2026 }), /nome/);
});

test("numero aceita formato brasileiro e recusa negativo", () => {
  assert.equal(numero("1.234,56", "v"), 1234.56);
  assert.equal(numero("R$ 838,80", "v"), 838.8);
  assert.equal(numero("153.89", "v"), 153.89);
  assert.equal(numero("", "v"), null);
  assert.throws(() => numero("-1", "v"), CursoInvalido);
});

test("lerParticipante exige colaborador e lê horas e valor ajustado", () => {
  const p = lerParticipante({ colaborador: "1:1:52", horas: "40", valorHoraAjustado: "67,67" }, chave);
  assert.deepEqual(p.colaborador, { numemp: 1, tipcol: 1, numcad: 52 });
  assert.equal(p.horas, 40);
  assert.equal(p.valorHoraAjustado, 67.67);
  assert.equal(p.concluido, true);
  assert.throws(() => lerParticipante({ horas: 1 }, chave), /colaborador/);
});

test("valor/hora sugerido: custo-hora do consultor primeiro, depois salário (mensalista ÷ horas do mês, 220 sem parâmetro; horista direto)", () => {
  assert.deepEqual(valorHoraSugerido({ custoConsultor: { valor: 67.67, competencia: "2026-12-01", origem: "pj_contrato" }, salario: { valor: 9999, tipsal: 1 }, horasMes: 200 }), {
    valor: 67.67,
    origem: "Custo-hora do consultor (contrato PJ, 12/2026)",
  });
  assert.deepEqual(valorHoraSugerido({ custoConsultor: null, salario: { valor: 4400, tipsal: 1 }, horasMes: null }), { valor: 20, origem: "Salário do HCM ÷ 220 h do mês" });
  assert.equal(valorHoraSugerido({ custoConsultor: null, salario: { valor: 4400, tipsal: 1 }, horasMes: 200 })?.valor, 22);
  assert.deepEqual(valorHoraSugerido({ custoConsultor: null, salario: { valor: 50, tipsal: 2 }, horasMes: null }), { valor: 50, origem: "Salário-hora do HCM (horista)" });
  assert.equal(valorHoraSugerido({ custoConsultor: null, salario: { valor: 0, tipsal: 1 }, horasMes: null }), null);
  assert.equal(valorHoraSugerido({ custoConsultor: null, salario: { valor: 3000, tipsal: 3 }, horasMes: null }), null);
});

test("custo do curso como a planilha: horas × valor/hora (ajustado por cima) + inscrição + viagem", () => {
  // Linhas reais da aba Treinamento 2026: Treinamento ERP X (Graci 40 h × 67,67; Jean 40 h × 63) e Reforma Tributária (Tuanny 4 h × 88,76 + 245).
  assert.equal(custoDasHoras({ horas: 40, valorHoraSugerido: 60.08, valorHoraAjustado: 63 }), 2520);
  const erpx = custoDoCurso({ valorInscricao: 0, valorViagem: 0, participantes: [{ horas: 40, valorHoraSugerido: 67.67, valorHoraAjustado: null }, { horas: 40, valorHoraSugerido: null, valorHoraAjustado: 63 }] });
  assert.deepEqual(erpx, { valorCurso: 0, horas: 80, custoHoras: 5226.8, investimento: 5226.8, pendentes: 0 });
  const reforma = custoDoCurso({ valorInscricao: 245, valorViagem: 0, participantes: [{ horas: 4, valorHoraSugerido: 88.76, valorHoraAjustado: null }] });
  assert.equal(reforma.investimento, 600.04);
  // Participante sem horas ou sem valor conta 0 e aparece como pendente (o "Preencher horas e valor/hora" da planilha).
  const summit = custoDoCurso({ valorInscricao: 0, valorViagem: 0, participantes: [{ horas: null, valorHoraSugerido: 30, valorHoraAjustado: null }] });
  assert.deepEqual(summit, { valorCurso: 0, horas: 0, custoHoras: 0, investimento: 0, pendentes: 1 });
});

test("rateio do curso entre participantes", () => {
  assert.equal(rateioDoCurso({ valorInscricao: 838.8, valorViagem: 0 }, 4), 209.7);
  assert.equal(rateioDoCurso({ valorInscricao: 100, valorViagem: 50 }, 0), 0);
});
