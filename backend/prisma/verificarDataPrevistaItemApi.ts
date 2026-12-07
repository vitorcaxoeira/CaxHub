// Verificação ponta a ponta da DATA PREVISTA DE FIM obrigatória do item da área (Plano de Evolução, decisão de 07/12/2026) contra o banco local.
// Sobe um Express mínimo com /alocacao e /atividades. Não cria alocação nem move cartão de verdade: prova as recusas (que não gravam nada) e a
// gravação da data no modo "item". O que o script grava (PropostaItemPlanejamento) é apagado no `finally`.
// Rodar: node_modules/.bin/ts-node --transpile-only prisma/verificarDataPrevistaItemApi.ts
import "dotenv/config";
import express from "express";
import type { AddressInfo } from "net";
import { prisma } from "../src/db/prisma";
import { signToken } from "../src/auth/jwt";
import { attachCorrelationId } from "../src/audit/correlationId";
import { alocacaoRouter } from "../src/routes/alocacao";
import { atividadesRouter } from "../src/routes/atividades";
import { DEPEXES_PLANO_EVOLUCAO, SITPRO_ALOCAVEL } from "../src/domain/propostasDominio";
import { exigeDataPrevistaFim, garantirDataPrevistaFimItem, itemTemDataPrevistaFim, moverEncerraItem } from "../src/domain/encerramentoItem";

