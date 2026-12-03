import assert from "node:assert/strict";
import { test } from "node:test";
import { comAcumulado, resumoDoBanco } from "./bonificacaoComprovante";

const LINHAS = [
  { minutos: 578, entra: true },
  { minutos: -41, entra: false },
  { minutos: 8, entra: true },
  // crédito sem situação de crédito (lançamento antigo sem código): aparece e mexe no saldo, mas não entra no cálculo
  { minutos: 30, entra: false },
];

test("resumo do banco: só o crédito que entra vira extra; o saldo soma todos os lançamentos", () => {
  assert.deepEqual(resumoDoBanco(LINHAS), { creditos: 586, debitos: 41, saldo: 575, extras: 586 });
  assert.deepEqual(resumoDoBanco([]), { creditos: 0, debitos: 0, saldo: 0, extras: 0 });
});

test("acumulado do comprovante soma só o que entra no cálculo", () => {
  assert.deepEqual(comAcumulado(LINHAS).map((l) => l.acumulado), [578, 578, 586, 586]);
});
