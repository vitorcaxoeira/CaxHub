// Verificação de ponta a ponta das duas chaves da Meta diária (domain/configuracaoApontamento.ts):
//   permiteEditarProprios      o consultor mantém a própria sessão PENDENTE (PATCH /apontamentos/:id/sessao-pendente);
//   permiteExecucaoSimultanea  mais de uma atividade em execução + mesmo horário em propostas diferentes.
//
// Sobe SÓ os routers envolvidos numa porta livre (sem os jobs agendados) e chama as rotas de verdade, com um consultor, um admin, um
// admin que também é consultor, um gestor e um colega de teste.
//
// Segurança: roda só em banco local; liga SENIOR_SOMENTE_LEITURA no próprio processo; NUNCA confirma apontamento (nada vai para RAT nem
// para a fila do Senior). Cria e apaga só o que é dele (empresa de teste CODEMP); se já houver algo nela, para sem tocar em nada.
//
// Uso: npx ts-node prisma/verificarExecucaoSimultanea.ts
process.env.SENIOR_SOMENTE_LEITURA = "true";

import "dotenv/config";
import express from "express";
import type { AddressInfo } from "net";
import { prisma } from "../src/db/prisma";
import { attachCorrelationId } from "../src/audit/correlationId";
import { signToken } from "../src/auth/jwt";
import { atividadesRouter } from "../src/routes/atividades";
import { apontamentosRouter } from "../src/routes/apontamentos";
import { jornadasRouter } from "../src/routes/jornadas";
import { conflitosDoIntervalo } from "../src/domain/conflitoApontamento";
import { paraHoraBrasil } from "../src/domain/fusoBrasil";

const banco = new URL(process.env.DATABASE_URL ?? "postgres://invalido").hostname;
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1"].includes(banco)) {
  console.error("Recusando rodar fora do banco local — este script cria e apaga dados de teste.");
  process.exit(1);
}

const CODEMP = 900051;
const CODFOR = 900051;
const CODFOR_GESTOR = CODFOR + 1;
const CODFOR_COLEGA = CODFOR + 2;
const CODFOR_ADMIN = CODFOR + 3;
const SEQATI_BASE = 900051000n;
const EMAIL_CONSULTOR = "zz-teste-simult@caxhub.test";
const EMAIL_ADMIN = "zz-teste-simult-admin@caxhub.test";
const EMAIL_ADMIN_CONSULTOR = "zz-teste-simult-adminc@caxhub.test";
const EMAIL_GESTOR = "zz-teste-simult-gestor@caxhub.test";
const EMAIL_COLEGA = "zz-teste-simult-colega@caxhub.test";
const EMAILS = [EMAIL_CONSULTOR, EMAIL_ADMIN, EMAIL_ADMIN_CONSULTOR, EMAIL_GESTOR, EMAIL_COLEGA];
const NOME_ATIVIDADE = "ZZ-TESTE Apoio para consultoria de folha de pagamento";
const TEXTO = (n: number) => `ZZ-TESTE passo ${n}: ajustei a regra de cálculo e validei com o cliente`;
const EVENTOS_CHAVES = ["APONTAMENTO_EDICAO_PROPRIA_ALTERADA", "APONTAMENTO_EXECUCAO_SIMULTANEA_ALTERADA"];

let falhas = 0;
function conferir(condicao: boolean, mensagem: string, detalhe?: unknown) {
  if (condicao) console.log(`  OK: ${mensagem}`);
  else {
    console.error(`  FALHOU: ${mensagem}${detalhe === undefined ? "" : ` → ${JSON.stringify(detalhe)}`}`);
    falhas++;
  }
}

