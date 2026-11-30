import { test } from "node:test";
import assert from "node:assert/strict";
import { proximaExecucao } from "./cronUtils";

// Datas construídas no fuso do processo, o mesmo que a função usa.
const em = (h: number, m: number, s = 0) => new Date(2026, 10, 30, h, m, s);

test("proximaExecucao: diário — hoje se ainda não passou, amanhã se já passou", () => {
  assert.deepEqual(proximaExecucao("20 3 * * *", em(1, 0)), em(3, 20));
  assert.deepEqual(proximaExecucao("20 3 * * *", em(3, 20)), new Date(2026, 11, 1, 3, 20));
});

test("proximaExecucao: lista de minutos — a próxima marca desta hora", () => {
  const cron = "5,20,35,50 * * * *";
  assert.deepEqual(proximaExecucao(cron, em(9, 0)), em(9, 5));
  assert.deepEqual(proximaExecucao(cron, em(9, 5)), em(9, 20));
  assert.deepEqual(proximaExecucao(cron, em(9, 34, 59)), em(9, 35));
});

test("proximaExecucao: lista de minutos — depois da última marca vira a hora, inclusive o dia", () => {
  const cron = "5,20,35,50 * * * *";
  assert.deepEqual(proximaExecucao(cron, em(9, 50, 1)), em(10, 5));
  assert.deepEqual(proximaExecucao(cron, em(23, 59)), new Date(2026, 11, 1, 0, 5));
});
