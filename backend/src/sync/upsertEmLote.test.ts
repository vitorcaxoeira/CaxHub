import assert from "node:assert/strict";
import { test } from "node:test";
import { montarSetUpdate, montarStatement } from "./upsertEmLote";

const colunas = [
  { nome: "codemp", cast: "int" },
  { nome: "codpro", cast: "int" },
  { nome: "sitpro", cast: "int" },
  { nome: "stapro", cast: "int" },
  { nome: "hispro", cast: "text" },
];
const colunasPk = ["codemp", "codpro"];

test("sem colunasSoNaCriacao, todas as colunas fora da PK vão no DO UPDATE", () => {
  assert.deepEqual(montarSetUpdate({ colunas, colunasPk }), ['"sitpro" = EXCLUDED."sitpro"', '"stapro" = EXCLUDED."stapro"', '"hispro" = EXCLUDED."hispro"']);
});

test("colunasSoNaCriacao fica fora do DO UPDATE, mas continua no INSERT", () => {
  const opcoes = { tabela: "propostas", colunas, colunasPk, colunasSoNaCriacao: ["stapro", "hispro"] };
  const set = montarSetUpdate(opcoes);
  assert.deepEqual(set, ['"sitpro" = EXCLUDED."sitpro"']);
  const { sql, params } = montarStatement(opcoes, [{ chave: "1-1", valores: ["1", "1", "7", "3", "x"] }], colunas.map((c) => c.nome), set);
  assert.match(sql, /INSERT INTO "propostas" \("codemp", "codpro", "sitpro", "stapro", "hispro"\)/);
  assert.doesNotMatch(sql.split("DO UPDATE SET")[1], /"stapro"|"hispro"/);
  assert.deepEqual(params, ["1", "1", "7", "3", "x"]);
});

test("o carimbo de varredura continua no DO UPDATE", () => {
  const set = montarSetUpdate({ colunas, colunasPk, colunasSoNaCriacao: ["stapro"], carimbo: new Date() });
  assert.ok(set.includes('"visto_em_sync" = EXCLUDED."visto_em_sync"'));
  assert.ok(!set.some((x) => x.includes('"stapro"')));
});