async function limpar() {
  const doTeste = { codemp: CODEMP };
  await prisma.auditEvento.deleteMany({ where: doTeste });
  await prisma.atividadeHistoricoMovimentacao.deleteMany({ where: { atividade: doTeste } });
  await prisma.notificacao.deleteMany({ where: { atividade: doTeste } });
  await prisma.solicitacaoApontamento.deleteMany({ where: { atividade: doTeste } });
  await prisma.atividadeSessaoExecucao.deleteMany({ where: { atividade: doTeste } });
  await prisma.ratItem.deleteMany({ where: doTeste });
  await prisma.rat.deleteMany({ where: doTeste });
  await prisma.configuracaoApontamentoConsultor.deleteMany({ where: doTeste });
  await prisma.departamentoGestor.deleteMany({ where: doTeste });
  await prisma.departamentoTime.deleteMany({ where: doTeste });
  await prisma.atividadeConsultor.deleteMany({ where: doTeste });
  await prisma.propostaItem.deleteMany({ where: doTeste });
  await prisma.proposta.deleteMany({ where: doTeste });
  await prisma.cliente.deleteMany({ where: { codcli: CODEMP } });
  await prisma.faseProposta.deleteMany({ where: { fasid: CODEMP } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  await prisma.consultor.deleteMany({ where: doTeste });
}

async function main() {
  const jaExiste =
    (await prisma.atividadeConsultor.count({ where: { OR: [{ codemp: CODEMP }, { codfor: CODFOR }] } })) +
    (await prisma.consultor.count({ where: { codemp: CODEMP } })) +
    (await prisma.proposta.count({ where: { codemp: CODEMP } })) +
    (await prisma.configuracaoApontamentoConsultor.count({ where: { codemp: CODEMP } })) +
    (await prisma.departamentoTime.count({ where: { codemp: CODEMP } })) +
    (await prisma.user.count({ where: { email: { in: EMAILS } } }));
  if (jaExiste > 0) throw new Error(`Já há dados na empresa de teste ${CODEMP}; nada foi alterado. Confira antes de rodar de novo.`);

  // As sessões de teste ficam no dia de hoje (Brasília): perto da meia-noite o "hoje" delas viraria ontem.
  if (paraHoraBrasil(new Date()).minutosDoDia < 150) {
    console.log("Muito perto da meia-noite (Brasília): rode de novo depois das 02:30 — as sessões de teste precisam caber no dia de hoje.");
    return;
  }

  const filaAntes = await prisma.sincronizacaoPendente.count();
  const [colunaAFazer, colunaEmAndamento] = await Promise.all([
    prisma.quadroColuna.findFirstOrThrow({ where: { nome: "A Fazer" } }),
    prisma.quadroColuna.findFirstOrThrow({ where: { nome: "Em Andamento" } }),
  ]);
  const [papelAdmin, papelComum] = await Promise.all([
    prisma.role.findFirstOrThrow({ where: { name: "admin" } }),
    prisma.role.findFirstOrThrow({ where: { name: { not: "admin" } }, orderBy: { id: "asc" } }),
  ]);

  let servidor: ReturnType<ReturnType<typeof express>["listen"]> | null = null;
  try {
    await prisma.cliente.create({
      data: {
        codcli: CODEMP, nomcli: "ZZ-TESTE Cliente", apecli: "ZZ", sencli: "", tipcli: "J", tipmer: "1", tipemc: 1, codram: "",
        insest: "", cgccpf: 0n, endcli: "", cplend: "", cepcli: 0, baicli: "", cidcli: "", sigufs: "SP", codpai: "BR",
      },
    });
    await prisma.faseProposta.create({ data: { fasid: CODEMP, fasdes: "ZZ-TESTE Fase" } });
    for (const codpro of [1, 2, 3]) {
      await prisma.proposta.create({
        data: { codemp: CODEMP, codpro, codcli: CODEMP, numprj: codpro, codfpj: 1, idcom: 1, codrep: 1, numped: codpro },
      });
    }
    const criarPessoa = async (codfor: number, email: string, nome: string, admin = false) => {
      await prisma.consultor.create({ data: { codemp: CODEMP, codusu: codfor, codfor, nomfor: nome, email, conhab: 1, depexe: 1 } });
      const u = await prisma.user.create({ data: { email, nome, roleId: (admin ? papelAdmin : papelComum).id } });
      return { id: u.id, token: signToken({ userId: u.id, role: admin ? "admin" : papelComum.name }, "15m") };
    };
    const consultorTeste = await criarPessoa(CODFOR, EMAIL_CONSULTOR, "ZZ-TESTE Consultor");
    const gestorTeste = await criarPessoa(CODFOR_GESTOR, EMAIL_GESTOR, "ZZ-TESTE Gestor");
    const colegaTeste = await criarPessoa(CODFOR_COLEGA, EMAIL_COLEGA, "ZZ-TESTE Colega");
    const adminConsultor = await criarPessoa(CODFOR_ADMIN, EMAIL_ADMIN_CONSULTOR, "ZZ-TESTE Admin Consultor", true);
    const admin = await prisma.user.create({ data: { email: EMAIL_ADMIN, nome: "ZZ-TESTE Admin", roleId: papelAdmin.id } });
    const tokenAdmin = signToken({ userId: admin.id, role: "admin" }, "15m");
    await prisma.departamentoGestor.create({ data: { codemp: CODEMP, depexe: 1, usuges: BigInt(CODFOR_GESTOR) } });
    for (const codfor of [CODFOR, CODFOR_COLEGA, CODFOR_ADMIN]) {
      await prisma.departamentoTime.create({ data: { codemp: CODEMP, depexe: 1, codusu: BigInt(codfor), sitreg: "A" } });
    }

    // pa1 e pa2 = proposta 1 (itens 1 e 2); pb = proposta 2; pc = proposta 3.
    const definicoes = [
      { codpro: 1, seqite: 1 },
      { codpro: 1, seqite: 2 },
      { codpro: 2, seqite: 1 },
      { codpro: 3, seqite: 1 },
    ];
    const ids: number[] = [];
    for (const [i, d] of definicoes.entries()) {
      await prisma.propostaItem.create({
        data: { codemp: CODEMP, codpro: d.codpro, seqite: d.seqite, numprj: d.codpro, codser: "ZZ", codfpj: 1, depexe: 1, despro: `${NOME_ATIVIDADE} ${i + 1}` },
      });
      const a = await prisma.atividadeConsultor.create({
        data: {
          codemp: CODEMP, codpro: d.codpro, seqite: d.seqite, codfor: CODFOR, qtdhor: 100_000, sitreg: "A", fasid: CODEMP,
          colunaId: colunaAFazer.id, seqati: SEQATI_BASE + BigInt(i + 1),
        },
      });
      ids.push(a.id);
    }
    const [pa1, pa2, pb, pc] = ids;

    const app = express();
    app.use(express.json());
    app.use(attachCorrelationId);
    app.use("/atividades", atividadesRouter);
    app.use("/apontamentos", apontamentosRouter);
    app.use("/jornadas", jornadasRouter);
    servidor = app.listen(0, "127.0.0.1");
    await new Promise<void>((ok) => servidor!.once("listening", () => ok()));
    const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

    async function chamar(token: string, metodo: string, rota: string, corpo?: unknown): Promise<{ status: number; dados: any }> {
      const r = await fetch(base + rota, {
        method: metodo,
        headers: { Authorization: `Bearer ${token}`, ...(corpo === undefined ? {} : { "Content-Type": "application/json" }) },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
      });
      const texto = await r.text();
      return { status: r.status, dados: texto ? JSON.parse(texto) : null };
    }
    const eu = (metodo: string, rota: string, corpo?: unknown) => chamar(consultorTeste.token, metodo, rota, corpo);
    const adm = (metodo: string, rota: string, corpo?: unknown) => chamar(tokenAdmin, metodo, rota, corpo);
    const admC = (metodo: string, rota: string, corpo?: unknown) => chamar(adminConsultor.token, metodo, rota, corpo);
    const gestor = (metodo: string, rota: string, corpo?: unknown) => chamar(gestorTeste.token, metodo, rota, corpo);
    const colega = (metodo: string, rota: string, corpo?: unknown) => chamar(colegaTeste.token, metodo, rota, corpo);

    const definirChaves = (permiteEditarProprios: boolean, permiteExecucaoSimultanea: boolean) =>
      prisma.configuracaoApontamentoConsultor.upsert({
        where: { codemp_codfor: { codemp: CODEMP, codfor: CODFOR } },
        create: { codemp: CODEMP, codfor: CODFOR, permiteEditarProprios, permiteExecucaoSimultanea },
        update: { permiteEditarProprios, permiteExecucaoSimultanea },
      });
    const abertas = () => prisma.atividadeSessaoExecucao.findMany({ where: { fim: null, atividade: { codemp: CODEMP } }, orderBy: { id: "asc" } });
    const ultimaSessao = (atividadeId: number) =>
      prisma.atividadeSessaoExecucao.findFirstOrThrow({ where: { atividadeId, excluidaEm: null }, orderBy: { id: "desc" } });
    const eventosChaves = () => prisma.auditEvento.findMany({ where: { codemp: CODEMP, eventoTipo: { in: EVENTOS_CHAVES } }, orderBy: { id: "asc" } });

    const CONFIG = `/jornadas/${CODEMP}/${CODFOR}`;
    const CONFIG_ADMIN = `/jornadas/${CODEMP}/${CODFOR_ADMIN}`;

    console.log("\n1. Meta diária: as duas permissões são só do admin, nunca no próprio registro");
    let r = await adm("GET", CONFIG);
    conferir(
      r.status === 200 && r.dados.permiteEditarProprios === false && r.dados.permiteExecucaoSimultanea === false && r.dados.podeEditarChavesAdmin === true,
      "admin vê as duas desligadas por padrão e pode alterar",
      r.dados
    );
    r = await gestor("GET", CONFIG);
    conferir(r.status === 200 && r.dados.podeEditarChavesAdmin === false && r.dados.podeEditarConfiguracao === true, "líder vê, edita dias/tolerância mas não as permissões", r.dados);
    r = await gestor("PUT", `${CONFIG}/configuracao-apontamento`, { permiteEditarProprios: true });
    conferir(r.status === 403, "líder ligando a permissão: 403", r);
    r = await gestor("PUT", `${CONFIG}/configuracao-apontamento`, { permiteExecucaoSimultanea: true });
    conferir(r.status === 403, "líder ligando a execução simultânea: 403", r);
    r = await gestor("PUT", `${CONFIG}/configuracao-apontamento`, {
      diasRetroativos: 0, toleranciaTetoMin: 5, permiteEditarProprios: false, permiteExecucaoSimultanea: false,
    });
    conferir(r.status === 200, "líder salvando o card com as permissões iguais às gravadas: 200", r);
    r = await eu("GET", CONFIG);
    conferir(r.status === 200 && r.dados.permiteEditarProprios === undefined && r.dados.podeVerConfiguracao === false, "consultor comum nem recebe as permissões", r.dados);
    r = await eu("PUT", `${CONFIG}/configuracao-apontamento`, { permiteEditarProprios: true });
    conferir(r.status === 403, "o próprio consultor ligando a permissão: 403", r);
    r = await admC("PUT", `${CONFIG_ADMIN}/configuracao-apontamento`, { permiteEditarProprios: true });
    conferir(r.status === 403, "admin que é consultor ligando no PRÓPRIO registro: 403", r);
    r = await adm("PUT", `${CONFIG}/configuracao-apontamento`, { permiteEditarProprios: "sim" });
    conferir(r.status === 400, "valor que não é booleano: 400", r);
    r = await adm("PUT", `${CONFIG}/configuracao-apontamento`, {});
    conferir(r.status === 400, "corpo vazio: 400", r);
    conferir((await eventosChaves()).length === 0, "nenhuma recusa gerou auditoria");
    r = await adm("PUT", `${CONFIG}/configuracao-apontamento`, { permiteEditarProprios: true, permiteExecucaoSimultanea: true });
    conferir(r.status === 200 && r.dados.permiteEditarProprios === true && r.dados.permiteExecucaoSimultanea === true, "admin liga as duas: 200", r);
    let eventos = await eventosChaves();
    conferir(
      eventos.length === 2 && EVENTOS_CHAVES.every((t) => eventos.some((e) => e.eventoTipo === t)),
      "um evento de auditoria por permissão alterada",
      eventos.map((e) => e.eventoTipo)
    );
    r = await adm("PUT", `${CONFIG}/configuracao-apontamento`, { permiteEditarProprios: true, permiteExecucaoSimultanea: true });
    conferir(r.status === 200 && (await eventosChaves()).length === 2, "salvar de novo o mesmo valor não gera auditoria");
    r = await adm("GET", CONFIG);
    conferir(r.dados.permiteEditarProprios === true && r.dados.permiteExecucaoSimultanea === true, "GET devolve as duas ligadas", r.dados);
    r = await adm("PUT", `${CONFIG}/configuracao-apontamento`, { permiteExecucaoSimultanea: false });
    conferir(r.status === 200 && (await eventosChaves()).length === 3, "desligar uma gera um evento só", r);

    console.log("\n2. Editar a própria sessão pendente");
    const agora = Date.now();
    const min = (n: number) => new Date(agora + n * 60_000);
    const sessaoPendente = (atividadeId: number, iniN: number, fimN: number, observacao: string | null = TEXTO(1)) =>
      prisma.atividadeSessaoExecucao.create({
        data: { atividadeId, colunaId: colunaEmAndamento.id, origem: "manual", inicio: min(iniN), fim: min(fimN), observacao },
      });
    const s1 = await sessaoPendente(pa1, -110, -80);
    const s1b = await sessaoPendente(pa2, -30, -20, TEXTO(2));
    const sb = await sessaoPendente(pb, -70, -40, TEXTO(3));
    const iso = (d: Date) => d.toISOString();
    const PATCH = (id: number) => `/apontamentos/${id}/sessao-pendente`;

    await definirChaves(false, false);
    r = await eu("GET", "/apontamentos/sessoes-pendentes");
    conferir(r.dados.sessoes.find((s: any) => s.id === s1.id)?.podeManterSessao === false, "chave desligada: a tela não oferece o link do ID");
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(min(-105)), fim: iso(min(-80)) });
    conferir(r.status === 404, "chave desligada: o consultor não altera a própria sessão (404)", r);

    await definirChaves(true, false);
    r = await eu("GET", "/apontamentos/sessoes-pendentes");
    conferir(r.dados.sessoes.find((s: any) => s.id === s1.id)?.podeManterSessao === true, "chave ligada: o link do ID é oferecido");
    r = await colega("PATCH", PATCH(s1.id), { inicio: iso(min(-105)), fim: iso(min(-80)) });
    conferir(r.status === 404, "chave ligada só vale para o dono: o colega recebe 404", r);
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(min(-105)), fim: iso(min(-80)) });
    let apos = await prisma.atividadeSessaoExecucao.findUniqueOrThrow({ where: { id: s1.id } });
    conferir(r.status === 200 && r.dados.alterado === true && Math.abs(apos.inicio.getTime() - min(-105).getTime()) < 61_000, "o dono muda o horário da própria sessão", r);
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(min(-105)), fim: iso(min(-80)), descricao: "curta" });
    conferir(r.status === 400 && r.dados.codigo === "descricao_invalida", "descrição curta: 400", r);
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(min(-105)), fim: iso(min(-80)), descricao: TEXTO(4) });
    apos = await prisma.atividadeSessaoExecucao.findUniqueOrThrow({ where: { id: s1.id } });
    conferir(r.status === 200 && apos.observacao === TEXTO(4), "descrição válida é gravada", r);
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(min(-20)), fim: iso(min(90)) });
    conferir(r.status === 400 && /futuro/.test(r.dados.error), "horário no futuro: 400", r);
    const ontem = (d: Date) => new Date(d.getTime() - 24 * 3_600_000);
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(ontem(min(-105))), fim: iso(ontem(min(-80))) });
    conferir(r.status === 409 && /hoje/.test(r.dados.error), "dia fora da janela de dias retroativos (0 = só hoje): 409", r);
    r = await adm("PATCH", PATCH(s1b.id), { inicio: iso(ontem(min(-30))), fim: iso(ontem(min(-20))) });
    conferir(r.status === 200, "o admin não passa pela janela: move uma sessão para ontem", r);
    r = await eu("PATCH", PATCH(s1b.id), { inicio: iso(ontem(min(-29))), fim: iso(ontem(min(-20))) });
    conferir(r.status === 409, "sessão de ontem: o dono não mexe no horário (janela vale no dia original)", r);
    const s1bGravada = await prisma.atividadeSessaoExecucao.findUniqueOrThrow({ where: { id: s1b.id } });
    r = await eu("PATCH", PATCH(s1b.id), { inicio: iso(s1bGravada.inicio), fim: iso(s1bGravada.fim!), descricao: TEXTO(5) });
    conferir(r.status === 200, "mas ajustar só a descrição dela continua permitido", r);
    const proprio = await prisma.auditEvento.findMany({ where: { codemp: CODEMP, eventoTipo: "APONTAMENTO_SESSAO_ALTERADA" } });
    conferir(proprio.some((e) => (e.metadata as any)?.proprio === true), "a auditoria marca a edição feita pelo próprio consultor");
    conferir(proprio.some((e) => (e.metadata as any)?.proprio !== true), "a edição do admin não é marcada como própria");

    console.log("\n3. Mesmo horário em propostas diferentes");
    // s1 (proposta 1) em -105..-80; sb (proposta 2) em -70..-40; s1b voltou para o dia de hoje pelo admin.
    await adm("PATCH", PATCH(s1b.id), { inicio: iso(min(-30)), fim: iso(min(-20)) });
    const sobreSb = { inicio: iso(min(-65)), fim: iso(min(-45)) };
    r = await eu("PATCH", PATCH(s1.id), sobreSb);
    conferir(r.status === 409, "execução simultânea desligada: sobrepor outra proposta é conflito (409)", r);
    await definirChaves(true, true);
    r = await eu("PATCH", PATCH(s1.id), sobreSb);
    conferir(r.status === 200, "execução simultânea ligada: sobrepor OUTRA proposta é permitido", r);
    r = await eu("PATCH", PATCH(s1.id), { inicio: iso(min(-28)), fim: iso(min(-22)) });
    conferir(r.status === 409, "ligada, mas na MESMA proposta (sessão da proposta 1) continua sendo conflito", r);
    const confl = (cod: number, c: boolean) => (async () => {
      await definirChaves(true, c);
      return conflitosDoIntervalo(CODEMP, CODFOR, min(-60), min(-50), { codpro: cod, ignorarSessaoId: s1.id });
    })();
    conferir((await confl(1, true)).length === 0, "função: proposta 1 sobre a sessão da 2 → sem conflito com a chave ligada");
    conferir((await confl(2, true)).length >= 1, "função: proposta 2 sobre a própria proposta → conflito");
    conferir((await confl(1, false)).length >= 1, "função: chave desligada → conflito");
    r = await eu("GET", "/apontamentos/sessoes-pendentes");
    conferir(r.status === 200, "lista de pendentes segue respondendo", r.status);

    console.log("\n4. Execução: chave desligada mantém o comportamento de sempre");
    await definirChaves(false, false);
    // As sessões de teste acima já têm descrição válida, então nada bloqueia o início.
    r = await eu("POST", `/atividades/${pa1}/start`);
    conferir(r.status === 200, "inicia a atividade 1", r);
    r = await eu("POST", `/atividades/${pb}/start`);
    conferir(r.status === 409 && r.dados.codigo === "descrever_em_andamento", "iniciar outra: 409 descrever_em_andamento (pausa a que está rodando)", r);
    const sessaoPa1 = await ultimaSessao(pa1);
    r = await eu("POST", `/atividades/${pb}/start`, { observacaoEmAndamento: TEXTO(6), sessaoEmAndamentoId: sessaoPa1.id });
    conferir(r.status === 200 && r.dados.pausadas?.length === 1 && r.dados.pausada?.id === pa1, "reenvio pausa a anterior; resposta traz pausada e pausadas", r.dados);
    conferir((await abertas()).length === 1, "só uma sessão aberta");
    r = await eu("POST", `/atividades/${pb}/stop`, { observacao: TEXTO(7) });
    conferir(r.status === 200 && (await abertas()).length === 0, "para a atividade", r);

    console.log("\n5. Execução simultânea ligada");
    await definirChaves(false, true);
    r = await eu("POST", `/atividades/${pa1}/start`);
    conferir(r.status === 200 && (r.dados.pausadas ?? []).length === 0, "sem nada em execução, inicia direto", r);
    const sessao1 = await ultimaSessao(pa1);
    r = await eu("POST", `/atividades/${pb}/start`);
    conferir(
      r.status === 409 && r.dados.codigo === "escolher_em_andamento" && r.dados.emAndamento.length === 1 &&
        r.dados.emAndamento[0].sessaoId === sessao1.id && r.dados.emAndamento[0].mesmaProposta === false,
      "com outra rodando: 409 escolher_em_andamento com a lista",
      r.dados
    );
    conferir((await abertas()).length === 1, "a pergunta não parou nada");
    r = await eu("POST", `/atividades/${pb}/start`, { emAndamentoVistas: [sessao1.id], interromper: [] });
    conferir(r.status === 200 && (r.dados.pausadas ?? []).length === 0, "escolhendo não interromper nenhuma: inicia e a outra segue", r);
    conferir((await abertas()).length === 2, "as duas estão em execução (propostas 1 e 2)");
    const sessaoB = await ultimaSessao(pb);

    r = await eu("POST", `/atividades/${pc}/start`, { emAndamentoVistas: [sessao1.id], interromper: [] });
    conferir(r.status === 409 && r.dados.codigo === "escolher_em_andamento" && r.dados.emAndamento.length === 2 && /mudaram/.test(r.dados.error), "lista desatualizada: 409 com a lista nova", r.dados);
    r = await eu("POST", `/atividades/${pc}/start`, { emAndamentoVistas: [sessao1.id, sessaoB.id], interromper: [{ sessaoId: sessaoB.id, observacao: "curta" }] });
    conferir(r.status === 400 && r.dados.codigo === "descricao_invalida" && (await abertas()).length === 2, "interromper com descrição curta: 400 e nada muda", r);
    r = await eu("POST", `/atividades/${pc}/start`, { emAndamentoVistas: [sessao1.id, sessaoB.id], interromper: [{ sessaoId: sessaoB.id, observacao: TEXTO(8) }] });
    const aposB = await prisma.atividadeSessaoExecucao.findUniqueOrThrow({ where: { id: sessaoB.id } });
    const ativB = await prisma.atividadeConsultor.findUniqueOrThrow({ where: { id: pb } });
    const idsAbertas = (await abertas()).map((s) => s.atividadeId).sort((a, b) => a - b);
    conferir(
      r.status === 200 && r.dados.pausadas?.length === 1 && r.dados.pausadas[0].id === pb && aposB.fim != null && aposB.observacao === TEXTO(8) && ativB.colunaId === colunaAFazer.id,
      "interromper só a escolhida: ela fecha com a descrição e volta para A Fazer",
      r.dados
    );
    conferir(idsAbertas.join() === [pa1, pc].sort((a, b) => a - b).join(), "seguem em execução a 1 e a 3", idsAbertas);
    const ev = await prisma.auditEvento.findFirst({ where: { codemp: CODEMP, eventoTipo: "ATIVIDADE_PARADA", entidadeId: { contains: String(pb) } }, orderBy: { id: "desc" } });
    conferir(/simult/i.test(String((ev?.metadata as any)?.motivo ?? "")), "o motivo da parada registra a execução simultânea", ev?.metadata);

    const sessaoC = await ultimaSessao(pc);
    r = await eu("POST", `/atividades/${pa2}/start`, { emAndamentoVistas: [sessao1.id, sessaoC.id], interromper: [{ sessaoId: sessaoC.id, observacao: TEXTO(9) }] });
    conferir(r.status === 409 && r.dados.codigo === "escolher_em_andamento" && /mesma proposta/.test(r.dados.error), "deixar a da MESMA proposta rodando: 409", r.dados);
    const lista = r.dados.emAndamento as { sessaoId: number; mesmaProposta: boolean }[];
    conferir(lista.find((x) => x.sessaoId === sessao1.id)?.mesmaProposta === true && lista.find((x) => x.sessaoId === sessaoC.id)?.mesmaProposta === false, "a lista marca qual é da mesma proposta");
    conferir((await abertas()).length === 2, "a recusa não parou nada");
    r = await eu("POST", `/atividades/${pa2}/start`, {
      emAndamentoVistas: [sessao1.id, sessaoC.id],
      interromper: [{ sessaoId: sessao1.id, observacao: TEXTO(10) }],
    });
    conferir(r.status === 200 && r.dados.pausadas?.length === 1 && r.dados.pausadas[0].id === pa1, "interrompendo a da mesma proposta: inicia", r.dados);
    conferir((await abertas()).map((s) => s.atividadeId).sort((a, b) => a - b).join() === [pc, pa2].sort((a, b) => a - b).join(), "seguem em execução a 3 e a 2");

    r = await eu("PATCH", `/atividades/${pb}/mover`, { colunaId: colunaEmAndamento.id });
    conferir(r.status === 409 && r.dados.codigo === "escolher_em_andamento", "arrastar o card para Em Andamento também pergunta", r);

    console.log("\n6. Sessões abertas e vigia");
    await prisma.atividadeSessaoExecucao.updateMany({ where: { fim: null, atividade: { codemp: CODEMP } }, data: { fechamentoSolicitadoEm: new Date() } });
    r = await eu("GET", "/atividades/minha-sessao-aberta");
    conferir(r.status === 200 && r.dados.sessoes?.length === 2 && r.dados.sessao != null, "devolve todas as sessões abertas", r.dados?.sessoes?.length);
    conferir(
      (await abertas()).every((s) => s.fechamentoSolicitadoEm == null),
      "a consulta cancela o agendamento de parada de TODAS"
    );
    conferir(new Set(r.dados.sessoes.map((s: any) => s.atividadeId)).size === 2 && r.dados.sessoes.every((s: any) => typeof s.codpro === "number"), "cada sessão traz a própria atividade");

    console.log("\n7. Quem não é o dono inicia sem descrever e interrompe só as da mesma proposta");
    // Hoje: pc (proposta 3) e pa2 (proposta 1) abertas. O admin inicia pa1 (proposta 1) pelo consultor.
    r = await adm("POST", `/atividades/${pa1}/start`);
    const idsFim = (await abertas()).map((s) => s.atividadeId).sort((a, b) => a - b);
    conferir(r.status === 200 && r.dados.pausadas?.length === 1 && r.dados.pausadas[0].id === pa2, "admin: a da mesma proposta é interrompida, sem pergunta", r.dados);
    conferir(idsFim.join() === [pa1, pc].sort((a, b) => a - b).join(), "a de outra proposta continua em execução", idsFim);
    const semTexto = await ultimaSessao(pa2);
    conferir(semTexto.observacao === null || semTexto.observacao === undefined || semTexto.observacao === "", "e fica sem descrição (quem descreve é o consultor)", semTexto.observacao);
    r = await eu("POST", `/atividades/${pb}/start`, { emAndamentoVistas: (await abertas()).map((s) => s.id), interromper: [] });
    conferir(r.status === 409 && r.dados.codigo === "descricao_pendente", "e o consultor fica bloqueado de iniciar outra até descrever", r.dados);

    console.log("\n8. Nada foi para o Senior");
    conferir((await prisma.ratItem.count({ where: { codemp: CODEMP } })) === 0 && (await prisma.rat.count({ where: { codemp: CODEMP } })) === 0, "nenhuma RAT nem item criado");
    conferir((await prisma.sincronizacaoPendente.count({ where: { atividadeId: { in: ids } } })) === 0, `nada na fila de envio (fila geral antes: ${filaAntes})`);
  } finally {
    servidor?.close();
    await limpar();
  }

  const sobrou =
    (await prisma.atividadeConsultor.count({ where: { codemp: CODEMP } })) +
    (await prisma.consultor.count({ where: { codemp: CODEMP } })) +
    (await prisma.configuracaoApontamentoConsultor.count({ where: { codemp: CODEMP } })) +
    (await prisma.departamentoTime.count({ where: { codemp: CODEMP } })) +
    (await prisma.user.count({ where: { email: { in: EMAILS } } }));
  conferir(sobrou === 0, "dados de teste apagados");
  console.log(falhas === 0 ? "\nTodos os critérios verificados passaram." : `\n${falhas} critério(s) falharam.`);
}

main()
  .then(() => (process.exitCode = falhas === 0 ? 0 : 1))
  .catch((error) => {
    console.error("Erro ao rodar a verificação:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
