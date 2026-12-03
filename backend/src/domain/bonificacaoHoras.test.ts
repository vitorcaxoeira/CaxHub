import assert from "node:assert/strict";
import { test } from "node:test";
import { horasDoMes } from "./bonificacaoHoras";

test("créditos do banco entram como extra no total, no ocioso e no %", () => {
  const h = horasDoMes({ trabalhadas: 10000, creditosBanco: 500, kyria: 2100 });
  assert.equal(h.minutosExtras, 500);
  assert.equal(h.minutosTotal, 10500);
  assert.equal(h.minutosOcioso, 8400);
  assert.equal(h.percentual, 20);
});

test("caso do Daniel em 11/2026: entram os 17:22 de crédito, sem descontar os 08:25 de débito", () => {
  const h = horasDoMes({ trabalhadas: 9527, creditosBanco: 1042, kyria: 7200 });
  assert.equal(h.minutosExtras, 1042);
  assert.equal(h.minutosTotal, 10569);
  assert.equal(h.minutosOcioso, 3369);
});

test("sem lançamento no banco ou sem crédito: total = trabalhadas", () => {
  assert.equal(horasDoMes({ trabalhadas: 600, creditosBanco: null, kyria: 0 }).minutosTotal, 600);
  assert.equal(horasDoMes({ trabalhadas: 600, creditosBanco: 0, kyria: 0 }).minutosExtras, 0);
});

test("Kyria acima do total deixa o ocioso negativo; sem total não há %", () => {
  assert.equal(horasDoMes({ trabalhadas: 100, creditosBanco: 0, kyria: 130.5 }).minutosOcioso, -30.5);
  assert.equal(horasDoMes({ trabalhadas: 0, creditosBanco: 0, kyria: 30 }).percentual, null);
});
