import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Request } from "express";
import { condicoesColaborador, lerFiltro, lerMes, lerPessoa, primeiroDiaDoMes, somarMeses } from "./filtros";
import { mediaMensal, mesFechadoAte, resumoDosMeses, turnoverDoMes } from "./turnover";
import { agruparSemNomes, arred, hhmm, horas, media, mediana, noMes, pct, respostaDeOrigem, suprimir } from "./comum";
import { INDICADORES_QUADRO } from "./quadro";
import { iniciativaDaCausa } from "./dominios";
import { diasDoGozoNoPeriodo } from "./ferias";

const req = (query: Record<string, unknown>) => ({ query }) as unknown as Request;

test("filtro: período padrão são os 12 meses até hoje e datas inválidas são ignoradas", () => {
  const f = lerFiltro(req({ ate: "2026-10-09" }));
  assert.equal(f.ate, "2026-10-09");
  assert.equal(f.de, "2025-11-01");
  const ruim = lerFiltro(req({ de: "2026-02-30", ate: "ontem" }));
  assert.match(ruim.ate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(ruim.de <= ruim.ate);
});

test("filtro: início depois do fim é corrigido e recortes inválidos nunca viram SQL", () => {
  const f = lerFiltro(req({ de: "2026-12-01", ate: "2026-01-31", empresa: "1; DROP TABLE x", ccu: "A'B", cargo: "1:a b", local: "3" }));
  assert.equal(f.de, "2026-01-31");
  assert.equal(f.empresa, undefined);
  assert.equal(f.ccu, undefined);
  assert.equal(f.cargo, undefined);
  assert.equal(f.local, 3);
});

test("filtro: tipo de colaborador explícito vence o padrão da tela; sem ele, o padrão marca implícito", () => {
  const explicito = lerFiltro(req({ tipcol: "2,3" }), [1]);
  assert.deepEqual(explicito.tipcol, [2, 3]);
  assert.equal(explicito.tipcolImplicito, undefined);
  const implicito = lerFiltro(req({}), [1]);
  assert.deepEqual(implicito.tipcol, [1]);
  assert.equal(implicito.tipcolImplicito, true);
  const doTurnover = lerFiltro(req({}), [1, 2]);
  assert.deepEqual([doTurnover.tipcol, doTurnover.tipcolImplicito], [[1, 2], true]);
  assert.equal(lerFiltro(req({})).tipcol, undefined);
});

test("filtro: as condições de cadastro são parametrizadas", () => {
  const f = lerFiltro(req({ empresa: "1", tipcol: "1", ccu: "77205", cargo: "1:ANA" }));
  const sql = condicoesColaborador(f);
  assert.equal(typeof sql.sql, "string");
  assert.equal(sql.values.length, 5);
  assert.doesNotMatch(sql.sql, /77205|ANA/);
});

// Tabelas do espelho que são fatos (linhas que o Senior apaga e a varredura só marca). As de cadastro auxiliar (nomes de cargo, local,
// situação...) ficam de fora: servem de rótulo para o histórico.
const TABELAS_DE_FATOS = [
  "hcm_colaboradores", "hcm_situacao_ponto", "hcm_apuracao_ponto", "hcm_marcacoes", "hcm_lancamentos_bh", "hcm_afastamentos",
  "hcm_periodos_ferias", "hcm_programacao_ferias", "hcm_verbas_folha", "hcm_calculos_folha", "hcm_historico_salarial", "hcm_rescisoes",
  "hcm_verbas_rescisao",
];

test("nenhuma consulta do RH conta linha já removida no Senior", () => {
  assert.match(condicoesColaborador(lerFiltro(req({}))).sql, /c\.removido_em_senior IS NULL/);
  const fontes = readdirSync(__dirname)
    .filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))
    .map((n) => join(__dirname, n))
    .concat(join(__dirname, "../../routes/rh/index.ts"));
  const faltas: string[] = [];
  for (const arquivo of fontes) {
    const fonte = readFileSync(arquivo, "utf8");
    const usos = new Map<string, { tabela: string; alias: string; qtd: number }>();
    for (const [, tabela, alias] of fonte.matchAll(/\b(?:FROM|JOIN)\s+(hcm_[a-z_]+)(?:\s+([a-z]{1,4})\b)?/g)) {
      // Colaboradores: nas telas o filtro vem de condicoesColaborador (conferido acima); nas rotas, é conferido aqui.
      if (!TABELAS_DE_FATOS.includes(tabela) || (tabela === "hcm_colaboradores" && !arquivo.includes("routes"))) continue;
      assert.ok(alias, `${arquivo}: ${tabela} sem apelido`);
      const chave = `${tabela} ${alias}`;
      usos.set(chave, { tabela, alias, qtd: (usos.get(chave)?.qtd ?? 0) + 1 });
    }
    for (const u of usos.values()) {
      const filtros = fonte.split(`${u.alias}.removido_em_senior IS NULL`).length - 1;
      if (filtros < u.qtd) faltas.push(`${arquivo}: ${u.tabela} (${u.alias}) usada ${u.qtd}x, filtrada ${filtros}x`);
    }
  }
  assert.deepEqual(faltas, []);
});

