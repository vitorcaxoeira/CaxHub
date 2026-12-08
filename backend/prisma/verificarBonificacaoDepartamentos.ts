// Teste ponta a ponta dos DEPARTAMENTOS-ALVO da Gestão de Bonificação (08/12/2026): sobe só o router /bonificacao num Express mínimo, cria um processo
// temporário (marcado com TAG) cujo alvo é o departamento 4 (gestor real: Jacson) e confere o que cada pessoa pode fazer. Usa tokens de usuários reais
// APENAS para ler (nada neles é alterado); apaga por id tudo que criou, inclusive os eventos de auditoria gerados na janela do teste. Roda no banco local:
//   node_modules/.bin/ts-node --transpile-only prisma/verificarBonificacaoDepartamentos.ts
import "dotenv/config";
import assert from "assert";
import express from "express";
import type { AddressInfo } from "net";
import { prisma } from "../src/db/prisma";
import { signToken } from "../src/auth/jwt";
import { attachCorrelationId } from "../src/audit/correlationId";
import { bonificacaoRouter } from "../src/routes/bonificacao";

const TAG = `ZZ-TESTE-BONIF-DEP-${Date.now()}`;
const COMP = "2026-10";
const DEPEXE_ALVO = 4; // Suporte HCM: gestor real Jacson (role suporte)
const DEPEXE_OUTRO = 10; // Desenvolvimento: gestor real Davi, que NÃO é alvo do processo de teste

