import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Request } from "express";
import { condicoesColaborador, lerFiltro } from "./rh/filtros";
import { filtroBancoDoMesSql, filtroPontoTrabalhadoSql } from "./bonificacaoHoras";
import { lerCategorias, montarCategorias } from "./hcmCategoriasIgnoradas";

const TABELA = /rh_categorias_esocial_ignoradas/;

test("a regra de categoria ignorada entra no filtro das telas de Pessoas e nas horas do ponto e do banco", () => {
  assert.match(condicoesColaborador(lerFiltro({ query: {} } as unknown as Request)).sql, TABELA);
  assert.match(filtroPontoTrabalhadoSql(1, 1, 1, "2026-01-01", "2026-02-01").sql, TABELA);
  assert.match(filtroBancoDoMesSql(1, 1, 1, "2026-01-01", "2026-02-01").sql, TABELA);
});

test("tela de configuração: dicionário, base e marcadas aparecem juntos", () => {
  const r = montarCategorias(
    [{ keynam: "9999", valkey: "Não se aplica " }, { keynam: "101", valkey: "Empregado - Geral" }],
    [{ cateso: 0, colaboradores: 7, ativos: 6, consultores: 0 }, { cateso: 9999, colaboradores: 58, ativos: 27, consultores: 46 }, { cateso: null, colaboradores: 2, ativos: 1, consultores: 0 }],
    [9999, 555]
  );
  assert.deepEqual(r.categorias.map((c) => [c.cateso, c.descricao, c.colaboradores, c.ignorada]), [
    [0, null, 7, false],
    [101, "Empregado - Geral", 0, false],
    [555, null, 0, true],
    [9999, "Não se aplica", 58, true],
  ]);
  assert.equal(r.semCategoria, 2);
});

test("tela de configuração: só aceita lista de códigos inteiros", () => {
  assert.deepEqual(lerCategorias([9999, 101, 9999]), [9999, 101]);
  assert.deepEqual(lerCategorias([]), []);
  for (const ruim of [undefined, null, "101", [101, "9999"], [1.5], [-1], [100000]]) assert.equal(lerCategorias(ruim), null);
});

// Dado de pessoa do HCM: o cadastro e os fatos.
const LEITURA = /\b(?:FROM|JOIN)\s+hcm_(colaboradores|situacao_ponto|apuracao_ponto|marcacoes|lancamentos_bh|afastamentos|periodos_ferias|programacao_ferias|verbas_folha|calculos_folha|historico_salarial|rescisoes|verbas_rescisao|contabilizacao_folha)\b/g;
const APLICA = /(categoriaNaoIgnoradaSql\(|colaboradorNaoIgnoradoSql\(|colaboradorIgnoradoSql\(|filtroPontoTrabalhadoSql\(|filtroBancoDoMesSql\(|bancoDoMesSql\()/;

// Fora de domain/rh, cada leitura é declarada aqui: `leituras` no arquivo e por que ele está coberto. Consulta nova sobre dado de pessoa
// muda a contagem e quebra o teste: aplique a regra (hcmCategoriasIgnoradas.ts) e atualize a linha.
const DECLARADAS: Record<string, { leituras: number; nota: string }> = {
  "domain/bonificacaoApuracao.ts": { leituras: 1, nota: "filtroPontoTrabalhadoSql" },
  "domain/bonificacaoComprovante.ts": { leituras: 2, nota: "filtros do ponto e do banco" },
  "domain/bonificacaoHoras.ts": { leituras: 1, nota: "bancoDoMesSql usa filtroBancoDoMesSql" },
  "domain/custoHoraJob.ts": { leituras: 1, nota: "contabilização da folha" },
  "domain/hcmCategoriasIgnoradas.ts": { leituras: 2, nota: "a própria regra e a contagem da tela de configuração, que mostra todos" },
  "domain/treinamento/importacao.ts": { leituras: 1, nota: "seletor de vínculo do aluno: marcado, não escondido, e nunca sugerido" },
  "domain/treinamento/pdiDados.ts": { leituras: 1, nota: "PDIs da equipe: categoria ignorada fica fora do painel" },
  "routes/analisesKyria.ts": { leituras: 2, nota: "vínculo CLT e ponto" },
  "routes/bonificacao.ts": { leituras: 1, nota: "filtroPontoTrabalhadoSql" },
  "routes/consultoresVinculos.ts": { leituras: 1, nota: "lista marcada, não escondida" },
  // Sem a regra: max(datlan) e contagem de linhas importadas (situação da carga) e a origem de um custo já gravado.
  "routes/custoHora.ts": { leituras: 5, nota: "usadas e movimento aplicam; carga, último mês e origem não" },
  // Seletor de colaboradores marcado; as outras 3 só dão o nome de quem já está num registro do Treinamento (aluno, certificação, participante).
  "routes/treinamento.ts": { leituras: 4, nota: "seletor marca a categoria ignorada; nomes de registros do Treinamento não" },
};

function fontes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? fontes(join(dir, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [join(dir, e.name)] : []
  );
}

test("nenhuma leitura de dado de pessoa do HCM escapa da regra sem ser declarada", () => {
  const src = join(__dirname, "..");
  const achadas: Record<string, number> = {};
  for (const arquivo of [...fontes(join(src, "domain")), ...fontes(join(src, "routes"))]) {
    const nome = relative(src, arquivo).split("\\").join("/");
    const fonte = readFileSync(arquivo, "utf8");
    const leituras = [...fonte.matchAll(LEITURA)].length;
    if (!leituras) continue;
    // Telas de Pessoas: todas passam por condicoesColaborador, conferido acima.
    if (nome.startsWith("domain/rh/")) {
      assert.match(fonte, /condicoesColaborador\(/, `${nome}: lê dado de pessoa sem o filtro único do RH`);
      continue;
    }
    if (nome === "routes/rh/index.ts") {
      const cadastro = [...fonte.matchAll(/\bFROM\s+hcm_colaboradores\b/g)].length;
      assert.equal(fonte.split("AND ${contado}").length - 1, cadastro, `${nome}: opção de filtro sem o recorte de categoria`);
      continue;
    }
    assert.match(fonte, APLICA, `${nome}: lê dado de pessoa do HCM sem a regra de categoria ignorada`);
    achadas[nome] = leituras;
  }
  assert.deepEqual(achadas, Object.fromEntries(Object.entries(DECLARADAS).map(([k, v]) => [k, v.leituras])));
});
