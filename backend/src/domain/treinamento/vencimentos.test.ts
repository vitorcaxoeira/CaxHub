import assert from "node:assert/strict";
import { test } from "node:test";
import { marcoAAvisar, marcoDoDia, mensagemDeAviso } from "./vencimentos";

test("marco do dia: 60, 30, no dia e vencida há pouco; longe ou vencida há muito = nada", () => {
  const hoje = "2026-12-10";
  assert.equal(marcoDoDia("2027-03-01", hoje), null);
  assert.equal(marcoDoDia("2027-02-08", hoje), 60);
  assert.equal(marcoDoDia("2026-12-31", hoje), 30);
  assert.equal(marcoDoDia("2026-12-10", hoje), 0);
  assert.equal(marcoDoDia("2026-11-20", hoje), 0);
  assert.equal(marcoDoDia("2026-10-01", hoje), null);
});

test("cada marco é avisado uma vez por validade; validade nova recomeça", () => {
  const hoje = "2026-12-10";
  assert.equal(marcoAAvisar({ validade: "2026-12-31", alertaDias: null, alertaValidade: null }, hoje), 30);
  assert.equal(marcoAAvisar({ validade: "2026-12-31", alertaDias: 30, alertaValidade: "2026-12-31" }, hoje), null);
  assert.equal(marcoAAvisar({ validade: "2026-12-31", alertaDias: 60, alertaValidade: "2026-12-31" }, hoje), 30);
  assert.equal(marcoAAvisar({ validade: "2026-12-31", alertaDias: 0, alertaValidade: "2024-12-31" }, hoje), 30);
  assert.equal(marcoAAvisar({ validade: "2026-12-31", alertaDias: 30, alertaValidade: "2026-12-31" }, "2026-12-31"), 0);
});

test("mensagem agrupada cabe no sino", () => {
  const itens = Array.from({ length: 171 }, (_, i) => ({ pessoa: `Pessoa Com Nome Bem Comprido ${i % 25}`, trilha: `Trilha ${i}`, validade: "2026-12-31" }));
  const m = mensagemDeAviso(30, itens, false);
  assert.ok(m.length <= 500, `${m.length}`);
  assert.match(m, /^171 certificações da equipe vencem em até 30 dias: Pessoa Com Nome Bem Comprido 0 7/);
  assert.match(m, /e mais \d+/);
  const meu = mensagemDeAviso(0, [{ pessoa: "Ana", trilha: "Compras", validade: "2026-12-10" }], true);
  assert.equal(meu, "Sua certificação venceu: Compras (10/12/2026). Veja em Treinamento › Certificações.");
});
