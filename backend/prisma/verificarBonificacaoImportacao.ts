// Teste ponta a ponta do EXPORTAR/IMPORTAR dos indicadores de um processo (08/12/2026): router /bonificacao num Express mínimo, dois processos temporários
// (TAG), round-trip A -> B, simulação, modos mesclar/substituir e as travas do histórico (fechamento fechado). Apaga tudo por id no fim. Roda no banco local:
//   node_modules/.bin/ts-node --transpile-only prisma/verificarBonificacaoImportacao.ts
import "dotenv/config";
import assert from "assert";
import express from "express";
import type { AddressInfo } from "net";
import { prisma } from "../src/db/prisma";
import { signToken } from "../src/auth/jwt";
import { attachCorrelationId } from "../src/audit/correlationId";
import { bonificacaoRouter } from "../src/routes/bonificacao";

const TAG = `ZZ-TESTE-BONIF-IMP-${Date.now()}`;
const COMP = "2026-10";

async function main() {
  const inicio = new Date();
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(attachCorrelationId);
  app.use("/bonificacao", bonificacaoRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/bonificacao`;

  const roleAdmin = await prisma.role.upsert({ where: { name: "admin" }, update: {}, create: { name: "admin" } });
  const roleCons = await prisma.role.upsert({ where: { name: "consultoria" }, update: {}, create: { name: "consultoria" } });
  const admin = await prisma.user.create({ data: { email: `${TAG}-admin@teste.local`, nome: "Teste admin", roleId: roleAdmin.id, status: "ativo" } });
  const comum = await prisma.user.create({ data: { email: `${TAG}-comum@teste.local`, nome: "Teste comum", roleId: roleCons.id, status: "ativo" } });
  const T = { admin: signToken({ userId: admin.id, role: "admin" }), comum: signToken({ userId: comum.id, role: "consultoria" }) };
  async function api(quem: keyof typeof T, metodo: string, rota: string, corpo?: unknown) {
    const r = await fetch(base + rota, { method: metodo, headers: { Authorization: `Bearer ${T[quem]}`, ...(corpo ? { "Content-Type": "application/json" } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
    const ct = r.headers.get("content-type") ?? "";
    return { status: r.status, dados: (ct.includes("json") ? await r.json() : await r.text()) as any };
  }
  const ok = (r: { status: number; dados: any }, esperado: number, msg: string) => assert.strictEqual(r.status, esperado, `${msg}: ${r.status} ${JSON.stringify(r.dados)?.slice(0, 300)}`);

  const processos: number[] = [];
  try {
    const criarProcesso = async (nome: string) => {
      const r = await api("admin", "POST", "/processos", { nome, vigenciaInicio: "2026-01-01" });
      ok(r, 201, `cria ${nome}`);
      processos.push(r.dados.processo.id);
      return r.dados.processo.id as number;
    };
    const A = await criarProcesso(`${TAG}-A`);
    const B = await criarProcesso(`${TAG}-B`);

    // ---------------------------------------------------------------- 1. A tem 2 indicadores com regras (uma delas em 2 versões)
    const novoIndicador = async (processoId: number, nome: string, fonte: string, unidade: string, sentido: string) => {
      const r = await api("admin", "POST", `/processos/${processoId}/indicadores`, { nome, fonte, unidade, sentido, descricao: `desc ${nome}` });
      ok(r, 201, `indicador ${nome}`);
      return r.dados.indicador.id as number;
    };
    const regra = (inicio: string, extra: Record<string, unknown> = {}) => ({ vigenciaInicio: inicio, valorBase: 400, faixas: [{ limite: 5, pontos: 1 }, { limite: 7, pontos: 0.5 }, { limite: null, pontos: 0 }], ...extra });
    const iRnc = await novoIndicador(A, "RNC da área", "manual", "quantidade", "menor_melhor");
    const iAnt = await novoIndicador(A, "Chamados antigos", "kyria_chamados_antigos", "quantidade", "menor_melhor");
    ok(await api("admin", "POST", `/indicadores/${iRnc}/regras`, regra("2026-01-01", { vigenciaFim: "2026-06-30" })), 201, "regra 1");
    ok(await api("admin", "POST", `/indicadores/${iRnc}/regras`, regra("2026-07-01", { valorBase: 500 })), 201, "regra 2");
    ok(await api("admin", "POST", `/indicadores/${iAnt}/regras`, regra("2026-01-01", { idadeMeses: 3, faixas: [{ limite: 0, pontos: 1 }, { limite: null, pontos: 0 }] })), 201, "regra chamados antigos");

    // ---------------------------------------------------------------- 2. exportar
    ok(await api("comum", "GET", `/processos/${A}/exportar`), 403, "só quem administra exporta");
    ok(await api("admin", "GET", "/processos/999999999/exportar"), 404, "processo inexistente");
    let r = await api("admin", "GET", `/processos/${A}/exportar`);
    ok(r, 200, "exporta A");
    const arquivo = r.dados;
    assert.strictEqual(arquivo.versao, 1);
    assert.deepStrictEqual(arquivo.indicadores.map((i: any) => [i.chave, i.regras.length]), [["rnc_da_area", 2], ["chamados_antigos", 1]]);
    assert.strictEqual(arquivo.indicadores[0].regras[1].valorBase, 500);
    assert.strictEqual(arquivo.indicadores[1].regras[0].idadeMeses, 3);

    // ---------------------------------------------------------------- 3. importar em B: permissão, validação, simulação, gravação
    ok(await api("comum", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: arquivo.indicadores }), 403, "só quem administra importa");
    ok(await api("admin", "POST", `/processos/${B}/importar`, { modo: "x", indicadores: arquivo.indicadores }), 400, "modo inválido");
    ok(await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: [] }), 400, "arquivo vazio");
    ok(await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: [{ ...arquivo.indicadores[0], fonte: "inventada" }] }), 400, "fonte inválida");
    ok(await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: [arquivo.indicadores[0], arquivo.indicadores[0]] }), 400, "chave repetida");
    const cruzada = { ...arquivo.indicadores[0], regras: [regra("2026-01-01"), regra("2026-03-01")] };
    ok(await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: [cruzada] }), 400, "regras cruzadas no arquivo");
    ok(await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: [{ ...arquivo.indicadores[1], regras: [{ ...arquivo.indicadores[1].regras[0], idadeMeses: null }] }] }), 400, "chamados antigos exige a idade");

    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: arquivo.indicadores, simular: true });
    ok(r, 200, "simula");
    assert.deepStrictEqual([r.dados.simulado, r.dados.aplicado, r.dados.resumo.indicadoresCriados, r.dados.resumo.regrasCriadas], [true, false, 2, 3]);
    assert.strictEqual((await api("admin", "GET", `/processos/${B}`)).dados.processo.indicadores.length, 0, "simular não grava");

    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: arquivo.indicadores });
    ok(r, 200, "importa em B");
    assert.deepStrictEqual([r.dados.aplicado, r.dados.resumo.indicadoresCriados, r.dados.resumo.regrasCriadas], [true, 2, 3]);
    r = await api("admin", "GET", `/processos/${B}/exportar`);
    const seq = (x: any) => JSON.stringify(x.indicadores);
    assert.strictEqual(seq(r.dados), seq(arquivo), "o que saiu de B é idêntico ao que saiu de A (round-trip)");

    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "substituir", indicadores: arquivo.indicadores });
    ok(r, 200, "reimporta o mesmo arquivo");
    assert.strictEqual(r.dados.aplicado, false, "arquivo igual ao processo: nada a gravar");
    assert.strictEqual(r.dados.resumo.semMudanca, 3);

    // ---------------------------------------------------------------- 4. mesclar atualiza sem apagar; substituir apaga o que não é do arquivo
    const soRnc = [{ ...arquivo.indicadores[0], nome: "RNC (renomeado)" }];
    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: soRnc });
    assert.deepStrictEqual([r.dados.resumo.indicadoresAtualizados, r.dados.resumo.indicadoresExcluidos], [1, 0]);
    let det = (await api("admin", "GET", `/processos/${B}`)).dados.processo;
    assert.deepStrictEqual(det.indicadores.map((i: any) => i.nome), ["RNC (renomeado)", "Chamados antigos"], "mesclar não apaga o que ficou de fora do arquivo");
    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "substituir", indicadores: soRnc });
    assert.strictEqual(r.dados.resumo.indicadoresExcluidos, 1);
    det = (await api("admin", "GET", `/processos/${B}`)).dados.processo;
    assert.deepStrictEqual(det.indicadores.map((i: any) => i.chave), ["rnc_da_area"], "substituir tira o indicador que não está no arquivo");

    // ---------------------------------------------------------------- 5. travas do histórico: B com fechamento FECHADO
    const consultor = await prisma.consultor.findFirstOrThrow({ where: { codfor: 505 } });
    ok(await api("admin", "POST", `/processos/${B}/enquadramentos`, { codfor: 505, vigenciaInicio: "2026-01-01", timesIds: [] }), 201, "enquadra");
    ok(await api("admin", "POST", "/fechamentos/apurar", { processoId: B, competencia: COMP }), 200, "apura");
    r = await api("admin", "GET", `/fechamentos/${B}/${COMP}`);
    const resultadoId = r.dados.linhas[0].resultados[det.indicadores[0].id].id as number;
    ok(await api("admin", "PUT", `/resultados/${resultadoId}`, { valorInformado: 3 }), 200, "lança");
    ok(await api("admin", "POST", `/fechamentos/${r.dados.fechamento.id}/fechar`), 200, "fecha");

    const mudaValor = [{ ...arquivo.indicadores[0], regras: [{ ...arquivo.indicadores[0].regras[0], vigenciaFim: "2026-06-30" }, { ...arquivo.indicadores[0].regras[1], valorBase: 900 }] }];
    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: mudaValor });
    ok(r, 200, "importa sobre processo com fechamento fechado");
    assert.strictEqual(r.dados.resumo.regrasAtualizadas, 0, "regra paga não muda de valor");
    assert.ok(r.dados.avisos.some((a: string) => /fechamento fechado/.test(a)), "avisa que ignorou");
    det = (await api("admin", "GET", `/processos/${B}`)).dados.processo;
    assert.strictEqual(det.indicadores[0].regras[1].valorBase, 500);

    const fonteOutra = [{ ...arquivo.indicadores[0], fonte: "kyria_capacidade" }];
    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "mesclar", indicadores: fonteOutra });
    assert.ok(r.dados.avisos.some((a: string) => /resultados/.test(a)), "indicador com resultado não troca de fonte");

    // substituir um arquivo SEM o indicador que tem resultado: inativa, não apaga; regra paga fica
    r = await api("admin", "POST", `/processos/${B}/importar`, { modo: "substituir", indicadores: [arquivo.indicadores[1]] });
    ok(r, 200, "substituir sem o indicador com histórico");
    assert.deepStrictEqual([r.dados.resumo.indicadoresInativados, r.dados.resumo.indicadoresExcluidos, r.dados.resumo.indicadoresCriados], [1, 0, 1]);
    det = (await api("admin", "GET", `/processos/${B}`)).dados.processo;
    const rnc = det.indicadores.find((i: any) => i.chave === "rnc_da_area");
    assert.strictEqual(rnc.ativo, false, "inativado");
    assert.strictEqual(rnc.regras.length, 2, "regras do indicador com histórico preservadas");

    const eventos = await prisma.auditEvento.findMany({ where: { usuarioId: admin.id }, select: { metadata: true } });
    assert.ok(eventos.some((e) => JSON.stringify(e.metadata).includes("importado")), "a auditoria registrou a importação");
    void consultor;
  } catch (e) {
    console.error("FALHOU:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    try {
      for (const id of processos) {
        const fechs = await prisma.bonificacaoFechamento.findMany({ where: { processoId: id }, select: { id: true } });
        await prisma.bonificacaoResultado.deleteMany({ where: { fechamentoId: { in: fechs.map((f) => f.id) } } });
        await prisma.bonificacaoProcesso.delete({ where: { id } });
      }
      await prisma.auditEvento.deleteMany({ where: { usuarioId: { in: [admin.id, comum.id] }, ocorridoEm: { gte: inicio } } });
      await prisma.user.deleteMany({ where: { id: { in: [admin.id, comum.id] } } });
    } catch (e) {
      console.error("Falha na limpeza:", e instanceof Error ? e.message : e);
      process.exitCode = 1;
    }
    server.close();
    await prisma.$disconnect();
  }
  if (!process.exitCode) console.log("OK: bonificação (exportar/importar indicadores) — todas as verificações passaram");
}

main();
