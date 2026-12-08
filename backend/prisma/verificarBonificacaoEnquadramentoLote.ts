// Teste ponta a ponta do ENQUADRAMENTO EM LOTE pelo departamento (08/12/2026): router /bonificacao num Express mínimo, processo temporário (TAG) com um departamento
// real como alvo, e confere departamentos, time do departamento, lote tudo-ou-nada e permissão. Apaga tudo por id no fim. Roda no banco local:
//   node_modules/.bin/ts-node --transpile-only prisma/verificarBonificacaoEnquadramentoLote.ts
import "dotenv/config";
import assert from "assert";
import express from "express";
import type { AddressInfo } from "net";
import { prisma } from "../src/db/prisma";
import { signToken } from "../src/auth/jwt";
import { attachCorrelationId } from "../src/audit/correlationId";
import { bonificacaoRouter } from "../src/routes/bonificacao";

const TAG = `ZZ-TESTE-BONIF-LOTE-${Date.now()}`;

async function main() {
  const inicio = new Date();
  const app = express();
  app.use(express.json());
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
  const ok = (r: { status: number; dados: any }, esperado: number, msg: string) => assert.strictEqual(r.status, esperado, `${msg}: ${r.status} ${JSON.stringify(r.dados)?.slice(0, 400)}`);

  let processoId: number | null = null;
  try {
    // ---------------------------------------------------------------- cenário real: departamento com gestor cadastrado e >= 3 consultores no time
    let alvo: { codemp: number; depexe: number; codfors: number[] } | null = null;
    for (const g of await prisma.departamentoGestor.findMany({ where: { removidoEmSenior: null }, orderBy: { depexe: "asc" } })) {
      const integrantes = await prisma.departamentoTime.findMany({ where: { codemp: g.codemp, depexe: g.depexe, sitreg: "A" } });
      const cons = await prisma.consultor.findMany({ where: { codemp: g.codemp, codusu: { in: integrantes.map((i) => Number(i.codusu)) }, codfor: { not: null }, sitfor: "A" }, select: { codfor: true } });
      if (cons.length >= 3) {
        alvo = { codemp: g.codemp, depexe: g.depexe, codfors: cons.map((c) => c.codfor as number) };
        break;
      }
    }
    assert.ok(alvo, "nenhum departamento com gestor e 3+ consultores no banco local");
    const [c1, c2, c3] = alvo.codfors;
    const time = await prisma.kyriaTeam.findFirstOrThrow({ where: { status: "active" }, select: { id: true } });

    let r = await api("admin", "POST", "/processos", { nome: TAG, vigenciaInicio: "2026-01-01", departamentos: [{ codemp: alvo.codemp, depexe: alvo.depexe }] });
    ok(r, 201, "cria processo com alvo");
    processoId = r.dados.processo.id as number;
    const rota = (s: string) => `/processos/${processoId}${s}`;

    // ---------------------------------------------------------------- 1. departamentos e time (só admin)
    ok(await api("comum", "GET", rota("/departamentos-enquadraveis")), 403, "departamentos: só quem administra");
    ok(await api("comum", "GET", rota(`/consultores-do-departamento?codemp=${alvo.codemp}&depexe=${alvo.depexe}`)), 403, "consultores: só quem administra");
    ok(await api("comum", "POST", rota("/enquadramentos/lote"), { codfors: [c1], vigenciaInicio: "2026-01-01" }), 403, "lote: só quem administra");
    ok(await api("admin", "GET", "/processos/999999999/departamentos-enquadraveis"), 404, "processo inexistente");
    r = await api("admin", "GET", rota("/departamentos-enquadraveis"));
    ok(r, 200, "departamentos enquadráveis");
    assert.ok(r.dados.departamentos.length >= 1);
    assert.deepStrictEqual([r.dados.departamentos[0].codemp, r.dados.departamentos[0].depexe, r.dados.departamentos[0].doProcesso], [alvo.codemp, alvo.depexe, true], "o alvo do processo vem primeiro");
    assert.ok(r.dados.departamentos[0].rotulo && Array.isArray(r.dados.departamentos[0].timesKyria));
    assert.ok(r.dados.departamentos.slice(1).every((d: any) => d.doProcesso === false));

    ok(await api("admin", "GET", rota("/consultores-do-departamento")), 400, "sem codemp/depexe");
    r = await api("admin", "GET", rota(`/consultores-do-departamento?codemp=${alvo.codemp}&depexe=${alvo.depexe}`));
    ok(r, 200, "time do departamento");
    assert.deepStrictEqual(r.dados.consultores.map((c: any) => c.codfor).sort(), [...alvo.codfors].sort());
    assert.ok(r.dados.consultores.every((c: any) => c.nome && "fotoUrl" in c && c.enquadramentoVigente === null), "traz nome, foto e nenhum enquadrado ainda");

    // ---------------------------------------------------------------- 2. lote: validações
    ok(await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: [], vigenciaInicio: "2026-01-01" }), 400, "lote vazio");
    ok(await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: ["x"], vigenciaInicio: "2026-01-01" }), 400, "codfor inválido");
    ok(await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: [c1] }), 400, "sem vigência");
    r = await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: [c1, c2], vigenciaInicio: "2026-01-01", timesIds: ["nao-existe"] });
    ok(r, 400, "time inexistente");
    assert.strictEqual(r.dados.erros.length, 2, "lista o motivo de cada consultor");
    const contar = async () => (await api("admin", "GET", `/processos/${processoId}`)).dados.processo.enquadramentos.length as number;
    assert.strictEqual(await contar(), 0, "recusado: nada gravado");

    // ---------------------------------------------------------------- 3. lote ok
    r = await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: [c1, c2, c1], vigenciaInicio: "2026-01-01", observacao: "lote", timesIds: [time.id] });
    ok(r, 201, "lote de 2 (repetido é descartado)");
    assert.strictEqual(r.dados.criados, 2);
    const det = (await api("admin", "GET", `/processos/${processoId}`)).dados.processo;
    assert.strictEqual(det.enquadramentos.length, 2);
    assert.ok(det.enquadramentos.every((e: any) => e.vigenciaInicio.startsWith("2026-01-01") && e.observacao === "lote" && e.times.length === 1 && e.times[0].id === time.id), "vigência, observação e times comuns ao lote");
    r = await api("admin", "GET", rota(`/consultores-do-departamento?codemp=${alvo.codemp}&depexe=${alvo.depexe}`));
    const marcados = r.dados.consultores.filter((c: any) => c.enquadramentoVigente);
    assert.deepStrictEqual(marcados.map((c: any) => c.codfor).sort(), [c1, c2].sort(), "a lista marca quem já está enquadrado");
    assert.strictEqual(marcados[0].enquadramentoVigente.inicio, "2026-01-01");

    // ---------------------------------------------------------------- 4. tudo ou nada
    r = await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: [c1, c3], vigenciaInicio: "2026-03-01", timesIds: [] });
    ok(r, 409, "um já enquadrado no período barra o lote inteiro");
    assert.deepStrictEqual(r.dados.erros.map((e: any) => e.codfor), [c1], "só o conflitante é listado");
    assert.strictEqual(await contar(), 2, "o terceiro consultor NÃO foi gravado (tudo ou nada)");
    ok(await api("admin", "POST", rota("/enquadramentos/lote"), { codfors: [c3], vigenciaInicio: "2026-03-01" }), 201, "o consultor livre entra sozinho");
    assert.strictEqual(await contar(), 3);

    const eventos = await prisma.auditEvento.findMany({ where: { usuarioId: admin.id, eventoTipo: "BONIFICACAO_ENQUADRAMENTO_CRIADO" }, select: { metadata: true } });
    assert.ok(eventos.length >= 3 && eventos.every((e) => JSON.stringify(e.metadata).includes("lote")), "auditoria: um evento por consultor, marcado como lote");
  } catch (e) {
    console.error("FALHOU:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    try {
      if (processoId != null) await prisma.bonificacaoProcesso.delete({ where: { id: processoId } });
      await prisma.auditEvento.deleteMany({ where: { usuarioId: { in: [admin.id, comum.id] }, ocorridoEm: { gte: inicio } } });
      await prisma.user.deleteMany({ where: { id: { in: [admin.id, comum.id] } } });
    } catch (e) {
      console.error("Falha na limpeza:", e instanceof Error ? e.message : e);
      process.exitCode = 1;
    }
    server.close();
    await prisma.$disconnect();
  }
  if (!process.exitCode) console.log("OK: bonificação (enquadramento em lote) — todas as verificações passaram");
}

main();