test("datas: somar meses e primeiro dia do mês", () => {
  assert.equal(somarMeses("2026-03-31", -1), "2026-03-03"); // 31/03 - 1 mês cai em 03/03 (JS: 31/02 -> 03/03)
  assert.equal(somarMeses("2026-10-09", -11), "2025-11-09");
  assert.equal(primeiroDiaDoMes("2026-10-09"), "2026-10-01");
});

test("privacidade: grupos com menos de 3 pessoas viram 'Demais' sem valores, e o papel rh vê tudo", () => {
  const linhas = [
    { rotulo: "A", qtd: 8, valor: 100 },
    { rotulo: "B", qtd: 2, valor: 50 },
    { rotulo: "C", qtd: 1, valor: 30 },
  ];
  const agregado = suprimir(linhas, false, ["valor"]);
  assert.deepEqual(agregado.map((g) => g.rotulo), ["A", "Demais (grupos com menos de 3)"]);
  assert.equal(agregado[1].qtd, 3);
  assert.equal(agregado[1].valor, null);
  assert.equal(suprimir(linhas, true, ["valor"]).length, 3);
  // se a soma dos pequenos também for < 3, nem o "Demais" aparece (senão ele seria um indivíduo)
  assert.deepEqual(suprimir([{ rotulo: "A", qtd: 8 }, { rotulo: "B", qtd: 1 }], false).map((g) => g.rotulo), ["A"]);
});

test("percentual: sem base devolve null, não zero", () => {
  assert.equal(pct(1, 0), null);
  assert.equal(pct(1, 3, 1), 33.3);
});

test("causas de demissão: iniciativa", () => {
  assert.equal(iniciativaDaCausa(2), "empresa");
  assert.equal(iniciativaDaCausa(4), "empregado");
  assert.equal(iniciativaDaCausa(11), "empregado");
  assert.equal(iniciativaDaCausa(12), "contrato");
  assert.equal(iniciativaDaCausa(26), "acordo");
  assert.equal(iniciativaDaCausa(8), "outros");
  assert.equal(iniciativaDaCausa(null), "outros");
});

test("detalhe do turnover: só aceita mês do período, e a fórmula do mês", () => {
  const f = lerFiltro(req({ de: "2026-03-15", ate: "2026-11-20", local: "4" }));
  assert.equal(lerMes("2026-03", f), "2026-03");
  assert.equal(lerMes("2026-11", f), "2026-11");
  for (const ruim of [undefined, "", "2026-02", "2026-12", "2026-13", "2026-3", ["2026-03"], "2026-03-01"]) assert.equal(lerMes(ruim, f), null);
  assert.equal(turnoverDoMes({ hcIni: 29, hcFim: 31, adm: 3, desl: 1 }), 6.67);
  assert.equal(turnoverDoMes({ hcIni: 0, hcFim: 0, adm: 1, desl: 1 }), null);
});

test("turnover: último mês fechado até a data final", () => {
  assert.equal(mesFechadoAte("2026-10-31"), "2026-10");
  assert.equal(mesFechadoAte("2026-10-30"), "2026-09");
  assert.equal(mesFechadoAte("2028-02-29"), "2028-02");
  assert.equal(mesFechadoAte("2026-01-15"), "2025-12");
});

test("turnover: total do período e média simples dos meses com headcount", () => {
  const meses = [
    { headcountInicio: 48, headcountFim: 46, admissoes: 2, desligamentos: 4 },
    { headcountInicio: 46, headcountFim: 51, admissoes: 5, desligamentos: 0 },
    { headcountInicio: 0, headcountFim: 0, admissoes: 0, desligamentos: 0 },
  ];
  // jan 6,383% e fev 5,155%; o mês vazio não entra na média, mas entra no headcount médio do período
  assert.equal(mediaMensal(meses), 5.77);
  assert.deepEqual(resumoDosMeses(meses.slice(0, 2)), { admissoes: 7, desligamentos: 4, headcountMedio: 47.75, turnover: 11.52 });
  assert.equal(mediaMensal([meses[2]]), null);
  assert.equal(resumoDosMeses([]).turnover, null);
});

test("detalhe nominal: a pessoa não colide com o tipcol do filtro da tela", () => {
  const r = req({ tipcol: "1,3", pessoa: "1:1:42" });
  assert.deepEqual(lerFiltro(r).tipcol, [1, 3]);
  assert.deepEqual(lerPessoa(r.query.pessoa), { numemp: 1, tipcol: 1, numcad: 42 });
  for (const ruim of [undefined, "", "1:1", "1:1:x", ["1:1:42"], "1:1:42; DROP TABLE x"]) assert.equal(lerPessoa(ruim), null);
});

