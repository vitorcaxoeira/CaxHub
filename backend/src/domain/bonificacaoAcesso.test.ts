import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import { codforsEnquadraveis, departamentosEnquadraveis, escopoLinhasSql, gereAlgumProcesso, geridoSql, podeGerirProcesso, podeVerResultado, temAcessoBonificacao, type EscopoBonificacao } from "./bonificacaoAcesso";

// Escopo mínimo: só os campos que as funções puras leem (nenhuma delas toca no banco).
function escopo(parcial: { geridos: number[] | null; proprio?: number | null; administra?: boolean }): EscopoBonificacao {
  return {
    userId: 1,
    role: parcial.administra ? "administrativo" : "consultoria",
    administra: parcial.administra ?? parcial.geridos == null,
    codfors: null,
    proprio: parcial.proprio != null ? { codemp: 1, codfor: parcial.proprio } : null,
    ehGestor: (parcial.geridos?.length ?? 0) > 0,
    consultores: async () => [],
    contexto: { consultor: null, departamentosGerenciados: [], departamentosTime: [] },
    processosGeridos: parcial.geridos == null ? null : new Set(parcial.geridos),
  } as EscopoBonificacao;
}

test("quem administra gere qualquer processo e vê tudo", () => {
  const admin = escopo({ geridos: null });
  assert.equal(podeGerirProcesso(admin, 1), true);
  assert.equal(podeGerirProcesso(admin, 999), true);
  assert.equal(gereAlgumProcesso(admin), true);
  assert.equal(temAcessoBonificacao(admin), true);
  assert.equal(podeVerResultado(admin, 5, 77, "aberto"), true);
});

test("gestor de departamento-alvo gere só os processos do departamento dele", () => {
  const gestor = escopo({ geridos: [2, 3] });
  assert.equal(podeGerirProcesso(gestor, 2), true);
  assert.equal(podeGerirProcesso(gestor, 4), false);
  assert.equal(gereAlgumProcesso(gestor), true);
  assert.equal(temAcessoBonificacao(gestor), true);
});

test("gestor de departamento que não é alvo de nenhum processo não tem acesso (a menos que seja consultor)", () => {
  const semAlvo = escopo({ geridos: [] });
  assert.equal(gereAlgumProcesso(semAlvo), false);
  assert.equal(temAcessoBonificacao(semAlvo), false);
  assert.equal(temAcessoBonificacao(escopo({ geridos: [], proprio: 10 })), true);
});

test("podeVerResultado: gestor vê tudo (aberto e fechado) do processo que gere; consultor só o próprio e fechado", () => {
  const gestor = escopo({ geridos: [2], proprio: 10 });
  // processo gerido: qualquer consultor, aberto ou fechado
  assert.equal(podeVerResultado(gestor, 2, 99, "aberto"), true);
  assert.equal(podeVerResultado(gestor, 2, 99, "fechado"), true);
  // processo que não gere: só o próprio e fechado
  assert.equal(podeVerResultado(gestor, 7, 10, "fechado"), true);
  assert.equal(podeVerResultado(gestor, 7, 10, "aberto"), false);
  assert.equal(podeVerResultado(gestor, 7, 99, "fechado"), false);
  // consultor puro
  const consultor = escopo({ geridos: [], proprio: 10 });
  assert.equal(podeVerResultado(consultor, 2, 10, "fechado"), true);
  assert.equal(podeVerResultado(consultor, 2, 10, "aberto"), false);
  assert.equal(podeVerResultado(consultor, 2, 11, "fechado"), false);
});

test("geridoSql: TRUE para quem administra, FALSE sem processo gerido, lista de ids nos demais", () => {
  const col = Prisma.sql`p.id`;
  assert.equal(geridoSql(escopo({ geridos: null }), col).sql, "TRUE");
  assert.equal(geridoSql(escopo({ geridos: [] }), col).sql, "FALSE");
  const g = geridoSql(escopo({ geridos: [2, 3] }), col);
  assert.match(g.sql, /p\.id = ANY\(\?::int\[\]\)/);
  assert.deepEqual(g.values, [[2, 3]]);
});

test("escopoLinhasSql: processo gerido OU o próprio consultor; sem nenhum dos dois, nada passa", () => {
  const proc = Prisma.sql`f.processo_id`;
  const cod = Prisma.sql`r.codfor`;
  assert.equal(escopoLinhasSql(escopo({ geridos: null }), proc, cod).sql, "TRUE");
  const semNada = escopoLinhasSql(escopo({ geridos: [] }), proc, cod);
  assert.match(semNada.sql, /FALSE OR FALSE/);
  const misto = escopoLinhasSql(escopo({ geridos: [2], proprio: 10 }), proc, cod);
  assert.match(misto.sql, /f\.processo_id = ANY\(\?::int\[\]\) OR r\.codfor = \?::int/);
  assert.deepEqual(misto.values, [[2], 10]);
});

test("enquadrar: quem administra enquadra qualquer consultor; o gestor, só dos departamentos que gerencia", async () => {
  const admin = escopo({ geridos: null });
  assert.equal(departamentosEnquadraveis(admin), null);
  assert.equal(await codforsEnquadraveis(admin), null);

  const gestor = escopo({ geridos: [2] });
  gestor.contexto = { consultor: { codemp: 1 } as never, departamentosGerenciados: [4, 9], departamentosTime: [] };
  assert.deepEqual(departamentosEnquadraveis(gestor), [{ codemp: 1, depexe: 4 }, { codemp: 1, depexe: 9 }]);

  const semConsultor = escopo({ geridos: [2] });
  assert.deepEqual(departamentosEnquadraveis(semConsultor), []);
});