let total = 0;
let falhas = 0;
function confere(nome: string, ok: boolean, detalhe = "") {
  total++;
  if (!ok) {
    falhas++;
    console.error(`FALHOU: ${nome} ${detalhe}`);
  }
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use(attachCorrelationId);
  app.use("/alocacao", alocacaoRouter);
  app.use("/atividades", atividadesRouter);
  const server = app.listen(0);
  const raiz = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const chamar = async (caminho: string, token: string, method = "GET", body?: unknown) => {
    const r = await fetch(raiz + caminho, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const texto = await r.text();
    let corpo: any = texto;
    try {
      corpo = JSON.parse(texto);
    } catch {}
    return { status: r.status, corpo };
  };

  let criado: { codemp: number; codpro: number; seqite: number } | null = null;
  try {
    confere("regra pura: só depexe 8/9 exige a data", DEPEXES_PLANO_EVOLUCAO.every((d) => exigeDataPrevistaFim(d)) && !exigeDataPrevistaFim(3) && !exigeDataPrevistaFim(null));

    const admin = await prisma.user.findFirst({ where: { role: { name: "admin" }, status: "ativo" }, select: { id: true } });
    if (!admin) throw new Error("sem usuário admin no banco local");
    const t = signToken({ userId: admin.id });

    // Candidato: item da área, proposta alocável, SEM data prevista, com UMA alocação ativa fora de coluna final (o cartão que encerraria o item).
    const colunasFinais = (await prisma.quadroColuna.findMany({ where: { ehFinal: true }, select: { id: true } })).map((c) => c.id);
    if (colunasFinais.length === 0) throw new Error("o quadro não tem coluna final");
    const candidatos = await prisma.atividadeConsultor.findMany({
      where: { sitreg: "A", removidoEmSenior: null, OR: [{ colunaId: null }, { colunaId: { notIn: colunasFinais } }] },
      select: { id: true, codemp: true, codpro: true, seqite: true, colunaId: true },
      orderBy: { id: "desc" },
      take: 400,
    });
    let alvo: (typeof candidatos)[number] | null = null;
    let depexe: number | null = null;
    for (const c of candidatos) {
      const item = await prisma.propostaItem.findUnique({ where: { codemp_codpro_seqite: { codemp: c.codemp, codpro: c.codpro, seqite: c.seqite } }, select: { depexe: true, removidoEmSenior: true } });
      if (!item || item.removidoEmSenior != null || !exigeDataPrevistaFim(item.depexe)) continue;
      const proposta = await prisma.proposta.findUnique({ where: { codemp_codpro: { codemp: c.codemp, codpro: c.codpro } }, select: { sitpro: true } });
      if (!proposta?.sitpro || !SITPRO_ALOCAVEL.includes(proposta.sitpro)) continue;
      if (await itemTemDataPrevistaFim(c.codemp, c.codpro, c.seqite)) continue;
      const enc = await moverEncerraItem(c.id);
      if (!enc?.encerra) continue; // precisa ser o cartão que fecharia o item
      alvo = c;
      depexe = item.depexe;
      break;
    }
    if (!alvo || depexe == null) {
      console.warn("AVISO: sem item da área, sem data prevista e com cartão que encerraria o item no banco local; só a regra pura foi conferida");
    } else {
      const { codemp, codpro, seqite } = alvo;
      const modoItem = (await prisma.propostaModoAlocacao.findUnique({ where: { codemp_codpro: { codemp, codpro } } }))?.modo === "item";
      console.log(`item de teste: ${codemp}/${codpro} item ${seqite} (depexe ${depexe}, cartão ${alvo.id}, modo ${modoItem ? "item" : "estrutura"})`);

      // ---- ao ENCERRAR: mover o cartão para a coluna final é recusado (409) e nada muda ----
      const final = colunasFinais[0];
      // Quem move é o dono do cartão (o admin não move cartão de outro consultor).
      const dono = await prisma.atividadeConsultor.findUnique({ where: { id: alvo.id }, select: { codfor: true, codemp: true } });
      const consultorDono = await prisma.consultor.findFirst({ where: { codemp: dono!.codemp, codfor: dono!.codfor }, select: { email: true } });
      const userDono = consultorDono?.email ? await prisma.user.findFirst({ where: { email: { equals: consultorDono.email, mode: "insensitive" }, status: "ativo" }, select: { id: true } }) : null;
      const tMover = userDono ? signToken({ userId: userDono.id }) : t;
      const m1 = await chamar(`/atividades/${alvo.id}/mover`, tMover, "PATCH", { colunaId: final });
      confere("encerrar item da área sem data prevista = 409 DATA_PREVISTA_ITEM", m1.status === 409 && m1.corpo?.codigo === "DATA_PREVISTA_ITEM", JSON.stringify(m1));
      const depois = await prisma.atividadeConsultor.findUnique({ where: { id: alvo.id }, select: { colunaId: true } });
      confere("o cartão não saiu da coluna", depois?.colunaId === alvo.colunaId);

      // ---- ao ALOCAR (modo item): sem a data = 400; data inválida = 400; com data válida grava no item ----
      if (modoItem) {
        const corpoBase = { codfor: 1, qtdhor: 99999999, fasid: 1 };
        const a1 = await chamar(`/alocacao/itens/${codemp}/${codpro}/${seqite}/alocacoes`, t, "POST", corpoBase);
        confere("alocar item da área sem data prevista = 400 DATA_PREVISTA_ITEM", a1.status === 400 && a1.corpo?.codigo === "DATA_PREVISTA_ITEM", JSON.stringify(a1));
        const a2 = await chamar(`/alocacao/itens/${codemp}/${codpro}/${seqite}/alocacoes`, t, "POST", { ...corpoBase, dataPrevistaFimItem: "2027-02-30" });
        confere("data prevista do item impossível = 400", a2.status === 400 && /inválida/.test(a2.corpo?.error ?? ""), JSON.stringify(a2));
        confere("nada foi gravado pelas recusas", !(await itemTemDataPrevistaFim(codemp, codpro, seqite)));

        // PATCH do planejamento agora vale no modo item (antes devolvia 400 "não está no modo de alocação por estrutura")
        criado = { codemp, codpro, seqite };
        const p1 = await chamar(`/alocacao/propostas/${codemp}/${codpro}/itens/${seqite}/planejamento`, t, "PATCH", { dataPrevistaInicio: "2027-03-10", dataPrevistaFim: "2027-03-01" });
        confere("planejamento no modo item: início depois do fim = 400", p1.status === 400, JSON.stringify(p1));
        const p2 = await chamar(`/alocacao/propostas/${codemp}/${codpro}/itens/${seqite}/planejamento`, t, "PATCH", { dataPrevistaFim: "2027-03-31" });
        confere("planejamento no modo item: grava a data prevista de fim (200)", p2.status === 200 && (await itemTemDataPrevistaFim(codemp, codpro, seqite)), JSON.stringify(p2));
        const g = await garantirDataPrevistaFimItem({ codemp, codpro, seqite, depexe, codusu: null });
        confere("com a data cadastrada, a alocação passa a exigência", g.ok === true);
      } else {
        // Modo estrutura: a alocação em lote também exige a data do item (que é editada no Cronograma).
        // Quem aloca é o gestor do departamento do item (o admin não aloca por departamento).
        let tGestor = t;
        for (const g of await prisma.departamentoGestor.findMany({ where: { codemp, depexe } })) {
          const c = await prisma.consultor.findFirst({ where: { codemp, codusu: Number(g.usuges) }, select: { email: true } });
          const u = c?.email ? await prisma.user.findFirst({ where: { email: { equals: c.email, mode: "insensitive" }, status: "ativo" }, select: { id: true } }) : null;
          if (u) {
            tGestor = signToken({ userId: u.id });
            break;
          }
        }
        const l1 = await chamar(`/alocacao/itens/${codemp}/${codpro}/${seqite}/alocar-lote`, tGestor, "POST", { destino: { tipo: "item" }, consultores: [{ codfor: dono!.codfor, qtdhor: 1 }] });
        confere("alocar em lote item da área sem data prevista = 400 DATA_PREVISTA_ITEM", l1.status === 400 && l1.corpo?.codigo === "DATA_PREVISTA_ITEM", JSON.stringify(l1));
      }
    }
  } finally {
    if (criado) await prisma.propostaItemPlanejamento.deleteMany({ where: criado });
    server.close();
    await prisma.$disconnect();
  }
  console.log(`${total - falhas}/${total} verificações ok`);
  if (falhas > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
