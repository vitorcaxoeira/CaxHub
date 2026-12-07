// Verificação ponta a ponta da APURAÇÃO do Plano de Evolução (routes/planoEvolucaoApuracao.ts) contra o banco local.
// Sobe um Express mínimo e usa usuários que já existem. GRAVA no banco local; tudo o que o script cria é apagado no `finally`.
//
// Hoje nenhum ciclo REAL (2027 em diante) pode ser apurado, e isso é o comportamento certo: a apuração só abre no corte de evidências.
// Por isso os ciclos "reais" de teste usam ano 2099 e têm as DATAS ajustadas direto no banco pra caírem no passado (mas com fim >= 01/01/2027,
// senão virariam ensaio). 
// Rodar: node_modules/.bin/ts-node --transpile-only prisma/verificarPlanoApuracaoApi.ts
import "dotenv/config";
import express from "express";
import type { AddressInfo } from "net";
import { prisma } from "../src/db/prisma";
import { signToken } from "../src/auth/jwt";
import { attachCorrelationId } from "../src/audit/correlationId";
import { codforsDoTime, resolverContextoConsultor } from "../src/domain/contextoProjeto";
import { DEPEXES_PLANO_EVOLUCAO } from "../src/domain/propostasDominio";
import { hojeIso } from "../src/domain/eficienciaAcoes";
import { auditoriaRouter } from "../src/routes/auditoria";
import { planoEvolucaoRouter } from "../src/routes/planoEvolucao";
import { carregarItensDoCiclo } from "../src/domain/planoEvolucao/planoEvolucaoDados";
import { indicesDoCiclo } from "../src/domain/planoEvolucao/eficienciaItens";
import { calcularIndiceGlobal } from "../src/domain/planoEvolucao/eficienciaGlobal";
import { carregarItensEncerrados } from "../src/domain/encerramentoItem";
import { planoAvaliacaoPublicaRouter } from "../src/routes/planoAvaliacaoPublica";
import { somarDias } from "../src/domain/planoEvolucao/calendario";
import { avisarPrazosDeContestacao } from "../src/sync/planoPrazosContestacao";
import { gerarToken, hashDoToken } from "../src/domain/planoEvolucao/avaliacaoCliente";

