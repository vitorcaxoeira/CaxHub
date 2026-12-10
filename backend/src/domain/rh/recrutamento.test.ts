import assert from "node:assert/strict";
import { test } from "node:test";
import { ComplementoInvalido, diaBr, diasDaVaga, lerComplemento, mesesDe, permanencia, rotuloMotivo, rotuloSla, taxaDeAceite } from "./recrutamento";

test("vaga concluída conta da abertura até a conclusão", () => {
  assert.equal(diasDaVaga(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-31T12:00:00Z"), new Date("2026-12-09T00:00:00Z")), 30);
});

test("vaga aberta conta da abertura até agora", () => {
  assert.equal(diasDaVaga(new Date("2026-12-01T00:00:00Z"), null, new Date("2026-12-09T10:00:00Z")), 8);
});

test("sem data de abertura não inventa prazo, e data futura não dá negativo", () => {
  assert.equal(diasDaVaga(null, null, new Date()), null);
  assert.equal(diasDaVaga(new Date("2026-12-20T00:00:00Z"), null, new Date("2026-12-09T00:00:00Z")), 0);
});

test("o dia da vaga é o de Brasília: 23h de 31/10 em Brasília ainda é outubro", () => {
  assert.equal(diaBr(new Date("2026-11-01T02:00:00Z")), "2026-10-31");
  assert.equal(diaBr(new Date("2026-11-01T03:00:00Z")), "2026-11-01");
  assert.equal(diaBr(null), null);
});

test("permanência de 3 meses: sim, não, em experiência e sem admissão", () => {
  assert.equal(permanencia("2026-01-05", null, "2026-12-10"), "Sim");
  assert.equal(permanencia("2026-01-05", "2026-02-10", "2026-12-10"), "Não");
  assert.equal(permanencia("2026-01-05", "2026-06-10", "2026-12-10"), "Sim", "saiu depois dos 90 dias: permaneceu os 3 meses");
  assert.equal(permanencia("2026-11-17", null, "2026-12-10"), "Em experiência");
  assert.equal(permanencia("2026-09-11", null, "2026-12-10"), "Sim", "90 dias completos no dia");
  assert.equal(permanencia(null, null, "2026-12-10"), null);
});

test("taxa de aceite como a planilha do DHO (19 de 22 = 86,4%); sem proposta não há taxa", () => {
  assert.equal(taxaDeAceite(22, 19), 86.4);
  assert.equal(taxaDeAceite(0, 0), null);
});

test("meses do período, inclusive o primeiro e o último incompletos", () => {
  assert.deepEqual(mesesDe({ de: "2025-11-15", ate: "2026-02-03" }), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  assert.deepEqual(mesesDe({ de: "2026-12-01", ate: "2026-12-31" }), ["2026-12"]);
});

test("motivo da Senior traduzido", () => {
  assert.equal(rotuloMotivo("REPLACEMENT"), "Substituição");
  assert.equal(rotuloMotivo("STAFF_INCREASE"), "Aumento de quadro");
  assert.equal(rotuloMotivo(null), "Não informado");
  assert.equal(rotuloSla("UNDEFINED"), "Sem prazo definido");
  assert.equal(rotuloSla("LATE"), "Atrasada");
  assert.equal(rotuloSla(null), "Sem prazo definido");
  assert.equal(rotuloSla("OUTRO"), "OUTRO");
});

test("complemento: aceita vazio, normaliza observação e recusa aceitas acima das feitas", () => {
  assert.deepEqual(lerComplemento({}), {
    propostasFeitas: null, propostasAceitas: null, indicacaoInterna: null, preenchidaInternamente: null, admitidoNumcad: null, observacao: null,
  });
  const ok = lerComplemento({ propostasFeitas: 2, propostasAceitas: 1, indicacaoInterna: true, preenchidaInternamente: false, admitidoNumcad: 79, observacao: "  ok  " });
  assert.equal(ok.observacao, "ok");
  assert.equal(ok.admitidoNumcad, 79);
  assert.throws(() => lerComplemento({ propostasFeitas: 1, propostasAceitas: 2 }), ComplementoInvalido);
  assert.throws(() => lerComplemento({ propostasAceitas: 1 }), ComplementoInvalido);
  assert.throws(() => lerComplemento({ propostasFeitas: -1 }), ComplementoInvalido);
  assert.throws(() => lerComplemento({ propostasFeitas: 1.5 }), ComplementoInvalido);
  assert.throws(() => lerComplemento({ indicacaoInterna: "sim" }), ComplementoInvalido);
  assert.throws(() => lerComplemento({ admitidoNumcad: "abc" }), ComplementoInvalido);
});