async function main() {
  const inicio = new Date();
  const app = express();
  app.use(express.json());
  app.use(attachCorrelationId);
  app.use("/bonificacao", bonificacaoRouter);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/bonificacao`;

  const gestorDe = async (depexe: number) => {
    const g = await prisma.departamentoGestor.findFirstOrThrow({ where: { depexe, removidoEmSenior: null } });
    const c = await prisma.consultor.findFirstOrThrow({ where: { codemp: g.codemp, codusu: Number(g.usuges) } });
    const u = await prisma.user.findFirstOrThrow({ where: { email: { equals: c.email!, mode: "insensitive" } }, include: { role: true } });
    assert.ok(!["admin", "administrativo"].includes(u.role.name), `o gestor do depto ${depexe} precisa ser um usuário que NÃO administra`);
    const deptos = (await prisma.departamentoGestor.findMany({ where: { codemp: g.codemp, usuges: g.usuges, removidoEmSenior: null }, select: { depexe: true } })).map((d) => d.depexe);
    return { codemp: g.codemp, user: u, codfor: c.codfor!, deptos };
  };
  const alvo = await gestorDe(DEPEXE_ALVO);
  const outro = await gestorDe(DEPEXE_OUTRO);
  const roleAdmin = await prisma.role.upsert({ where: { name: "admin" }, update: {}, create: { name: "admin" } });
  const admin = await prisma.user.create({ data: { email: `${TAG}-admin@teste.local`, nome: "Teste admin", roleId: roleAdmin.id, status: "ativo" } });
  const T = {
    admin: signToken({ userId: admin.id, role: "admin" }),
    alvo: signToken({ userId: alvo.user.id, role: alvo.user.role.name }),
    outro: signToken({ userId: outro.user.id, role: outro.user.role.name }),
  };
  async function api(quem: keyof typeof T, metodo: string, rota: string, corpo?: unknown) {
    const r = await fetch(base + rota, { method: metodo, headers: { Authorization: `Bearer ${T[quem]}`, ...(corpo ? { "Content-Type": "application/json" } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined });
    const ct = r.headers.get("content-type") ?? "";
    return { status: r.status, dados: (ct.includes("json") ? await r.json() : await r.text()) as any };
  }
  const ok = (r: { status: number; dados: any }, esperado: number, msg: string) => assert.strictEqual(r.status, esperado, `${msg}: ${r.status} ${JSON.stringify(r.dados)?.slice(0, 300)}`);
  const aparece = (r: { dados: any }) => JSON.stringify(r.dados).includes(TAG);

  let processoId: number | null = null;
  try {
    const consultor = await prisma.consultor.findFirstOrThrow({ where: { codfor: 505 } });

    // ---------------------------------------------------------------- 1. admin cria o processo e escolhe o departamento-alvo
    let r = await api("admin", "POST", "/processos", { nome: TAG, vigenciaInicio: "2026-01-01", departamentos: [{ codemp: alvo.codemp, depexe: 99 }] });
    ok(r, 400, "departamento inexistente é recusado");
    r = await api("admin", "POST", "/processos", { nome: TAG, vigenciaInicio: "2026-01-01", departamentos: "x" });
    ok(r, 400, "departamentos fora do formato é recusado");
    r = await api("admin", "POST", "/processos", { nome: TAG, vigenciaInicio: "2026-01-01", departamentos: [{ codemp: alvo.codemp, depexe: DEPEXE_ALVO }] });
    ok(r, 201, "cria o processo já com o alvo");
    processoId = r.dados.processo.id as number;
    r = await api("admin", "GET", `/processos/${processoId}`);
    ok(r, 200, "admin abre o detalhe");
    assert.deepStrictEqual(r.dados.processo.departamentos.map((d: any) => [d.codemp, d.depexe]), [[alvo.codemp, DEPEXE_ALVO]]);
    assert.ok(r.dados.processo.departamentos[0].rotulo, "o departamento vem com o rótulo");
    assert.strictEqual(r.dados.processo.podeEditar, true);
    r = await api("admin", "GET", "/departamentos");
    ok(r, 200, "admin lê as opções de departamento");
    const opcao = r.dados.departamentos.find((d: any) => d.depexe === DEPEXE_ALVO);
    assert.ok(opcao && opcao.gestor, "a opção traz o nome do gestor");
    ok(await api("alvo", "GET", "/departamentos"), 403, "gestor não lê as opções (só quem administra edita)");
    // PUT sem `departamentos` não mexe na lista
    ok(await api("admin", "PUT", `/processos/${processoId}`, { nome: TAG, descricao: "sem mexer nos alvos", vigenciaInicio: "2026-01-01" }), 200, "altera sem enviar departamentos");
    r = await api("admin", "GET", `/processos/${processoId}`);
    assert.strictEqual(r.dados.processo.departamentos.length, 1, "lista de alvos preservada quando o corpo não a traz");

    // configuração que o gestor vai usar (só admin cria)
    r = await api("admin", "POST", `/processos/${processoId}/indicadores`, { nome: "RNC", fonte: "manual", unidade: "quantidade", sentido: "menor_melhor" });
    ok(r, 201, "indicador manual");
    const indicadorId = r.dados.indicador.id as number;
    ok(await api("admin", "POST", `/indicadores/${indicadorId}/regras`, { vigenciaInicio: "2026-01-01", valorBase: 400, faixas: [{ limite: 5, pontos: 1 }, { limite: null, pontos: 0 }] }), 201, "regra");
    ok(await api("admin", "POST", `/processos/${processoId}/enquadramentos`, { codfor: 505, vigenciaInicio: "2026-01-01", timesIds: [] }), 201, "enquadra o consultor");

    // ---------------------------------------------------------------- 2. o gestor do departamento-alvo
    r = await api("alvo", "GET", "/meu-acesso");
    assert.strictEqual(r.dados.administra, false);
    assert.strictEqual(r.dados.gestao, true, "gestor de departamento-alvo tem acesso de gestão");
    r = await api("alvo", "GET", "/processos");
    ok(r, 200, "gestor lista processos");
    const meu = r.dados.processos.find((p: any) => p.nome === TAG);
    assert.ok(meu && meu.gere === true, "o processo do alvo aparece com gere=true");
    r = await api("alvo", "GET", `/processos/${processoId}`);
    ok(r, 200, "gestor abre o detalhe (leitura)");
    assert.strictEqual(r.dados.processo.podeEditar, false);
    ok(await api("alvo", "PUT", `/processos/${processoId}`, { nome: TAG, vigenciaInicio: "2026-01-01" }), 403, "gestor não edita o processo");
    ok(await api("alvo", "POST", `/processos/${processoId}/indicadores`, { nome: "x", fonte: "manual", unidade: "horas", sentido: "maior_melhor" }), 403, "gestor não cria indicador");
    ok(await api("alvo", "GET", "/times-kyria"), 200, "gestor de processo lista os times do Kyria (modal de enquadrar)");
    ok(await api("outro", "GET", "/times-kyria"), 403, "quem não gere processo nenhum não lista os times do Kyria");

    // ---- 2.1 o gestor enquadra, ajusta e exclui, mas só consultores do time que gerencia (08/12/2026)
    assert.ok(!alvo.deptos.includes(DEPEXE_OUTRO), "o gestor do alvo não pode gerenciar o departamento usado como \"de fora\"");
    // O gestor pode gerenciar vários departamentos: o time dele é a união deles.
    const timeIds = (await prisma.departamentoTime.findMany({ where: { codemp: alvo.codemp, depexe: { in: alvo.deptos }, sitreg: "A" }, select: { codusu: true } })).map((i) => Number(i.codusu));
    const doTime = (await prisma.consultor.findMany({ where: { codemp: alvo.codemp, codusu: { in: timeIds }, codfor: { not: null }, sitfor: "A", NOT: { codfor: 505 } }, select: { codfor: true }, orderBy: { codfor: "asc" } })).map((c) => c.codfor as number);
    assert.ok(doTime.length >= 2, "o departamento do alvo precisa ter ao menos 2 consultores ativos (além do 505) no time");
    const codforsTime = new Set(
      (await prisma.consultor.findMany({ where: { codemp: alvo.codemp, codusu: { in: timeIds }, codfor: { not: null } }, select: { codfor: true } })).map((c) => c.codfor as number),
    );
    const deFora = (await prisma.consultor.findFirstOrThrow({ where: { codemp: alvo.codemp, codfor: { notIn: [...codforsTime] }, sitfor: "A" }, select: { codfor: true } })).codfor as number;
    const [t1, t2] = doTime;
    r = await api("alvo", "GET", `/processos/${processoId}/departamentos-enquadraveis`);
    ok(r, 200, "gestor lista os departamentos que pode enquadrar");
    assert.ok(r.dados.departamentos.length > 0 && r.dados.departamentos.every((d: any) => alvo.deptos.includes(d.depexe)), "só departamentos que ele gerencia");
    assert.ok(r.dados.departamentos.some((d: any) => d.depexe === DEPEXE_ALVO && d.doProcesso), "o alvo do processo está entre eles");
    ok(await api("alvo", "GET", `/processos/${processoId}/consultores-do-departamento?codemp=${alvo.codemp}&depexe=${DEPEXE_OUTRO}`), 403, "gestor não lista o time de um departamento que não gerencia");
    r = await api("alvo", "GET", `/processos/${processoId}/consultores-do-departamento?codemp=${alvo.codemp}&depexe=${DEPEXE_ALVO}`);
    ok(r, 200, "gestor lista o time que gerencia");
    ok(await api("alvo", "POST", `/processos/${processoId}/enquadramentos`, { codfor: deFora, vigenciaInicio: "2026-01-01" }), 403, "gestor não enquadra consultor de fora do time");
    r = await api("alvo", "POST", `/processos/${processoId}/enquadramentos/lote`, { codfors: [t1, deFora], vigenciaInicio: "2026-01-01" });
    ok(r, 403, "lote com consultor de fora do time é barrado inteiro");
    assert.strictEqual(await prisma.bonificacaoEnquadramento.count({ where: { processoId, codfor: { in: [t1, deFora] } } }), 0, "nada foi gravado");
    r = await api("alvo", "POST", `/processos/${processoId}/enquadramentos/lote`, { codfors: [t1, t2], vigenciaInicio: "2026-01-01", observacao: "lote do gestor" });
    ok(r, 201, "gestor enquadra o time em lote");
    r = await api("alvo", "POST", `/processos/${processoId}/enquadramentos`, { codfor: t1, vigenciaInicio: "2026-03-01" });
    ok(r, 409, "sobreposição de vigência continua valendo para o gestor");
    r = await api("alvo", "GET", `/processos/${processoId}`);
    assert.strictEqual(r.dados.processo.podeEnquadrar, true, "o detalhe diz que o gestor pode enquadrar");
    const enqT1 = r.dados.processo.enquadramentos.find((e: any) => e.codfor === t1);
    assert.strictEqual(enqT1.podeAlterar, true, "ele altera o enquadramento do time dele");
    const enq505 = r.dados.processo.enquadramentos.find((e: any) => e.codfor === 505);
    assert.strictEqual(enq505.podeAlterar, codforsTime.has(505), "o do 505 (enquadrado pelo admin) só é alterável se ele for do time");
    ok(await api("alvo", "PUT", `/enquadramentos/${enqT1.id}`, { vigenciaInicio: "2026-01-01", vigenciaFim: "2026-12-31", timesIds: [] }), 200, "gestor ajusta o enquadramento do time dele");
    if (!codforsTime.has(505)) {
      ok(await api("alvo", "PUT", `/enquadramentos/${enq505.id}`, { vigenciaInicio: "2026-01-01", timesIds: [] }), 403, "gestor não ajusta enquadramento de quem não é do time");
      ok(await api("alvo", "DELETE", `/enquadramentos/${enq505.id}`), 403, "gestor não exclui enquadramento de quem não é do time");
    }
    ok(await api("outro", "POST", `/processos/${processoId}/enquadramentos/lote`, { codfors: [t1], vigenciaInicio: "2026-02-01" }), 403, "gestor de outro departamento não enquadra neste processo");
    ok(await api("outro", "PUT", `/enquadramentos/${enqT1.id}`, { vigenciaInicio: "2026-01-01" }), 403, "nem ajusta");
    ok(await api("outro", "DELETE", `/enquadramentos/${enqT1.id}`), 403, "nem exclui");
    ok(await api("alvo", "DELETE", `/enquadramentos/${enqT1.id}`), 200, "gestor exclui o enquadramento do time dele (sem resultados)");
    r = await api("alvo", "GET", `/processos/${processoId}`);
    assert.ok(r.dados.processo.enquadramentos.some((e: any) => e.codfor === t2), "o outro do lote segue enquadrado");

    // ---------------------------------------------------------------- 3. gestor de OUTRO departamento não vê o processo
    r = await api("outro", "GET", "/meu-acesso");
    assert.strictEqual(r.dados.gestao, false, "gestor de departamento que não é alvo de nenhum processo: sem gestão");
    r = await api("outro", "GET", "/processos");
    ok(r, 200, "lista de processos do outro gestor");
    assert.ok(!aparece(r), "o processo de teste NÃO aparece para o gestor de outro departamento");
    ok(await api("outro", "GET", `/processos/${processoId}`), 403, "detalhe do processo: 403");
    ok(await api("outro", "GET", `/fechamentos/${processoId}/${COMP}`), 403, "fechamento: 403");
    ok(await api("outro", "POST", "/fechamentos/apurar", { processoId, competencia: COMP }), 403, "apurar: 403");

    // ---------------------------------------------------------------- 4. fechamento conduzido pelo gestor do alvo (competência aberta, todos os enquadrados)
    ok(await api("alvo", "POST", "/fechamentos/apurar", { processoId, competencia: COMP }), 200, "gestor apura");
    r = await api("alvo", "GET", `/fechamentos/${processoId}/${COMP}`);
    ok(r, 200, "gestor vê a competência ABERTA");
    assert.strictEqual(r.dados.podeGerir, true);
    assert.strictEqual(r.dados.administra, false);
    assert.strictEqual(r.dados.fechamento?.situacao, "aberto");
    assert.strictEqual(r.dados.linhas.length, 2, "vê todos os enquadrados (o 505 e o do time que o gestor enquadrou)");
    const fechamentoId = r.dados.fechamento.id as number;
    const resultadoId = r.dados.linhas.find((l: any) => l.codfor === 505).resultados[indicadorId].id as number;
    for (const [nome, rota] of [["fechamentos", "/fechamentos"], ["resultados", "/resultados"]] as const) {
      // Filtra pelo processo de teste: com dados reais no banco a linha dele sairia da primeira página.
      const filtrada = `${rota}?processoId=${processoId}`;
      assert.ok(aparece(await api("alvo", "GET", filtrada)), `lista de ${nome}: o gestor vê o processo (aberto)`);
      assert.ok(!aparece(await api("outro", "GET", filtrada)), `lista de ${nome}: o outro gestor não vê`);
    }
    ok(await api("outro", "PUT", `/resultados/${resultadoId}`, { valorInformado: 3 }), 403, "outro gestor não lança");
    r = await api("alvo", "PUT", `/resultados/${resultadoId}`, { valorInformado: 3 });
    ok(r, 200, "gestor lança o valor");
    assert.strictEqual(r.dados.valor, 400, "3 RNC (até 5) = 1 ponto x R$ 400");
    // O outro consultor do lote (enquadrado pelo próprio gestor) também precisa de valor para fechar.
    const resT2 = (await api("alvo", "GET", `/fechamentos/${processoId}/${COMP}`)).dados.linhas.find((l: any) => l.codfor !== 505).resultados[indicadorId].id as number;
    ok(await api("alvo", "PUT", `/resultados/${resT2}`, { valorInformado: 3 }), 200, "gestor lança o valor do consultor que ele enquadrou");
    ok(await api("outro", "POST", `/fechamentos/${fechamentoId}/fechar`), 403, "outro gestor não fecha");
    ok(await api("alvo", "POST", `/fechamentos/${fechamentoId}/fechar`), 200, "gestor fecha");
    ok(await api("outro", "POST", `/fechamentos/${fechamentoId}/reabrir`, { justificativa: "teste" }), 403, "outro gestor não reabre");
    ok(await api("alvo", "POST", `/fechamentos/${fechamentoId}/reabrir`, { justificativa: "teste do gestor" }), 200, "gestor reabre");

    // ---------------------------------------------------------------- 5. comprovante das horas: só o próprio ou enquadrado em processo gerido
    const rotaComprovante = `/relatorios/horas-kyria/comprovante?tipo=ponto&competencia=${COMP}&codemp=${consultor.codemp}&codfor=505`;
    ok(await api("alvo", "GET", rotaComprovante), 200, "gestor do alvo vê o comprovante do enquadrado");
    ok(await api("outro", "GET", rotaComprovante), 403, "outro gestor não vê o comprovante");
    ok(await api("outro", "GET", `/relatorios/horas-kyria/comprovante?tipo=ponto&competencia=${COMP}&codemp=${outro.codemp}&codfor=${outro.codfor}`), 200, "o consultor vê o próprio comprovante");

    // ---------------------------------------------------------------- 6. tirar o alvo: o gestor perde o processo
    ok(await api("admin", "PUT", `/processos/${processoId}`, { nome: TAG, vigenciaInicio: "2026-01-01", departamentos: [] }), 200, "admin remove os alvos");
    r = await api("alvo", "GET", "/processos");
    assert.ok(!aparece(r), "sem o departamento-alvo o gestor deixa de ver o processo");
    ok(await api("alvo", "GET", `/processos/${processoId}`), 403, "e não abre o detalhe");
    const evs = await prisma.auditEvento.findMany({ where: { usuarioId: admin.id, entidadeId: String(processoId) }, select: { eventoTipo: true, alteracoes: true } });
    assert.ok(JSON.stringify(evs).includes("Departamentos-alvo"), "a auditoria registrou a mudança dos departamentos-alvo");
  } catch (e) {
    console.error("FALHOU:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    try {
      if (processoId != null) {
        const fechs = await prisma.bonificacaoFechamento.findMany({ where: { processoId }, select: { id: true } });
        await prisma.bonificacaoResultado.deleteMany({ where: { fechamentoId: { in: fechs.map((f) => f.id) } } });
        await prisma.bonificacaoProcesso.delete({ where: { id: processoId } });
      }
      await prisma.auditEvento.deleteMany({ where: { usuarioId: { in: [admin.id, alvo.user.id, outro.user.id] }, ocorridoEm: { gte: inicio }, eventoTipo: { startsWith: "BONIFICACAO_" } } });
      await prisma.user.deleteMany({ where: { id: admin.id } });
    } catch (e) {
      console.error("Falha na limpeza:", e instanceof Error ? e.message : e);
      process.exitCode = 1;
    }
    server.close();
    await prisma.$disconnect();
  }
  if (!process.exitCode) console.log("OK: bonificação (departamentos-alvo) — todas as verificações passaram");
}

main();
