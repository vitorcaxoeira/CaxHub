import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import {
  ColunaConsulta,
  condicoesDoCaminho,
  ErroEntradaConsulta,
  gruposSql,
  lerCaminhoConsulta,
  lerColunaDoGrupo,
  MAX_NIVEIS_GRUPO,
  respostaDoGrupo,
} from "./consultaColunas";

// Agrupamento da lista por colunas (11/12/2026, Certificações): caminho, coluna do nível e o SQL dos grupos.

const COLUNAS: ColunaConsulta[] = [
  { nome: "aluno", tipo: "texto", expr: Prisma.sql`x."aluno"`, obrigatoria: true },
  { nome: "situacao", tipo: "texto", expr: Prisma.sql`x."situacao"` },
  { nome: "validade", tipo: "data", expr: Prisma.sql`x."validade"` },
  { nome: "nota", tipo: "decimal", expr: Prisma.sql`x."nota"` },
  { nome: "tentativas", tipo: "inteiro", expr: Prisma.sql`(SELECT count(*) FROM t WHERE t.id = x.id)`, agregada: true },
];
const sql = (p: Prisma.Sql) => p.text.replace(/\s+/g, " ").trim();
const caminho = (v: unknown) => ({ caminho: JSON.stringify(v) });

test("caminho: só colunas declaradas e não agregadas, sem repetir, até o teto de níveis", () => {
  assert.deepEqual(lerCaminhoConsulta(COLUNAS, {}), []);
  assert.deepEqual(lerCaminhoConsulta(COLUNAS, caminho([{ coluna: "aluno", chave: "Ana" }, { coluna: "situacao", chave: null }])), [
    { coluna: "aluno", chave: "Ana" },
    { coluna: "situacao", chave: null },
  ]);
  assert.throws(() => lerCaminhoConsulta(COLUNAS, { caminho: "{quebrado" }), ErroEntradaConsulta);
  assert.throws(() => lerCaminhoConsulta(COLUNAS, caminho([{ coluna: "senha", chave: "x" }])), /desconhecida/);
  assert.throws(() => lerCaminhoConsulta(COLUNAS, caminho([{ coluna: "tentativas", chave: "1" }])), /não agrupa/);
  assert.throws(() => lerCaminhoConsulta(COLUNAS, caminho([{ coluna: "aluno", chave: "A" }, { coluna: "aluno", chave: "B" }])), /duas vezes/);
  assert.throws(() => lerCaminhoConsulta(COLUNAS, caminho([{ coluna: "aluno", chave: 5 }])), ErroEntradaConsulta);
  assert.throws(() => lerCaminhoConsulta(COLUNAS, caminho(Array.from({ length: MAX_NIVEIS_GRUPO + 1 }, () => ({ coluna: "aluno", chave: "A" })))), ErroEntradaConsulta);
});

test("coluna do nível: declarada, não agregada e fora do caminho", () => {
  assert.equal(lerColunaDoGrupo(COLUNAS, { coluna: "situacao" }, [{ coluna: "aluno", chave: "Ana" }]).nome, "situacao");
  assert.throws(() => lerColunaDoGrupo(COLUNAS, { coluna: "aluno" }, [{ coluna: "aluno", chave: "Ana" }]), /já está/);
  assert.throws(() => lerColunaDoGrupo(COLUNAS, { coluna: "tentativas" }, []), /não agrupa/);
  assert.throws(() => lerColunaDoGrupo(COLUNAS, {}, []), /desconhecida/);
});

test("condições do caminho: texto do valor como parâmetro (nunca no SQL); vazio vira IS NULL", () => {
  const [a, b] = condicoesDoCaminho(COLUNAS, [
    { coluna: "aluno", chave: "O'Brien; DROP TABLE x" },
    { coluna: "validade", chave: null },
  ]);
  assert.equal(sql(a), `(x."aluno")::text = $1`);
  assert.deepEqual(a.values, ["O'Brien; DROP TABLE x"]);
  assert.equal(sql(b), `(x."validade") IS NULL`);
});

test("SQL dos grupos: agrupa pela posição da subconsulta, resumo por grupo, ordem pedida com vazio por último, total à parte", () => {
  const montar = (sel: Prisma.Sql) => Prisma.sql`SELECT ${sel} FROM (SELECT 1) x WHERE ${Prisma.sql`x."situacao" = ${"Vencida"}`}`;
  const s = gruposSql(COLUNAS, [{ coluna: "nota", funcao: "media" }, { coluna: "aluno", funcao: "distintos" }], COLUNAS[0], montar, { direcao: "desc", limite: 50, deslocamento: 100 });
  const g = sql(s.grupos);
  assert.match(g, /^SELECT t\.g AS valor, t\.g::text AS chave, count\(\*\) AS linhas , .* AS a0 , .* AS a1 FROM \(SELECT x\."aluno" AS g,x\."nota" AS r0,x\."aluno" AS r1 FROM/);
  assert.match(g, /GROUP BY t\.g ORDER BY t\.g DESC NULLS LAST LIMIT \$\d+ OFFSET \$\d+$/);
  assert.deepEqual(s.grupos.values.slice(-2), [50, 100]);
  assert.match(sql(s.total), /^SELECT count\(\*\) AS grupos FROM \(SELECT 1 FROM \(SELECT x\."aluno" AS g FROM .*\) t GROUP BY t\.g\) z$/);
});

test("resposta do grupo: valor simples, chave em texto (ou null) e o resumo como no rodapé", () => {
  const r = respostaDoGrupo({ valor: new Date("2026-12-31T00:00:00Z"), chave: "2026-12-31 00:00:00+00", linhas: 3n, a0: new Prisma.Decimal("7.5") }, [{ coluna: "nota", funcao: "media" }]);
  assert.deepEqual(r, { valor: "2026-12-31T00:00:00.000Z", chave: "2026-12-31 00:00:00+00", linhas: 3, valores: { "nota:media": 7.5 } });
  assert.equal(respostaDoGrupo({ valor: null, chave: null, linhas: 2 }, []).chave, null);
});