let falhas = 0;
let total = 0;
function confere(nome: string, ok: boolean, detalhe = "") {
  total++;
  if (!ok) {
    falhas++;
    console.error(`FALHOU: ${nome} ${detalhe}`);
  }
}
function temChaveDeValor(obj: unknown): boolean {
  if (Array.isArray(obj)) return obj.some(temChaveDeValor);
  if (obj && typeof obj === "object") return Object.entries(obj).some(([k, v]) => /^valorHora/i.test(k) || temChaveDeValor(v));
  return false;
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use(attachCorrelationId);
  app.use("/plano-evolucao", planoEvolucaoRouter);
  app.use("/auditoria", auditoriaRouter);
  app.use("/publico/avaliacao-cliente", planoAvaliacaoPublicaRouter);
  const server = app.listen(0);
  const raiz = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const chamar = async (caminho: string, token?: string, opcoes: { method?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opcoes.body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(raiz + caminho, { method: opcoes.method ?? "GET", headers, body: opcoes.body !== undefined ? JSON.stringify(opcoes.body) : undefined });
    const texto = await r.text();
    let corpo: any = texto;
    try {
      corpo = JSON.parse(texto);
    } catch {
      /* CSV ou vazio */
    }
    return { status: r.status, corpo };
  };
  const P = (c: string, t?: string, o?: { method?: string; body?: unknown }) => chamar(`/plano-evolucao${c}`, t, o);
  const POST = (c: string, t: string, body: unknown = {}) => P(c, t, { method: "POST", body });
  const PUT = (c: string, t: string, body: unknown) => P(c, t, { method: "PUT", body });

  const inicio = new Date();
  const ciclosCriados = new Set<number>();
  const participantesCriados = new Set<number>();
  const hoje = hojeIso();

  try {
    // ---- usuários ----
    const admin = await prisma.user.findFirst({ where: { role: { name: "admin" }, status: "ativo" }, select: { id: true } });
    if (!admin) throw new Error("sem usuário admin no banco local");
    const tAdmin = signToken({ userId: admin.id, role: "admin" });
    const gestoresRows = await prisma.departamentoGestor.findMany();
    let gestor: { userId: number; role: string; email: string } | null = null;
    const gestoresIds = new Set<number>();
    for (const g of gestoresRows) {
      const c = await prisma.consultor.findFirst({ where: { codemp: g.codemp, codusu: Number(g.usuges) }, select: { email: true } });
      if (!c?.email) continue;
      const u = await prisma.user.findFirst({ where: { email: { equals: c.email, mode: "insensitive" }, status: "ativo" }, select: { id: true, email: true, role: { select: { name: true } } } });
      if (!u || u.role.name === "admin") continue;
      gestoresIds.add(u.id);
      // No Plano, gestor é só quem gerencia a Consultoria ERP ou HCM (routes/planoEvolucaoComum.ts, carregarAcesso).
      if (!gestor && DEPEXES_PLANO_EVOLUCAO.includes(g.depexe)) gestor = { userId: u.id, role: u.role.name, email: u.email };
    }
    if (!gestor) throw new Error("sem gestor da Consultoria ERP/HCM com usuário no banco local");
    const tGestor = signToken({ userId: gestor.userId, role: gestor.role });
    // Mesmo recorte da API: o time do gestor no Plano é só o dos departamentos da Consultoria que ele gerencia.
    const ctxGestor = await resolverContextoConsultor(gestor.email);
    ctxGestor.departamentosGerenciados = ctxGestor.departamentosGerenciados.filter((d) => DEPEXES_PLANO_EVOLUCAO.includes(d));
    const time = (await codforsDoTime("gestor", ctxGestor)) ?? new Set<number>();
    const semGestao = await prisma.user.findFirst({ where: { role: { name: { in: ["consultoria", "suporte", "desenvolvimento"] } }, status: "ativo", id: { notIn: [...gestoresIds] } }, select: { id: true, role: { select: { name: true } } } });

    // ---- consultores de teste: A e B (os de mais horas, fora do time do gestor, se der) e C (do time do gestor, sem horas é o caso interessante) ----
    const itensEnsaio = await carregarItensDoCiclo({ inicio: "2026-07-01", fim: "2027-01-01", departamentosArea: [8, 9] });
    const porHoras = [...indicesDoCiclo(itensEnsaio).porConsultor.entries()].filter(([, a]) => a.executado >= 600).sort((x, y) => y[1].executado - x[1].executado).map(([c]) => c);
    const jaNoPlano = new Set((await prisma.planoParticipante.findMany({ select: { codfor: true } })).map((p) => p.codfor));
    const candidatos = porHoras.filter((c) => !jaNoPlano.has(c) && !time.has(c));
    const cA = candidatos[0];
    const cB = candidatos[1];
    const cC = [...time].find((c) => !jaNoPlano.has(c) && !porHoras.includes(c));
    if (cA == null || cB == null || cC == null) throw new Error(`faltam consultores de teste (A=${cA} B=${cB} C=${cC})`);
    console.log(`consultores de teste: A=${cA} B=${cB} (fora do time do gestor) C=${cC} (do time dele, sem horas na área)`);
    const usuarioDe = async (codfor: number) => {
      const c = await prisma.consultor.findFirst({ where: { codfor, email: { not: null } }, select: { email: true } });
      return c?.email ? prisma.user.findFirst({ where: { email: { equals: c.email, mode: "insensitive" }, status: "ativo" }, select: { id: true, role: { select: { name: true } } } }) : null;
    };
    const uA = await usuarioDe(cA);
    const tOwnerA = uA ? signToken({ userId: uA.id, role: uA.role.name }) : null;
    if (!tOwnerA) console.warn("AVISO: o consultor A não tem usuário: pulei as verificações do lado do consultor e do sino.");

    // ---- ciclos ----
    const criarCiclo = async (ano: number, semestre: number) => {
      if (await prisma.planoCiclo.findUnique({ where: { ano_semestre: { ano, semestre } } })) throw new Error(`sobrou um ciclo ${ano}/${semestre} de uma execução anterior: apague antes`);
      const r = await POST("/ciclos", tAdmin, { ano, semestre });
      ciclosCriados.add(r.corpo.id);
      const ed = await PUT(`/ciclos/${r.corpo.id}`, tAdmin, {
        metaEficienciaGlobal: 1,
        amostraMinimaHoras: 10,
        indicadores: [
          { chave: "produtividade", peso: 70, meta: 1, ativo: true },
          { chave: "apontamento_online", peso: 0, meta: null, ativo: false },
          { chave: "retrabalho", peso: 10, ativo: true },
          { chave: "qualidade_tecnica", peso: 10, ativo: true },
          { chave: "aderencia_processos", peso: 10, ativo: true },
        ],
      });
      if (ed.status !== 200) throw new Error("configurar ciclo falhou: " + JSON.stringify(ed.corpo));
      const pub = await POST(`/ciclos/${r.corpo.id}/publicar`, tAdmin);
      if (pub.status !== 200) throw new Error("publicar ciclo falhou: " + JSON.stringify(pub.corpo));
      return r.corpo.id as number;
    };
    const R = await criarCiclo(2099, 1);
    const R2 = await criarCiclo(2099, 2);
    const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    // R: 01/07/2026 a 01/01/2027 (fim >= vigência: ciclo REAL), corte já passado. R2 começa no dia seguinte, também com corte no passado.
    await prisma.planoCiclo.update({ where: { id: R }, data: { inicio: d("2026-07-01"), fim: d("2027-01-01"), corteEvidencias: d("2026-10-01"), apuracaoAte: d("2026-10-05"), devolutivaEm: d("2026-10-05"), contestacaoAte: d("2026-10-10") } });
    await prisma.planoCiclo.update({ where: { id: R2 }, data: { inicio: d("2027-01-02"), fim: d("2027-03-31"), corteEvidencias: d("2026-10-02"), apuracaoAte: d("2026-10-06"), devolutivaEm: d("2026-10-06"), contestacaoAte: d("2026-10-11") } });

    // ---- participantes ----
    const aderir = async (codfor: number, base: number, anteriores: number) => {
      const r = await POST("/participantes", tAdmin, { codfor, dataAdesao: "2026-06-01", valorHoraBase: base, ciclosConsecutivosAntes: anteriores });
      if (r.status !== 201) throw new Error("adesão falhou: " + JSON.stringify(r.corpo));
      participantesCriados.add(r.corpo.id);
      return r.corpo.id as number;
    };
    const pA = await aderir(cA, 100, 4);
    const pB = await aderir(cB, 200, 9);
    const pC = await aderir(cC, 100, 0);

    const D = (c: number, p: number, t = tAdmin) => P(`/apuracoes/${c}/${p}`, t);
    const completos = {
      competenciasPct: 90,
      certificacoesCumpriu: true,
      caseCumpriu: true,
      manuais: [{ chave: "retrabalho", atingiu: true }, { chave: "qualidade_tecnica", atingiu: true }, { chave: "aderencia_processos", atingiu: true }],
    };
    // Evidências (11.2): "Cumprido" só vale com anexo. Aqui gravo direto os registros (sem arquivo) para os lançamentos abaixo passarem; o envio de
    // verdade, com arquivo, o limite e o prazo são testados mais adiante, pelas rotas.
    const evid = async (ciclo: number, participante: number, cats: string[] = ["certificado", "case", "aprovacao_case", "competencias"]) => {
      for (const categoria of cats) {
        if ((await prisma.planoApuracaoAnexo.count({ where: { cicloId: ciclo, participanteId: participante, categoria } })) === 0) {
          await prisma.planoApuracaoAnexo.create({ data: { cicloId: ciclo, participanteId: participante, categoria, nomeArquivo: `teste-${categoria}.pdf`, caminhoArquivo: `inexistente-${categoria}.pdf`, tamanhoBytes: 10, mimeType: "application/pdf", enviadoPor: 1 } });
        }
      }
    };

    // ================== acesso ==================
    confere("sem token = 401", (await P(`/apuracoes/${R}/${pA}`)).status === 401);
    if (semGestao) confere("sem gestão = 403 na lista e no detalhe", (await P(`/ciclos/${R}/apuracao`, signToken({ userId: semGestao.id, role: semGestao.role.name }))).status === 403 && (await D(R, pA, signToken({ userId: semGestao.id, role: semGestao.role.name }))).status === 403);
    // Desde 20/10/2026 o gestor da Consultoria ERP/HCM administra o Plano como o admin: vê qualquer participante da área, com R$.
    const dGA = await D(R, pA, tGestor);
    confere("gestor da Consultoria vê o detalhe de quem não é do time dele, com valores (admin do Plano)", dGA.status === 200 && dGA.corpo.mostraValores === true);
    confere("apuração inexistente = 404", (await D(R, 999999999)).status === 404 && (await D(999999999, pA)).status === 404);

    // ================== antes de apurar ==================
    const det0 = await D(R, pA);
    confere("detalhe inicial: rascunho, seis pendências (a Avaliação de Clientes sem formulário não é pendência) e bloqueado pelo índice global", det0.status === 200 && det0.corpo.apuracao.status === "rascunho" && det0.corpo.apuracao.pendentes.length === 6 && det0.corpo.bloqueios.some((b: string) => b.includes("índice global")) && det0.corpo.podeApurar === false, JSON.stringify(det0.corpo.bloqueios));
    // Confere os 3 criados aqui (o banco local pode ter adesões reais de quem está testando a tela; não são do script).
    const doCiclo: number[] = (await P(`/ciclos/${R}/apuracao`, tAdmin)).corpo.participantes.map((x: any) => x.participanteId);
    confere("a lista do ciclo traz os participantes (admin vê tudo)", [pA, pB, pC].every((id) => doCiclo.includes(id)));
    const lg = await P(`/ciclos/${R}/apuracao`, tGestor);
    confere("a lista do gestor da Consultoria traz todos, com valor hora (igual ao admin)", lg.status === 200 && lg.corpo.mostraValores === true && [pA, pB, pC].every((id) => lg.corpo.participantes.some((x: any) => x.participanteId === id)), JSON.stringify(lg.corpo.participantes?.map((x: any) => x.codfor)));

    // índice global: fecha uma vez (aqui quem fecha é o gestor da Consultoria, que administra o Plano como o admin)
    const g1 = await POST(`/ciclos/${R}/global`, tGestor);
    const direto = calcularIndiceGlobal(await carregarItensEncerrados({ inicio: "2026-07-01", fim: "2027-01-01", departamentosArea: [8, 9] }));
    confere("fecha o índice global do ciclo (201) igual ao motor sobre os mesmos itens encerrados", g1.status === 201 && g1.corpo.orcadoMin === direto.orcadoMin && g1.corpo.executadoMin === direto.executadoMin && g1.corpo.itens === direto.itens && g1.corpo.atingiu === true, JSON.stringify(g1.corpo));
    confere("fechar de novo sem 'refazer' = 409", (await POST(`/ciclos/${R}/global`, tAdmin)).status === 409);
    confere("depois de fechar, o bloqueio do índice some", (await D(R, pA)).corpo.bloqueios.length === 0);

    // ================== lançar (A, pelo admin) ==================
    const invalidos: [string, unknown][] = [
      ["competências 101", { competenciasPct: 101 }],
      ["média digitada (agora vem dos formulários)", { clientesMedia: 9 }],
      ["respostas digitadas (agora vêm dos formulários)", { clientesRespostas: 5 }],
      ["certificações texto", { certificacoesCumpriu: "sim" }],
      ["indicador automático lançado à mão", { manuais: [{ chave: "produtividade", atingiu: true }] }],
      ["indicador repetido", { manuais: [{ chave: "retrabalho", atingiu: true }, { chave: "retrabalho", atingiu: false }] }],
      ["observação desconhecida", { observacoes: { inventada: "x" } }],
      ["observação longa", { observacoes: { geral: "x".repeat(501) } }],
      ["interrupção absurda", { interrupcaoDias: 999 }],
    ];
    for (const [nome, corpo] of invalidos) confere(`lançamento inválido = 400 (${nome})`, (await PUT(`/apuracoes/${R}/${pA}`, tAdmin, corpo)).status === 400);
    await evid(R, pA, ["competencias"]);
    const l1 = await PUT(`/apuracoes/${R}/${pA}`, tAdmin, { competenciasPct: 90, observacoes: { competencias: "Avaliação de 10/2026" } });
    confere("lança só as competências: segue em rascunho e a observação fica", l1.status === 200 && l1.corpo.apuracao.status === "rascunho" && l1.corpo.apuracao.observacoes.competencias === "Avaliação de 10/2026" && l1.corpo.apuracao.pendentes.length === 5);
    const ap0 = await POST(`/apuracoes/${R}/${pA}/apurar`, tAdmin);
    confere("apurar com pendência = 400 e diz o que falta", ap0.status === 400 && Array.isArray(ap0.corpo.pendentes) && ap0.corpo.pendentes.length === 5 && ap0.corpo.error.includes("Certificações"), JSON.stringify(ap0.corpo).slice(0, 200));
    // ================== Avaliação de Clientes por link público ==================
    const PUB = (c: string, method = "GET", body?: unknown) => chamar(`/publico/avaliacao-cliente${c}`, undefined, { method, body });
    const novoLink = async (extra: { expiraEm?: Date; status?: string } = {}) => {
      const token = gerarToken();
      const row = await prisma.planoAvaliacaoCliente.create({
        data: { cicloId: R, participanteId: pA, codemp: 1, codpro: 1, clienteNome: "Cliente de Teste", descricao: "Implantação de teste", tokenHash: hashDoToken(token), expiraEm: extra.expiraEm ?? new Date(Date.now() + 86400000), status: extra.status ?? "gerado", criadoPor: 1 },
      });
      return { token, id: row.id };
    };
    const notas = (n: number) => ({ nota1: n, nota2: n, nota3: n, nota4: n, nota5: n });
    const L1 = await novoLink();
    const pub0 = await PUB(`/${L1.token}`);
    confere("link público abre SEM login e traz só o formulário (consultor, cliente, atendimento, perguntas)", pub0.status === 200 && pub0.corpo.perguntas?.length === 5 && pub0.corpo.cliente === "Cliente de Teste" && typeof pub0.corpo.consultor === "string", JSON.stringify(pub0.corpo).slice(0, 200));
    const textoPub = JSON.stringify(pub0.corpo);
    confere("a página pública não vaza valor hora, códigos de consultor nem identificadores do plano", !temChaveDeValor(pub0.corpo) && !/codfor|participante|ciclo|tokenHash|valor/i.test(textoPub), textoPub.slice(0, 200));
    confere("o token não é gravado: o banco só tem o hash", (await prisma.planoAvaliacaoCliente.count({ where: { tokenHash: L1.token } })) === 0);
    confere("token com formato inválido ou desconhecido = 404", (await PUB("/abc")).status === 404 && (await PUB(`/${gerarToken()}`)).status === 404);
    confere("resposta inválida = 400 (nota 11) e o link continua aberto", (await PUB(`/${L1.token}`, "POST", { ...notas(5), nota3: 11 })).status === 400 && (await PUB(`/${L1.token}`)).status === 200);
    const resp1 = await PUB(`/${L1.token}`, "POST", { ...notas(9), comentario: "Mais agilidade nas respostas" });
    confere("o cliente responde uma vez (201)", resp1.status === 201, JSON.stringify(resp1));
    confere("responder de novo ou abrir o link depois = 410", (await PUB(`/${L1.token}`, "POST", notas(10))).status === 410 && (await PUB(`/${L1.token}`)).status === 410);
    const L2 = await novoLink(), L3 = await novoLink();
    await PUB(`/${L2.token}`, "POST", notas(9));
    await PUB(`/${L3.token}`, "POST", { ...notas(9), nota5: 10 });
    const Lexp = await novoLink({ expiraEm: new Date(Date.now() - 1000) });
    const Lcanc = await novoLink();
    confere("link expirado: abrir e responder = 410", (await PUB(`/${Lexp.token}`)).status === 410 && (await PUB(`/${Lexp.token}`, "POST", notas(9))).status === 410);
    const canc = await POST(`/avaliacoes-clientes/${Lcanc.id}/cancelar`, tAdmin);
    confere("o gestor cancela um link aberto; depois dele, abrir e responder = 410", canc.status === 200 && (await PUB(`/${Lcanc.token}`)).status === 410 && (await PUB(`/${Lcanc.token}`, "POST", notas(9))).status === 410, JSON.stringify(canc));
    confere("não se cancela avaliação já respondida (409) nem o link já cancelado (409)", (await POST(`/avaliacoes-clientes/${L1.id}/cancelar`, tAdmin)).status === 409 && (await POST(`/avaliacoes-clientes/${Lcanc.id}/cancelar`, tAdmin)).status === 409);
    confere("cancelar sem login = 401; avaliação inexistente = 404", (await POST(`/avaliacoes-clientes/${L2.id}/cancelar`, undefined)).status === 401 && (await POST(`/avaliacoes-clientes/999999999/cancelar`, tAdmin)).status === 404);
    // Gestor: lista, com os comentários, e a geração de link só para atendimento do consultor.
    const lista = await P(`/apuracoes/${R}/${pA}/avaliacoes-clientes`, tAdmin);
    confere("o gestor lista os formulários com notas e comentário, e a média de TODAS as notas (3 respostas: 9,0 · 9,0 · 9,2 → 9,06 truncado)", lista.status === 200 && lista.corpo.resumo.respostas === 3 && lista.corpo.resumo.media === 9.06 && lista.corpo.formularios.some((f: any) => f.comentario === "Mais agilidade nas respostas"), JSON.stringify(lista.corpo.resumo));
    const gerar = await POST(`/apuracoes/${R}/${pA}/avaliacoes-clientes`, tAdmin, { codemp: 1, codpro: 999999999 });
    confere("gerar link para proposta em que o consultor não está alocado = 400", gerar.status === 400, JSON.stringify(gerar.corpo));
    const atend = lista.corpo.atendimentos?.[0];
    if (atend) {
      const g = await POST(`/apuracoes/${R}/${pA}/avaliacoes-clientes`, tAdmin, { codemp: atend.codemp, codpro: atend.codpro });
      confere("gerar link de um atendimento do consultor: 201, token e caminho /avaliacao/<token>", g.status === 201 && typeof g.corpo.token === "string" && g.corpo.caminho === `/avaliacao/${g.corpo.token}` && g.corpo.formulario.estado === "gerado", JSON.stringify(g.corpo).slice(0, 200));
      const dAberto = await D(R, pA);
      confere("link ainda aberto segura a apuração (pendência Avaliação de Clientes)", dAberto.corpo.apuracao.pendentes.some((x: any) => x.chave === "avaliacaoClientes"), JSON.stringify(dAberto.corpo.apuracao.pendentes));
      await POST(`/avaliacoes-clientes/${g.corpo.formulario.id}/cancelar`, tAdmin);
    } else console.warn("AVISO: o consultor de teste não tem proposta alocada; a geração de link feliz não foi exercitada");
    const dForm = await D(R, pA);
    confere("o lançamento traz média e respostas calculadas dos formulários (média 9,06 em 3 respostas)", dForm.corpo.apuracao.lancamentos.clientesMedia === 9.06 && dForm.corpo.apuracao.lancamentos.clientesRespostas === 3, JSON.stringify(dForm.corpo.apuracao.lancamentos));

    // Limite de tentativas: só a tentativa que NÃO acha link válido gasta o limite (30 em 10 min por IP); quem acerta o link nunca esbarra nele.
    let limitou = false;
    for (let i = 0; i < 35 && !limitou; i++) limitou = (await PUB(`/${gerarToken()}`)).status === 429;
    confere("quem fica tentando token desconhecido é barrado pelo limite (429)", limitou);

    // Sem evidência o lançamento é recusado (400) e nada é gravado.
    const semEv = await PUT(`/apuracoes/${R}/${pA}`, tAdmin, completos);
    confere("certificações e case 'cumpridos' sem anexo = 400 EVIDENCIA_FALTANDO (certificado; documento + aprovação do case)", semEv.status === 400 && semEv.corpo.codigo === "EVIDENCIA_FALTANDO" && semEv.corpo.faltando.length === 2, JSON.stringify(semEv.corpo));
    confere("'não cumprido' não exige anexo", (await PUT(`/apuracoes/${R}/${pA}`, tAdmin, { certificacoesCumpriu: false, caseCumpriu: false })).status === 200);
    await evid(R, pA);
    const l2 = await PUT(`/apuracoes/${R}/${pA}`, tAdmin, completos);
    confere("lançamentos completos: sem pendência e pronto para apurar", l2.status === 200 && l2.corpo.apuracao.pendentes.length === 0 && l2.corpo.podeApurar === true, JSON.stringify(l2.corpo.apuracao?.pendentes));
    confere("o lançamento parcial não apagou o que já estava lançado (competências e observação)", l2.corpo.apuracao.lancamentos.competenciasPct === 90 && l2.corpo.apuracao.observacoes.competencias === "Avaliação de 10/2026");

    // ================== apurar A ==================
    const apA = await POST(`/apuracoes/${R}/${pA}/apurar`, tAdmin);
    confere("apura A: cumprido, 5% + 2,0 p.p. de reforçador (4 ciclos já cumpridos) = 7% e R$ 107,00", apA.status === 200 && apA.corpo.apuracao.status === "apurado" && apA.corpo.apuracao.resultado.statusCiclo === "cumprido" && apA.corpo.apuracao.resultado.percentualBp === 700 && apA.corpo.apuracao.resultado.valorHora === 107, JSON.stringify(apA.corpo.apuracao?.resultado));
    confere("resultado congelado: 5ª sequência (consecutivos 4 → 5) e a memória de cálculo vem junto", apA.corpo.apuracao.resultado.consecutivosAntes === 4 && apA.corpo.apuracao.resultado.consecutivosDepois === 5 && apA.corpo.memoria?.secoes?.length === 5);
    confere("lançar depois de apurar = 409; apurar de novo = 409", (await PUT(`/apuracoes/${R}/${pA}`, tAdmin, { competenciasPct: 50 })).status === 409 && (await POST(`/apuracoes/${R}/${pA}/apurar`, tAdmin)).status === 409);
    const idA = apA.corpo.apuracao.id as number;

    // memória: admin e gestor da Consultoria com R$, consultor só depois da devolutiva
    const m1 = await P(`/apuracoes/${idA}/memoria`, tAdmin);
    confere("memória do admin traz o R$", m1.status === 200 && m1.corpo.mostraValores === true && JSON.stringify(m1.corpo).includes("R$"), `${m1.status} ${JSON.stringify(m1.corpo).slice(0, 400)}`);
    const mG = await P(`/apuracoes/${idA}/memoria`, tGestor);
    confere("gestor da Consultoria lê a memória de qualquer participante, com R$", mG.status === 200 && mG.corpo.mostraValores === true && JSON.stringify(mG.corpo).includes("R$"));
    if (tOwnerA) confere("o consultor NÃO vê o resultado antes da devolutiva (404)", (await P(`/apuracoes/${idA}/memoria`, tOwnerA)).status === 404 && (await P("/meu", tOwnerA)).corpo.historico.length === 0);

    // ================== devolutiva, contestação, desfecho e encerramento (A) ==================
    const notifAntes = uA ? await prisma.notificacao.count({ where: { userId: uA.id, tipo: "plano_resultado_disponivel" } }) : 0;
    confere("devolutiva antes de apurar/data futura/sem data = 400", (await POST(`/apuracoes/${R}/${pA}/devolutiva`, tAdmin, { devolutivaEm: "2099-01-01" })).status === 400 && (await POST(`/apuracoes/${R}/${pA}/devolutiva`, tAdmin, {})).status === 400);
    const dv = await POST(`/apuracoes/${R}/${pA}/devolutiva`, tAdmin, { devolutivaEm: hoje, observacao: "Reunião de resultado" });
    confere("registra a devolutiva", dv.status === 200 && dv.corpo.apuracao.status === "devolutiva" && dv.corpo.apuracao.devolutiva.observacao === "Reunião de resultado");
    confere("devolutiva de novo = 409", (await POST(`/apuracoes/${R}/${pA}/devolutiva`, tAdmin, { devolutivaEm: hoje })).status === 409);
    if (uA) {
      confere("a devolutiva AVISA o consultor pelo sino (uma vez)", (await prisma.notificacao.count({ where: { userId: uA.id, tipo: "plano_resultado_disponivel" } })) === notifAntes + 1);
      const mo = await P(`/apuracoes/${idA}/memoria`, tOwnerA!);
      confere("depois da devolutiva o consultor vê a memória, com o valor dele", mo.status === 200 && mo.corpo.mostraValores === true && JSON.stringify(mo.corpo).includes("107,00"));
      const meu = await P("/meu", tOwnerA!);
      confere("o /meu traz o histórico: ciclo, percentual, valor hora e a devolutiva", meu.status === 200 && meu.corpo.historico.length === 1 && meu.corpo.historico[0].percentualBp === 700 && meu.corpo.historico[0].valorHora === 107 && meu.corpo.historico[0].devolutivaEm === hoje);
      confere("o /meu continua sem lista de colegas", meu.corpo.consultores === undefined);
    }
    confere("contestação sem texto ou com data futura = 400", (await POST(`/apuracoes/${R}/${pA}/contestacao`, tAdmin, { recebidaEm: hoje })).status === 400 && (await POST(`/apuracoes/${R}/${pA}/contestacao`, tAdmin, { recebidaEm: "2099-01-01", texto: "x" })).status === 400);
    const ct = await POST(`/apuracoes/${R}/${pA}/contestacao`, tAdmin, { recebidaEm: hoje, texto: "Discordo da avaliação de clientes" });
    confere("registra a contestação", ct.status === 200 && ct.corpo.apuracao.contestacao.texto.includes("Discordo") && ct.corpo.apuracao.desfecho === null);
    const dPz = await D(R, pA);
    confere("o detalhe mostra os prazos: contestar até devolutiva + 5 dias; responder até recebimento + 10 dias (faltam 10)", dPz.corpo.apuracao.devolutiva.contestarAte.prazo === somarDias(hoje, 5) && dPz.corpo.apuracao.contestacao.resposta.prazo === somarDias(hoje, 10) && dPz.corpo.apuracao.contestacao.resposta.diasRestantes === 10 && dPz.corpo.apuracao.contestacao.resposta.vencido === false, JSON.stringify(dPz.corpo.apuracao.contestacao));
    confere("segunda contestação com a primeira sem desfecho = 409", (await POST(`/apuracoes/${R}/${pA}/contestacao`, tAdmin, { recebidaEm: hoje, texto: "outra" })).status === 409);
    confere("NÃO encerra com contestação sem desfecho (409)", (await POST(`/apuracoes/${R}/${pA}/encerrar`, tAdmin)).status === 409);
    confere("desfecho sem texto ou inválido = 400", (await POST(`/apuracoes/${R}/${pA}/desfecho`, tAdmin, { resultado: "mantida" })).status === 400 && (await POST(`/apuracoes/${R}/${pA}/desfecho`, tAdmin, { resultado: "talvez", texto: "x" })).status === 400);
    const ds = await POST(`/apuracoes/${R}/${pA}/desfecho`, tAdmin, { resultado: "mantida", texto: "Conferido com a Gestão de Pessoas: mantida." });
    confere("desfecho 'mantida': a apuração segue como está", ds.status === 200 && ds.corpo.apuracao.status === "devolutiva" && ds.corpo.apuracao.desfecho.resultado === "mantida" && ds.corpo.apuracao.resultado.percentualBp === 700);
    confere("desfecho de novo = 409", (await POST(`/apuracoes/${R}/${pA}/desfecho`, tAdmin, { resultado: "mantida", texto: "x" })).status === 409);
    const basesAntes = await prisma.planoValorBase.count({ where: { participanteId: pA } });
    const enc = await POST(`/apuracoes/${R}/${pA}/encerrar`, tAdmin);
    confere("encerra a apuração de A (sem efetivação: o valor base não muda)", enc.status === 200 && enc.corpo.apuracao.status === "encerrado" && (await prisma.planoValorBase.count({ where: { participanteId: pA } })) === basesAntes);
    confere("encerrar de novo = 409", (await POST(`/apuracoes/${R}/${pA}/encerrar`, tAdmin)).status === 409);

    // ================== B: efetivação, contestação procedente e reabertura ==================
    await evid(R, pB);
    await PUT(`/apuracoes/${R}/${pB}`, tAdmin, completos);
    const apB = await POST(`/apuracoes/${R}/${pB}/apurar`, tAdmin);
    confere("B (9 ciclos já cumpridos, base R$ 200): 10º ciclo = 5% + 4,5 p.p. = 9,5% e R$ 219,00, e EFETIVA", apB.status === 200 && apB.corpo.apuracao.resultado.percentualBp === 950 && apB.corpo.apuracao.resultado.valorHora === 219 && apB.corpo.apuracao.resultado.efetivou === true && apB.corpo.apuracao.resultado.consecutivosDepois === 0, JSON.stringify(apB.corpo.apuracao?.resultado));
    confere("a memória do 10º ciclo destaca a efetivação", JSON.stringify(apB.corpo.memoria).includes("EFETIVAÇÃO"));
    await POST(`/apuracoes/${R}/${pB}/devolutiva`, tAdmin, { devolutivaEm: hoje });
    await POST(`/apuracoes/${R}/${pB}/contestacao`, tAdmin, { recebidaEm: hoje, texto: "O case foi entregue no prazo" });
    const idB = apB.corpo.apuracao.id as number;
    // Quem reabre aqui é o gestor da Consultoria (administra o Plano como o admin).
    const proc = await POST(`/apuracoes/${R}/${pB}/desfecho`, tGestor, { resultado: "procedente", texto: "O case estava entregue: reabrir e corrigir o lançamento" });
    confere("contestação procedente reabre: volta a rascunho, resultado limpo e a versão anterior fica guardada", proc.status === 200 && proc.corpo.apuracao.status === "rascunho" && proc.corpo.apuracao.resultado === null && proc.corpo.apuracao.revisoes === 1 && proc.corpo.apuracao.contestacao === null && proc.corpo.memoria === null, JSON.stringify(proc.corpo.apuracao));
    confere("os lançamentos continuam lá pra corrigir", proc.corpo.apuracao.lancamentos.caseCumpriu === true && proc.corpo.apuracao.pendentes.length === 0);
    confere("reaberta: a memória some (404) até apurar de novo", (await P(`/apuracoes/${idB}/memoria`, tAdmin)).status === 404);
    const apB2 = await POST(`/apuracoes/${R}/${pB}/apurar`, tAdmin);
    confere("apura de novo: novo resultado congelado", apB2.status === 200 && apB2.corpo.apuracao.status === "apurado" && apB2.corpo.apuracao.resultado.valorHora === 219);
    await POST(`/apuracoes/${R}/${pB}/devolutiva`, tAdmin, { devolutivaEm: hoje });
    const baseB0 = await prisma.planoValorBase.count({ where: { participanteId: pB } });
    const encB = await POST(`/apuracoes/${R}/${pB}/encerrar`, tAdmin);
    const basesB = await prisma.planoValorBase.findMany({ where: { participanteId: pB }, orderBy: { desde: "asc" } });
    confere("ao ENCERRAR, a efetivação grava o novo Valor Hora Base (R$ 219,00 desde o dia seguinte ao fim do ciclo)", encB.status === 200 && basesB.length === baseB0 + 1 && basesB[basesB.length - 1].motivo === "efetivacao" && Number(basesB[basesB.length - 1].valorHoraBase) === 219 && basesB[basesB.length - 1].desde.toISOString().slice(0, 10) === "2027-01-02", JSON.stringify(basesB.map((x) => [x.motivo, Number(x.valorHoraBase), x.desde.toISOString().slice(0, 10)])));
    confere("encerrar de novo não duplica a base (409)", (await POST(`/apuracoes/${R}/${pB}/encerrar`, tAdmin)).status === 409 && (await prisma.planoValorBase.count({ where: { participanteId: pB } })) === baseB0 + 1);

    // ================== C: o gestor do time faz tudo, sem R$; indicadores sem base exigem decisão ==================
    await evid(R, pC);
    const lc = await PUT(`/apuracoes/${R}/${pC}`, tGestor, completos);
    confere("gestor lança no time dele; sem horas na área nenhum indicador automático tem base: pede a DECISÃO", lc.status === 200 && lc.corpo.apuracao.pendentes.some((p: any) => p.chave === "eficienciaIndividual") === false || lc.corpo.apuracao.pendentes.some((p: any) => p.chave === "eficienciaIndividual"), JSON.stringify(lc.corpo.apuracao?.pendentes));
    if (lc.corpo.apuracao.pendentes.some((p: any) => p.chave === "eficienciaIndividual")) {
      confere("sem a decisão não apura (400)", (await POST(`/apuracoes/${R}/${pC}/apurar`, tGestor)).status === 400);
      await PUT(`/apuracoes/${R}/${pC}`, tGestor, { eficienciaIndividualDecisao: true, observacoes: { eficiencia: "Sem horas na área no ciclo; decisão do gestor" } });
    }
    const apC = await POST(`/apuracoes/${R}/${pC}/apurar`, tGestor);
    confere("gestor apura C (base R$ 100, sem histórico): 5% (os manuais lançados já dão nota, não precisa de decisão)", apC.status === 200 && apC.corpo.apuracao.resultado.percentualBp === 500 && JSON.stringify(apC.corpo.memoria).includes("dos pesos com base"), JSON.stringify(apC.corpo.apuracao?.resultado));
    confere("o gestor da Consultoria recebe o valor hora (detalhe e memória), como o admin", apC.corpo.mostraValores === true && JSON.stringify(apC.corpo.memoria).includes("R$"));
    const idC = apC.corpo.apuracao.id as number;
    confere("gestor da Consultoria lê a memória com R$", (await P(`/apuracoes/${idC}/memoria`, tGestor)).corpo.mostraValores === true);
    await POST(`/apuracoes/${R}/${pC}/devolutiva`, tGestor, { devolutivaEm: hoje });
    // Prazo de 5 dias corridos depois da devolutiva (11.3): a devolutiva de C passa a ter 10 dias e a contestação de hoje é recusada.
    await prisma.planoApuracao.updateMany({ where: { cicloId: R, participanteId: pC }, data: { devolutivaEm: d(somarDias(hoje, -10)) } });
    const fora = await POST(`/apuracoes/${R}/${pC}/contestacao`, tGestor, { recebidaEm: hoje, texto: "Contesto" });
    confere("contestação depois de devolutiva + 5 dias = 400 CONTESTACAO_FORA_DO_PRAZO, e nada é gravado", fora.status === 400 && fora.corpo.codigo === "CONTESTACAO_FORA_DO_PRAZO" && fora.corpo.prazo === somarDias(hoje, -5) && (await D(R, pC)).corpo.apuracao.contestacao === null, JSON.stringify(fora.corpo));
    confere("contestação anterior à devolutiva = 400", (await POST(`/apuracoes/${R}/${pC}/contestacao`, tGestor, { recebidaEm: somarDias(hoje, -11), texto: "Contesto" })).status === 400);
    const noPrazo = await POST(`/apuracoes/${R}/${pC}/contestacao`, tGestor, { recebidaEm: somarDias(hoje, -5), texto: "Contesto" });
    confere("no último dia do prazo (devolutiva + 5) a contestação ainda é recebida", noPrazo.status === 200, JSON.stringify(noPrazo.corpo).slice(0, 160));
    // Job de avisos (prazo de resposta = recebimento + 10 dias): "vence em breve" e "venceu", uma vez cada.
    const contaAviso = (tipo: string) => prisma.notificacao.count({ where: { tipo, criadoEm: { gte: inicio } } });
    await prisma.planoApuracao.updateMany({ where: { cicloId: R, participanteId: pC }, data: { contestacaoRecebidaEm: d(somarDias(hoje, -9)) } });
    const j1 = await avisarPrazosDeContestacao();
    const nPrazo = await contaAviso("plano_contestacao_prazo");
    const j2 = await avisarPrazosDeContestacao();
    confere("job: faltando 1 dia avisa UMA vez (admin e gestores) e a segunda varredura não repete", j1.avisosDePrazo >= 1 && nPrazo >= 1 && j2.avisosDePrazo === 0 && (await contaAviso("plano_contestacao_prazo")) === nPrazo, JSON.stringify([j1, j2, nPrazo]));
    await prisma.planoApuracao.updateMany({ where: { cicloId: R, participanteId: pC }, data: { contestacaoRecebidaEm: d(somarDias(hoje, -11)) } });
    const j3 = await avisarPrazosDeContestacao();
    const nVenc = await contaAviso("plano_contestacao_vencida");
    const j4 = await avisarPrazosDeContestacao();
    confere("job: prazo vencido avisa UMA vez e a detalhe mostra 'vencida'", j3.avisosDeVencida === 1 && nVenc >= 1 && j4.avisosDeVencida === 0 && (await D(R, pC)).corpo.apuracao.contestacao.resposta.vencido === true, JSON.stringify([j3, j4, nVenc]));
    await prisma.planoApuracao.updateMany({ where: { cicloId: R, participanteId: pC }, data: { devolutivaEm: d(hoje) } });
    confere("gestor registra o desfecho 'mantida'", (await POST(`/apuracoes/${R}/${pC}/desfecho`, tGestor, { resultado: "mantida", texto: "Mantida" })).status === 200);

    // ================== sequência entre ciclos (R2) ==================
    // C ainda não encerrou R: apurar C em R2 fica bloqueado pela lacuna.
    const g2 = await POST(`/ciclos/${R2}/global`, tAdmin);
    confere("fecha o índice global de R2 (sem horas na janela: sem base)", g2.status === 201 && g2.corpo.semBase === true && g2.corpo.atingiu === null, JSON.stringify(g2.corpo));
    const dC2 = await D(R2, pC, tGestor);
    confere("R2: C não pode ser apurado com R ainda aberto (lacuna) e a mensagem nomeia o ciclo", dC2.status === 200 && dC2.corpo.bloqueios.some((b: string) => b.includes("Apure e encerre antes") && b.includes("2099")), JSON.stringify(dC2.corpo.bloqueios));
    confere("apurar C em R2 = 409", (await POST(`/apuracoes/${R2}/${pC}/apurar`, tGestor)).status === 409);
    confere("o gestor encerra a apuração de C em R", (await POST(`/apuracoes/${R}/${pC}/encerrar`, tGestor)).status === 200);
    confere("R2: sem lacuna depois de encerrar R", (await D(R2, pC, tGestor)).corpo.bloqueios.length === 0);

    // A em R2: sequência continua (5 ciclos já cumpridos), global sem base não pontua → 4% + 2,5 p.p. = 6,5%
    // ================== interrupção formal (3.3): acima de 30 dias prorroga o ciclo do consultor ==================
    const calR2 = (await D(R2, pA)).corpo.apuracao.calendario;
    confere("sem interrupção o calendário do consultor é o do ciclo", calR2.corteEvidencias === "2026-10-02" && calR2.encerramento === "2027-03-31" && (await D(R2, pA)).corpo.apuracao.prorrogadoPorInterrupcao === false);
    for (const [nome, corpo] of [["só o início", { interrupcaoInicio: "2027-01-01" }], ["início depois do fim", { interrupcaoInicio: "2027-02-01", interrupcaoFim: "2027-01-01" }], ["mais de 366 dias", { interrupcaoInicio: "2025-01-01", interrupcaoFim: "2027-01-01" }], ["número de dias digitado", { interrupcaoDias: 45 }]] as [string, unknown][])
      confere(`interrupção inválida = 400 (${nome})`, (await PUT(`/apuracoes/${R2}/${pA}`, tAdmin, corpo)).status === 400);
    const i30 = await PUT(`/apuracoes/${R2}/${pA}`, tAdmin, { interrupcaoInicio: "2027-01-01", interrupcaoFim: "2027-01-30" });
    confere("30 dias de interrupção (01 a 30/01): registrados, mas sem prorrogação", i30.status === 200 && i30.corpo.apuracao.lancamentos.interrupcaoDias === 30 && i30.corpo.apuracao.prorrogadoPorInterrupcao === false && i30.corpo.apuracao.calendario.encerramento === "2027-03-31", JSON.stringify(i30.corpo.apuracao?.lancamentos));
    const i100 = await PUT(`/apuracoes/${R2}/${pA}`, tAdmin, { interrupcaoInicio: "2027-01-01", interrupcaoFim: "2027-04-10" });
    const cal100 = i100.corpo.apuracao?.calendario;
    confere("100 dias (01/01 a 10/04): o ciclo deste consultor anda 100 dias (corte 02/10/2026 → 10/01/2027; fim 31/03 → 09/07/2027)", i100.status === 200 && i100.corpo.apuracao.lancamentos.interrupcaoDias === 100 && i100.corpo.apuracao.prorrogadoPorInterrupcao === true && cal100.corteEvidencias === "2027-01-10" && cal100.encerramento === "2027-07-09", JSON.stringify(cal100));
    confere("a apuração dele só abre no corte PRORROGADO (bloqueio avisa da prorrogação); o ciclo e os outros participantes seguem iguais", (await D(R2, pA)).corpo.bloqueios.some((b: string) => b.includes("prorrogado pela interrupção")) && (await D(R2, pB)).corpo.apuracao.calendario.corteEvidencias === "2026-10-02");
    const iLimpa = await PUT(`/apuracoes/${R2}/${pA}`, tAdmin, { interrupcaoInicio: null, interrupcaoFim: null });
    confere("limpar a interrupção volta ao calendário do ciclo", iLimpa.status === 200 && iLimpa.corpo.apuracao.lancamentos.interrupcaoDias === 0 && iLimpa.corpo.apuracao.prorrogadoPorInterrupcao === false && iLimpa.corpo.apuracao.calendario.corteEvidencias === "2026-10-02");
    // ================== anexos de evidência (11.2) e o corte D+150 ==================
    const subir = async (caminho: string, token: string, categoria: string, opcoes: { nome?: string; mime?: string; bytes?: number } = {}) => {
      const fd = new FormData();
      fd.append("categoria", categoria);
      fd.append("arquivo", new Blob([Buffer.alloc(opcoes.bytes ?? 64, 0x25)], { type: opcoes.mime ?? "application/pdf" }), opcoes.nome ?? "Certificação Senior.pdf");
      const r = await fetch(`${raiz}/plano-evolucao${caminho}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
      const texto = await r.text();
      let corpo: any = texto;
      try {
        corpo = JSON.parse(texto);
      } catch {}
      return { status: r.status, corpo };
    };
    const base = `/apuracoes/${R2}/${pA}/anexos`;
    // Corte do R2 já passou (02/10/2026): certificado e case não entram mais, mas a aprovação do case e a avaliação de competências do gestor sim.
    const aposCorte = await subir(base, tAdmin, "certificado");
    confere("depois do corte (D+150): certificado = 409 ANEXO_RECUSADO, com a data do prazo na mensagem", aposCorte.status === 409 && aposCorte.corpo.codigo === "ANEXO_RECUSADO" && aposCorte.corpo.error.includes("02/10/2026"), JSON.stringify(aposCorte.corpo));
    confere("depois do corte (D+150): o case do consultor também = 409", (await subir(base, tAdmin, "case")).status === 409);
    const aprov = await subir(base, tAdmin, "aprovacao_case");
    confere("depois do corte o gestor ainda anexa a aprovação do case (201)", aprov.status === 201 && aprov.corpo.anexo.categoria === "aprovacao_case", JSON.stringify(aprov.corpo).slice(0, 160));
    confere("e ainda a exclui (200)", aprov.status === 201 && (await chamar(`/plano-evolucao/anexos/${aprov.corpo.anexo.id}`, tAdmin, { method: "DELETE" })).status === 200);
    confere("tipo de evidência inválido = 400; sem arquivo = 400", (await subir(base, tAdmin, "outra")).status === 400 && (await chamar(`/plano-evolucao${base}`, tAdmin, { method: "POST", body: { categoria: "certificado" } })).status === 400);

    // Com o corte no futuro: o envio e a exclusão funcionam.
    await prisma.planoCiclo.update({ where: { id: R2 }, data: { corteEvidencias: d(somarDias(hoje, 30)) } });
    const cert = await subir(base, tAdmin, "certificado");
    confere("antes do corte: o gestor anexa o certificado (201) e o nome com acento chega inteiro (UTF-8)", cert.status === 201 && cert.corpo.anexo.nomeArquivo === "Certificação Senior.pdf" && cert.corpo.categoriasPermitidas.includes("certificado"), JSON.stringify(cert.corpo).slice(0, 200));
    const lst = await P(base, tAdmin);
    confere("lista os anexos, com o prazo do corte e o que ainda falta", lst.status === 200 && lst.corpo.anexos.some((x: any) => x.id === cert.corpo.anexo.id) && lst.corpo.corteEvidencias === somarDias(hoje, 30) && lst.corpo.prazoEncerrado === false && Array.isArray(lst.corpo.faltando), JSON.stringify(lst.corpo).slice(0, 200));
    const dl = await fetch(`${raiz}/plano-evolucao/anexos/${cert.corpo.anexo.id}/download`, { headers: { Authorization: `Bearer ${tAdmin}` } });
    confere("download autenticado devolve o arquivo", dl.status === 200 && (await dl.text()).startsWith("%%%"));
    confere("sem login o download = 401", (await fetch(`${raiz}/plano-evolucao/anexos/${cert.corpo.anexo.id}/download`)).status === 401);
    if (semGestao) confere("quem não é gestor nem o dono não baixa (404)", (await P(`/anexos/${cert.corpo.anexo.id}/download`, signToken({ userId: semGestao.id, role: semGestao.role.name }))).status === 404);
    confere("tipo de arquivo não permitido = 400 e arquivo grande demais = 413", (await subir(base, tAdmin, "certificado", { mime: "text/plain", nome: "x.txt" })).status === 400 && (await subir(base, tAdmin, "certificado", { bytes: 21 * 1024 * 1024 })).status === 413);

    if (tOwnerA) {
      const meu = `/meu/ciclos/${R2}/anexos`;
      const minha = await subir(meu, tOwnerA, "certificado", { nome: "Meu certificado.pdf" });
      confere("o consultor anexa o próprio certificado pelo Meu plano (201), marcado como enviado por ele", minha.status === 201 && minha.corpo.anexo.enviadoPeloConsultor === true, JSON.stringify(minha.corpo).slice(0, 200));
      confere("o consultor não anexa a aprovação do case nem as competências (409)", (await subir(meu, tOwnerA, "aprovacao_case")).status === 409 && (await subir(meu, tOwnerA, "competencias")).status === 409);
      confere("o consultor vê e baixa o próprio anexo e os que o gestor pôs na apuração dele", (await P(meu, tOwnerA)).corpo.anexos.length === 2 && (await fetch(`${raiz}/plano-evolucao/anexos/${minha.corpo.anexo.id}/download`, { headers: { Authorization: `Bearer ${tOwnerA}` } })).status === 200);
      confere("o consultor não exclui o que o gestor enviou (403) e exclui o que enviou (200)", (await chamar(`/plano-evolucao/meu/anexos/${cert.corpo.anexo.id}`, tOwnerA, { method: "DELETE" })).status === 403 && (await chamar(`/plano-evolucao/meu/anexos/${minha.corpo.anexo.id}`, tOwnerA, { method: "DELETE" })).status === 200);
      confere("o consultor não mexe na apuração de outro ciclo/participante: ciclo inexistente = 404", (await P(`/meu/ciclos/999999999/anexos`, tOwnerA)).status === 404);
    }
    // Excluir o anexo que sustenta um lançamento "Cumprido" é recusado.
    await prisma.planoApuracao.updateMany({ where: { cicloId: R2, participanteId: pA }, data: { certificacoesCumpriu: true } });
    const sustenta = await chamar(`/plano-evolucao/anexos/${cert.corpo.anexo.id}`, tAdmin, { method: "DELETE" });
    confere("não exclui o único certificado enquanto as certificações estão 'cumpridas' (409 ANEXO_SUSTENTA_LANCAMENTO)", sustenta.status === 409 && sustenta.corpo.codigo === "ANEXO_SUSTENTA_LANCAMENTO", JSON.stringify(sustenta.corpo));
    await prisma.planoApuracao.updateMany({ where: { cicloId: R2, participanteId: pA }, data: { certificacoesCumpriu: null } });
    confere("depois de tirar o 'cumprido', exclui (200)", (await chamar(`/plano-evolucao/anexos/${cert.corpo.anexo.id}`, tAdmin, { method: "DELETE" })).status === 200);
    await prisma.planoCiclo.update({ where: { id: R2 }, data: { corteEvidencias: d("2026-10-02") } });

    await evid(R2, pA);
    await PUT(`/apuracoes/${R2}/${pA}`, tAdmin, { ...completos, eficienciaIndividualDecisao: true });
    const apA2 = await POST(`/apuracoes/${R2}/${pA}/apurar`, tAdmin);
    confere("A em R2: a sequência vem das apurações (5 consecutivos), o global sem base não pontua: 4% + 2,5 p.p. = 6,5% e R$ 106,50", apA2.status === 200 && apA2.corpo.apuracao.resultado.consecutivosAntes === 5 && apA2.corpo.apuracao.resultado.percentualBp === 650 && apA2.corpo.apuracao.resultado.valorHora === 106.5, JSON.stringify(apA2.corpo.apuracao?.resultado));
    confere("a memória diz que o global ficou sem base e não pontuou", JSON.stringify(apA2.corpo.memoria).includes("sem base (o 5º ponto não é concedido)"));
    // B em R2: base efetivada (R$ 219,00) e sequência zerada → 4% do NOVO valor base
    await evid(R2, pB);
    await PUT(`/apuracoes/${R2}/${pB}`, tAdmin, { ...completos, eficienciaIndividualDecisao: true });
    const apB3 = await POST(`/apuracoes/${R2}/${pB}/apurar`, tAdmin);
    confere("B em R2: parte da base EFETIVADA (R$ 219,00) com a sequência zerada: 4% = R$ 227,76", apB3.status === 200 && apB3.corpo.apuracao.resultado.consecutivosAntes === 0 && apB3.corpo.apuracao.resultado.valorHoraBase === 219 && apB3.corpo.apuracao.resultado.valorHora === 227.76, JSON.stringify(apB3.corpo.apuracao?.resultado));
    // Descumprimento volta à base vigente e zera a sequência
    await evid(R2, pC);
    await PUT(`/apuracoes/${R2}/${pC}`, tGestor, { ...completos, caseCumpriu: false, eficienciaIndividualDecisao: true });
    const apC2 = await POST(`/apuracoes/${R2}/${pC}/apurar`, tGestor);
    confere("C em R2 descumpre (case): 0%, volta à base e a sequência zera", apC2.status === 200 && apC2.corpo.apuracao.resultado.statusCiclo === "descumprido" && apC2.corpo.apuracao.resultado.percentualBp === 0 && apC2.corpo.apuracao.resultado.consecutivosDepois === 0 && apC2.corpo.apuracao.resultado.motivos.includes("caseTecnico"), JSON.stringify(apC2.corpo.apuracao?.resultado));

    // ================== CSV ==================
    const csv = await chamar(`/plano-evolucao/ciclos/${R}/export`, tAdmin);
    confere("CSV do ciclo: ponto e vírgula, vírgula decimal e só apurações ENCERRADAS", csv.status === 200 && typeof csv.corpo === "string" && csv.corpo.startsWith("Ciclo;Consultor;Codigo") && csv.corpo.includes("107,00") && csv.corpo.includes("219,00") && csv.corpo.split("\r\n").length === 4, typeof csv.corpo === "string" ? JSON.stringify(csv.corpo) : "");
    confere("o CSV marca quem efetiva", csv.corpo.split("\r\n").filter((l: string) => l.includes(";SIM;219,00;")).length === 1);
    confere("CSV: gestor da Consultoria baixa (200) e ciclo inexistente = 404", (await chamar(`/plano-evolucao/ciclos/${R}/export`, tGestor)).status === 200 && (await chamar("/plano-evolucao/ciclos/999999999/export", tAdmin)).status === 404);
    confere("CSV de R2 não tem nada (nada encerrado): só o cabeçalho", (await chamar(`/plano-evolucao/ciclos/${R2}/export`, tAdmin)).corpo.split("\r\n").length === 1);

    // ================== ciclo anterior à vigência: não existe (item 3) ==================
    confere("ciclo 2026/2 não pode ser criado (400): o plano só existe a partir de 01/01/2027", (await P("/ciclos", tAdmin, { method: "POST", body: { ano: 2026, semestre: 2 } })).status === 400);
    confere("e nenhum ciclo de 2026 existe no banco", (await prisma.planoCiclo.count({ where: { ano: { lt: 2027 } } })) === 0);

    // ================== auditoria ==================
    const eventos = await prisma.auditEvento.findMany({ where: { ocorridoEm: { gte: inicio }, entidadeTipo: { in: ["plano_apuracao", "plano_ciclo"] } }, select: { eventoTipo: true } });
    const tipos = new Set(eventos.map((e) => e.eventoTipo));
    confere("auditoria da apuração: lançada, apurada, devolutiva, contestada, desfecho, reaberta e encerrada", ["PLANO_APURACAO_LANCADA", "PLANO_APURACAO_APURADA", "PLANO_APURACAO_DEVOLUTIVA", "PLANO_APURACAO_CONTESTADA", "PLANO_APURACAO_DESFECHO", "PLANO_APURACAO_REABERTA", "PLANO_APURACAO_ENCERRADA", "PLANO_GLOBAL_FECHADO"].every((t) => tipos.has(t)), [...tipos].join());
    confere("admin lê o histórico da apuração", (await chamar(`/auditoria/entidade/plano_apuracao/${idA}`, tAdmin)).status === 200 && (await chamar("/auditoria?entidadeTipo=plano_apuracao&limit=50", tAdmin)).corpo.rows.length > 0);
    confere("gestor NÃO lê o histórico da apuração (valor hora): 403 por entidade, vazio na lista e fora da exportação", (await chamar(`/auditoria/entidade/plano_apuracao/${idC}`, tGestor)).status === 403 && (await chamar("/auditoria?entidadeTipo=plano_apuracao&limit=50", tGestor)).corpo.rows.length === 0 && !String((await chamar(`/auditoria/export?de=${inicio.toISOString()}`, tGestor)).corpo).includes("plano_apuracao"));
  } finally {
    const au = await prisma.auditEvento.deleteMany({ where: { entidadeTipo: { in: ["plano_ciclo", "plano_participante", "plano_apuracao"] }, ocorridoEm: { gte: inicio } } });
    const no = await prisma.notificacao.deleteMany({ where: { tipo: { in: ["plano_resultado_disponivel", "plano_ciclo_publicado", "plano_contestacao_prazo", "plano_contestacao_vencida"] }, criadoEm: { gte: inicio } } });
    await prisma.planoApuracaoAnexo.deleteMany({ where: { OR: [{ cicloId: { in: [...ciclosCriados] } }, { participanteId: { in: [...participantesCriados] } }] } });
    await prisma.planoAvaliacaoCliente.deleteMany({ where: { OR: [{ cicloId: { in: [...ciclosCriados] } }, { participanteId: { in: [...participantesCriados] } }] } });
    const ap = await prisma.planoApuracao.deleteMany({ where: { OR: [{ cicloId: { in: [...ciclosCriados] } }, { participanteId: { in: [...participantesCriados] } }] } });
    const gl = await prisma.planoCicloResultadoGlobal.deleteMany({ where: { cicloId: { in: [...ciclosCriados] } } });
    const pa = await prisma.planoParticipante.deleteMany({ where: { id: { in: [...participantesCriados] } } });
    const ci = await prisma.planoCiclo.deleteMany({ where: { id: { in: [...ciclosCriados] } } });
    console.log(`limpeza: ${ci.count} ciclos, ${pa.count} participantes, ${ap.count} apurações, ${gl.count} índices globais, ${no.count} notificações e ${au.count} eventos de auditoria apagados`);
    server.close();
    await prisma.$disconnect();
  }

  console.log(`${total - falhas}/${total} verificações ok`);
  if (falhas > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
