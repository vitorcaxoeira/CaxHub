import assert from "node:assert/strict";
import { test } from "node:test";
import { lerChaveColaborador, sugerirColaboradorDoAluno } from "./vinculo";

const c = (numcad: number, nomfun: string, sitafa: number, tipcol = 1) => ({ numemp: 1, tipcol, numcad, nomfun, sitafa });

test("nome igual com uma matrícula só: alta", () => {
  const s = sugerirColaboradorDoAluno("Jéssica Teste", [c(1, "Jessica Teste", 1), c(2, "Outra Pessoa", 1)]);
  assert.equal(s?.item.numcad, 1);
  assert.equal(s?.confianca, "alta");
});

test("nome do relatório contido no do HCM: média", () => {
  const s = sugerirColaboradorDoAluno("Tuanny Exemplo", [c(2, "Tuanny Maisa Exemplo", 1)]);
  assert.equal(s?.item.numcad, 2);
  assert.equal(s?.confianca, "media");
});

test("duas matrículas da mesma pessoa: fica a única não demitida", () => {
  const s = sugerirColaboradorDoAluno("Priscila Teste", [c(10, "Priscila Teste", 7), c(34, "Priscila Teste", 1, 2)]);
  assert.equal(s?.item.numcad, 34);
  assert.equal(s?.confianca, "media");
  const contido = sugerirColaboradorDoAluno("Vanessa Teste", [c(86, "Vanessa Teste Ferreira", 7), c(51, "Vanessa Teste Ferreira", 1, 2)]);
  assert.equal(contido?.item.numcad, 51);
});

test("duas matrículas ativas ou nenhuma parecida: sem sugestão", () => {
  assert.equal(sugerirColaboradorDoAluno("Ana Teste", [c(1, "Ana Teste", 1), c(2, "Ana Teste", 1, 2)]), null);
  assert.equal(sugerirColaboradorDoAluno("Ana Teste", [c(1, "Ana Teste", 7), c(2, "Ana Teste", 7, 2)]), null);
  assert.equal(sugerirColaboradorDoAluno("Ninguém Aqui", [c(1, "Ana Teste", 1)]), null);
});

test("chave do colaborador", () => {
  assert.deepEqual(lerChaveColaborador("1:2:34"), { numemp: 1, tipcol: 2, numcad: 34 });
  assert.equal(lerChaveColaborador("1-2-34"), null);
  assert.equal(lerChaveColaborador(12), null);
});
