import assert from "node:assert/strict";
import { test } from "node:test";
import { planejarImportacao, type IndicadorArquivo, type IndicadorExistente, type RegraDados, type RegraExistente } from "./bonificacaoImportacao";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const FAIXAS = [{ limite: 10, pontos: 1 }, { limite: null, pontos: 0 }];
const regra = (inicio: string, fim: string | null = null, extra: Partial<RegraDados> = {}): RegraDados => ({ vigenciaInicio: d(inicio), vigenciaFim: fim ? d(fim) : null, valorBase: 400, idadeMeses: null, observacao: null, faixas: FAIXAS, ...extra });
const regraBd = (id: number, inicio: string, fim: string | null = null, usadaEmFechado = false, extra: Partial<RegraDados> = {}): RegraExistente => ({ id, usadaEmFechado, ...regra(inicio, fim, extra) });
const base = { descricao: null, fonte: "manual", unidade: "quantidade", sentido: "menor_melhor", ordem: 1, ativo: true };
const arq = (chave: string, regras: RegraDados[] = [], extra: Partial<IndicadorArquivo> = {}): IndicadorArquivo => ({ chave, nome: chave.toUpperCase(), ...base, regras, ...extra });
const bd = (id: number, chave: string, regras: RegraExistente[] = [], resultados = 0, extra: Partial<IndicadorExistente> = {}): IndicadorExistente => ({ id, chave, nome: chave.toUpperCase(), ...base, resultados, regras, ...extra });

test("mesclar: cria o que falta, atualiza o que muda, conta o que não mudou e nunca apaga", () => {
  const existentes = [bd(1, "rnc", [regraBd(10, "2026-01-01", "2026-06-30")]), bd(2, "so_no_processo", [], 0)];
  const arquivo = [arq("rnc", [regra("2026-01-01", "2026-06-30"), regra("2026-07-01")], { nome: "RNC contra a área" }), arq("pdi", [regra("2026-01-01")])];
  const p = planejarImportacao(existentes, arquivo, "mesclar");
  assert.deepEqual(p.operacoes.map((o) => o.tipo), ["atualizarIndicador", "criarRegra", "criarIndicador"]);
  assert.deepEqual(p.resumo, { indicadoresCriados: 1, indicadoresAtualizados: 1, indicadoresExcluidos: 0, indicadoresInativados: 0, regrasCriadas: 2, regrasAtualizadas: 0, regrasExcluidas: 0, semMudanca: 1 });
  assert.deepEqual(p.avisos, []);
});

test("arquivo igual ao processo não gera operação", () => {
  const p = planejarImportacao([bd(1, "rnc", [regraBd(10, "2026-01-01")])], [arq("rnc", [regra("2026-01-01")])], "substituir");
  assert.deepEqual(p.operacoes, []);
  assert.equal(p.resumo.semMudanca, 1);
});

test("indicador com resultados não muda de fonte/unidade/sentido: é ignorado com aviso; sem resultados, atualiza", () => {
  const diferente = arq("rnc", [], { fonte: "kyria_capacidade" });
  const comResultado = planejarImportacao([bd(1, "rnc", [], 3)], [diferente], "mesclar");
  assert.deepEqual(comResultado.operacoes, []);
  assert.match(comResultado.avisos[0], /rnc.*resultados.*ignorado/);
  const semResultado = planejarImportacao([bd(1, "rnc", [], 0)], [diferente], "mesclar");
  assert.equal(semResultado.operacoes[0].tipo, "atualizarIndicador");
});

test("regra usada em fechamento fechado: só vigência final e observação mudam", () => {
  const existentes = [bd(1, "rnc", [regraBd(10, "2026-01-01", null, true)], 5)];
  const mudaValor = planejarImportacao(existentes, [arq("rnc", [regra("2026-01-01", null, { valorBase: 500 })])], "mesclar");
  assert.deepEqual(mudaValor.operacoes, []);
  assert.match(mudaValor.avisos[0], /fechamento fechado/);
  const encerra = planejarImportacao(existentes, [arq("rnc", [regra("2026-01-01", "2026-12-31", { observacao: "encerrada" })])], "mesclar");
  assert.deepEqual(encerra.operacoes.map((o) => o.tipo), ["atualizarRegra"]);
  assert.deepEqual(encerra.avisos, []);
});

test("regra nova que cruza com outra vigência do indicador é ignorada com aviso", () => {
  const p = planejarImportacao([bd(1, "rnc", [regraBd(10, "2026-01-01")])], [arq("rnc", [regra("2026-01-01"), regra("2026-07-01")])], "mesclar");
  assert.deepEqual(p.operacoes, []);
  assert.match(p.avisos[0], /cruza/);
});

test("substituir: exclui o que não está no arquivo, inativa quem tem resultados e mantém regra já paga", () => {
  const existentes = [
    bd(1, "rnc", [regraBd(10, "2026-01-01", "2026-06-30", true), regraBd(11, "2026-07-01", null, false)], 4),
    bd(2, "sem_resultado", [regraBd(20, "2026-01-01")], 0),
    bd(3, "com_resultado", [], 7),
  ];
  const p = planejarImportacao(existentes, [arq("rnc", [regra("2026-09-01")])], "substituir");
  const tipos = p.operacoes.map((o) => o.tipo);
  assert.deepEqual(tipos, ["excluirRegra", "criarRegra", "excluirIndicador", "inativarIndicador"]);
  assert.equal((p.operacoes[0] as { id: number }).id, 11, "só a regra NÃO usada em fechado sai");
  assert.deepEqual([p.resumo.regrasExcluidas, p.resumo.regrasCriadas, p.resumo.indicadoresExcluidos, p.resumo.indicadoresInativados], [1, 1, 1, 1]);
  assert.equal(p.avisos.length, 2, "regra paga mantida + indicador inativado");
});

test("substituir: a exclusão da regra antiga libera a vigência para a nova", () => {
  const p = planejarImportacao([bd(1, "rnc", [regraBd(10, "2026-01-01")])], [arq("rnc", [regra("2026-03-01")])], "substituir");
  assert.deepEqual(p.operacoes.map((o) => o.tipo), ["excluirRegra", "criarRegra"]);
  assert.deepEqual(p.avisos, []);
});
