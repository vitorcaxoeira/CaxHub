import { test } from "node:test";
import assert from "node:assert/strict";
import { valorDaNota } from "./relatorioProdutividade";

const FIXO = { qtd: 150, valorMensal: 11004.5 };
const semExtras = { valorDeslocamento: 0, ferias: 0, bonificacao: 0 };

test("valorDaNota: contrato por hora = trabalhadas + deslocamento", () => {
  assert.equal(valorDaNota({ ...semExtras, valorTrabalhadas: 17308.86, valorDeslocamento: 79.04, fixo: null }), 17387.9);
});

test("valorDaNota: valor fixo ignora as horas trabalhadas, sejam zero ou acima do contrato", () => {
  assert.equal(valorDaNota({ ...semExtras, valorTrabalhadas: 0, fixo: FIXO }), 11004.5, "mês sem apontamento ainda rende o fixo");
  assert.equal(valorDaNota({ ...semExtras, valorTrabalhadas: 12609.93, fixo: FIXO }), 11004.5, "horas além do contrato não aumentam a nota");
});

test("valorDaNota: deslocamento, férias e bonificação somam em cima do fixo", () => {
  assert.equal(valorDaNota({ valorTrabalhadas: 5000, valorDeslocamento: 100.1, ferias: 200.2, bonificacao: 300.3, fixo: FIXO }), 11605.1);
});

test("valorDaNota: férias e bonificação somam no contrato por hora", () => {
  assert.equal(valorDaNota({ valorTrabalhadas: 1000, valorDeslocamento: 50, ferias: 200, bonificacao: 30, fixo: null }), 1280);
});
