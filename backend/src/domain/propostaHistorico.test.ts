import assert from "node:assert/strict";
import { test } from "node:test";
import { diffCamposProposta, lerCamposProposta, lerDataIso, lerRegistro, normalizarCamposAtuais } from "./propostaHistorico";

const base = { tipoId: 1, texto: "  Alinhado com o cliente  " };

test("registro mínimo: tipo e texto (aparado); sem alvos, consultores nem campos", () => {
  const r = lerRegistro(base);
  assert.ok(r.ok);
  assert.deepEqual(r.dados, { tipoId: 1, texto: "Alinhado com o cliente", alvos: [], consultores: [], campos: {} });
});

test("tipo e texto são obrigatórios; texto até 4000", () => {
  assert.equal(lerRegistro({ texto: "x" }).ok, false);
  assert.equal(lerRegistro({ tipoId: 1, texto: "   " }).ok, false);
  assert.equal(lerRegistro({ tipoId: 1, texto: "a".repeat(4001) }).ok, false);
  assert.equal(lerRegistro({ tipoId: 1, texto: "a".repeat(4000) }).ok, true);
});

test("alvos: tipo válido, identificador certo para o tipo e sem repetição", () => {
  assert.equal(lerRegistro({ ...base, alvos: [{ tipoAlvo: "item", seqite: 2 }, { tipoAlvo: "atividade", estruturaAtividadeId: 9 }] }).ok, true);
  assert.equal(lerRegistro({ ...base, alvos: [{ tipoAlvo: "item" }] }).ok, false);
  assert.equal(lerRegistro({ ...base, alvos: [{ tipoAlvo: "pasta" }] }).ok, false);
  assert.equal(lerRegistro({ ...base, alvos: [{ tipoAlvo: "outro", seqite: 1 }] }).ok, false);
  assert.equal(lerRegistro({ ...base, alvos: [{ tipoAlvo: "item", seqite: 2 }, { tipoAlvo: "item", seqite: 2 }] }).ok, false);
});

test("consultores: sem repetição, responsabilidade opcional e até 500", () => {
  const ok = lerRegistro({ ...base, consultores: [{ codfor: 5, responsabilidade: " Treinar " }, { codfor: 6 }] });
  assert.ok(ok.ok);
  assert.deepEqual(ok.dados.consultores, [{ codfor: 5, responsabilidade: "Treinar" }, { codfor: 6, responsabilidade: null }]);
  assert.equal(lerRegistro({ ...base, consultores: [{ codfor: 5 }, { codfor: 5 }] }).ok, false);
  assert.equal(lerRegistro({ ...base, consultores: [{ codfor: 5, responsabilidade: "a".repeat(501) }] }).ok, false);
});

test("campos da proposta: domínio, data e limite do histórico", () => {
  assert.equal(lerCamposProposta({ stapro: 9 }).ok, false);
  assert.equal(lerCamposProposta({ pripro: 4 }).ok, false);
  assert.equal(lerCamposProposta({ preent: "0002-01-01" }).ok, false);
  assert.equal(lerCamposProposta({ preent: "2026-02-30" }).ok, false);
  assert.equal(lerCamposProposta({ hispro: "a".repeat(1000) }).ok, false);
  const r = lerCamposProposta({ stapro: 3, pripro: null, preent: "2026-12-31", hispro: "  " });
  assert.ok(r.ok);
  assert.deepEqual(r.dados, { stapro: 3, pripro: null, preent: "2026-12-31", hispro: null });
});

test("lerDataIso exige AAAA-MM-DD real", () => {
  assert.equal(lerDataIso("2026-12-31"), "2026-12-31");
  assert.equal(lerDataIso("31/12/2026"), null);
  assert.equal(lerDataIso("2026-13-01"), null);
});

const atuais = { stapro: 1, pripro: 2, preent: new Date("2026-12-31T00:00:00.000Z"), hispro: "antigo" };

test("diff: só o que mudou, com rótulos de gente", () => {
  const d = diffCamposProposta(atuais, { stapro: 3, pripro: 2, preent: "2027-01-15" });
  assert.deepEqual(Object.keys(d.alteracoes).sort(), ["preent", "stapro"]);
  assert.equal(d.alteracoes.stapro.deRotulo, "Novo");
  assert.equal(d.alteracoes.stapro.paraRotulo, "Iniciada");
  assert.equal(d.alteracoes.preent.deRotulo, "31/12/2026");
  assert.equal(d.alteracoes.preent.paraRotulo, "15/01/2027");
  assert.equal(d.novos.stapro, 3);
  assert.equal((d.novos.preent as Date).toISOString(), "2027-01-15T00:00:00.000Z");
  assert.equal(d.algumaMudanca, true);
});

test("diff: campo ausente não mexe; mesmo valor não conta; null limpa", () => {
  assert.equal(diffCamposProposta(atuais, {}).algumaMudanca, false);
  assert.equal(diffCamposProposta(atuais, { preent: "2026-12-31", hispro: "antigo" }).algumaMudanca, false);
  const d = diffCamposProposta(atuais, { hispro: null, preent: null });
  assert.equal(d.novos.hispro, null);
  assert.equal(d.novos.preent, null);
  assert.equal(d.alteracoes.hispro.paraRotulo, "—");
});

test("o \"vazio\" do Senior (0, 31/12/1900, só espaço) vale como não informado", () => {
  const vazio = { stapro: 0, pripro: 0, preent: new Date("1900-12-31T00:00:00.000Z"), hispro: " " };
  assert.deepEqual(normalizarCamposAtuais(vazio), { stapro: null, pripro: null, preent: null, hispro: null });
  assert.equal(diffCamposProposta(vazio, {}).algumaMudanca, false);
  const d = diffCamposProposta(vazio, { stapro: 3 });
  assert.equal(d.alteracoes.stapro.deRotulo, "—");
  assert.equal(d.alteracoes.stapro.paraRotulo, "Iniciada");
});