test("detalhe sem individual: agrupa por centro de custo, soma e suprime grupos pequenos", () => {
  const l = (nome: string, centroCusto: string | null, valor: number) => ({ nome, centroCusto, valor });
  const linhas = [l("A", "ERP", 10), l("B", "ERP", 5), l("C", "ERP", 1.255), l("D", "HCM", 3), l("E", null, 2), l("F", "", 1), l("G", "DHO", 7)];
  assert.deepEqual(agruparSemNomes(linhas, "centroCusto", ["valor"]), [
    { rotulo: "ERP", qtd: 3, valor: 16.26 },
    { rotulo: "Demais (grupos com menos de 3)", qtd: 4, valor: null },
  ]);
  const o = { tipoLinha: "x", formato: "int" as const, titulo: "t", subtitulo: "s", valor: 7, conta: [], nota: "", linhas };
  assert.equal(respostaDeOrigem(o, true, "centroCusto").linhas, linhas);
  const sem = respostaDeOrigem(o, false, "centroCusto");
  assert.equal(sem.linhas, null);
  assert.ok(!JSON.stringify(sem.agrupado).includes('"nome"'));
});

test("detalhe do quadro: lista fechada de indicadores, com todas as dimensões da tela", () => {
  for (const k of ["headcount", "mes", "porCargo", "porTempoDeCasa"]) assert.ok((INDICADORES_QUADRO as readonly string[]).includes(k));
  assert.ok(!(INDICADORES_QUADRO as readonly string[]).includes("extremos"));
});

test("detalhe: arredonda, tira mediana e média como a consulta da tela", () => {
  assert.equal(arred(4.105), 4.11);
  assert.equal(arred(-4.105), -4.11);
  assert.equal(mediana([4, 1, 3, 2]), 2.5);
  assert.equal(mediana([]), null);
  assert.equal(media([1, 2, 2]), 1.67);
});

test("detalhe: o mês corta o período do filtro nas pontas", () => {
  const f = { de: "2026-03-15", ate: "2026-11-20" };
  assert.deepEqual(noMes(f, "2026-03"), { de: "2026-03-15", ate: "2026-03-31" });
  assert.deepEqual(noMes(f, "2026-04"), { de: "2026-04-01", ate: "2026-04-30" });
  assert.deepEqual(noMes(f, "2026-11"), { de: "2026-11-01", ate: "2026-11-20" });
});

test("férias no período: conta só os dias do gozo que caem dentro de De e Até", () => {
  // Dentro, começa antes, termina depois, cobre o período todo, fora dos dois lados e encostando no limite.
  assert.equal(diasDoGozoNoPeriodo("2026-07-10", "2026-07-19", "2026-07-01", "2026-07-31"), 10);
  assert.equal(diasDoGozoNoPeriodo("2026-06-25", "2026-07-04", "2026-07-01", "2026-07-31"), 4);
  assert.equal(diasDoGozoNoPeriodo("2026-07-28", "2026-08-06", "2026-07-01", "2026-07-31"), 4);
  assert.equal(diasDoGozoNoPeriodo("2026-06-01", "2026-09-01", "2026-07-01", "2026-07-31"), 31);
  assert.equal(diasDoGozoNoPeriodo("2026-05-01", "2026-05-30", "2026-07-01", "2026-07-31"), 0);
  assert.equal(diasDoGozoNoPeriodo("2026-08-01", "2026-08-30", "2026-07-01", "2026-07-31"), 0);
  assert.equal(diasDoGozoNoPeriodo("2026-07-31", "2026-08-09", "2026-07-01", "2026-07-31"), 1);
  assert.equal(diasDoGozoNoPeriodo("2026-06-21", "2026-07-01", "2026-07-01", "2026-07-31"), 1);
});

test("filtro: situação do colaborador vira lista de inteiros, sem padrão, e entra no SQL parametrizada", () => {
  assert.equal(lerFiltro(req({})).situacao, undefined);
  assert.equal(lerFiltro(req({ situacao: "  " })).situacao, undefined);
  assert.deepEqual(lerFiltro(req({ situacao: "1,7,x,1.5,-2,99999" })).situacao, [1, 7]);
  const sem = condicoesColaborador(lerFiltro(req({})));
  const com = condicoesColaborador(lerFiltro(req({ situacao: "1,7" })));
  assert.match(com.sql, /c\.sitafa IN/);
  assert.equal(com.values.length, sem.values.length + 2);
  assert.doesNotMatch(sem.sql, /sitafa/);
});

test("horas: o backend manda precisão de minuto e hhmm usa a mesma regra do frontend", () => {
  assert.equal(horas(455), 7.5833); // 7h35: com 1 casa (6 min) viraria 7,6 = 07:36
  assert.equal(horas(null), 0);
  assert.equal(hhmm(horas(455)), "07:35");
  assert.equal(hhmm(horas(7500)), "125:00");
  assert.equal(hhmm(horas(-30)), "-00:30");
  assert.equal(hhmm(0), "00:00");
  assert.equal(hhmm(null), "—");
  assert.equal(hhmm(59.999), "60:00");
  // Toda soma de minutos inteiros volta ao mesmo minuto depois de ir e vir por horas decimais.
  for (const m of [1, 59, 61, 359, 1439, 98765]) assert.equal(Math.round(horas(m) * 60), m);
});
