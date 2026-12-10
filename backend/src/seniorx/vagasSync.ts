import cron from "node-cron";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { SITUACOES_VAGA, seniorx, type SituacaoVaga } from "./client";
import { mapearInterrupcao, mapearVaga } from "./mapeamento";
import { executarJob } from "./execucao";

export const JOB_NAME = "seniorx-vagas-sync";
// Depois dos jobs do Kyria (04:30 a 06:15). Vagas mudam pouco: 1x por dia basta; o botão "Sincronizar" cobre o resto.
export const CRON_EXPR = "45 6 * * *";

type Cliente = Pick<typeof seniorx, "listarTodasVagas" | "detalheDaVaga" | "interrupcoesDaVaga">;
type Db = Pick<typeof prisma, "seniorxVaga" | "seniorxVagaInterrupcao" | "$transaction">;

/**
 * Lê as vagas das 4 situações (lista) e o detalhe + as suspensões de cada uma (modo usuário de RH, context=HR), e grava no espelho.
 * - Se a LISTA falhar em qualquer situação, o job inteiro falha e NADA é marcado como removido (lista parcial não prova que a vaga sumiu).
 * - Se só o detalhe ou as suspensões de uma vaga falharem, ela entra com o que a lista trouxe (`semDetalhe`) e o resto segue.
 * - Vaga que existia e não veio em nenhuma lista fica com `removida_em_senior` preenchido; nunca é apagada.
 */
export async function executarVagas(cliente: Cliente = seniorx, db: Db = prisma, agora: () => Date = () => new Date()): Promise<string> {
  const inicio = agora();
  const t0 = Date.now();

  const vistas = new Map<string, { lista: any; situacao: SituacaoVaga }>();
  for (const situacao of SITUACOES_VAGA) {
    for (const lista of await cliente.listarTodasVagas(situacao)) {
      if (lista?.id) vistas.set(String(lista.id), { lista, situacao });
    }
  }

  let semDetalhe = 0;
  let interrupcoes = 0;
  for (const [id, { lista, situacao }] of vistas) {
    let detalhe: any | null = null;
    try {
      detalhe = await cliente.detalheDaVaga(id);
    } catch {
      semDetalhe++;
    }
    const { vistoEmSync, removidaEmSenior, ...linha } = mapearVaga(lista, detalhe, situacao, inicio);
    const { id: _id, etapas, ...semId } = linha;
    // Sem detalhe, só os campos da lista são atualizados: o detalhe gravado antes não é apagado por uma falha de hoje.
    const atualizacaoDaLista = {
      titulo: linha.titulo,
      local: linha.local,
      situacao: linha.situacao,
      solicitante: linha.solicitante,
      recrutadorNome: linha.recrutadorNome,
      inscritos: linha.inscritos,
      triados: linha.triados,
      sla: linha.sla,
      naoLidas: linha.naoLidas,
      preenchidas: linha.preenchidas,
      bancoTalentos: linha.bancoTalentos,
      vindaDoRecrutamento: linha.vindaDoRecrutamento,
      abertaEm: linha.abertaEm,
      concluidaEm: linha.concluidaEm,
      semDetalhe: true,
      vistoEmSync,
      removidaEmSenior: null,
    };
    const completa = { ...semId, etapas: (etapas as Prisma.InputJsonValue | null) ?? Prisma.DbNull, vistoEmSync, removidaEmSenior: null };
    await db.seniorxVaga.upsert({
      where: { id },
      create: { id, ...completa },
      update: detalhe === null ? atualizacaoDaLista : completa,
    });

    try {
      const lidas = (await cliente.interrupcoesDaVaga(id)).filter((x) => x?.id).map((x) => mapearInterrupcao(id, x));
      await db.$transaction([db.seniorxVagaInterrupcao.deleteMany({ where: { vagaId: id } }), db.seniorxVagaInterrupcao.createMany({ data: lidas, skipDuplicates: true })]);
      interrupcoes += lidas.length;
    } catch {
      // Mantém as suspensões já gravadas.
    }
  }

  // Lista vazia nas 4 situações é suspeita (sessão sem permissão, por exemplo): não marca tudo como removido.
  const removidas =
    vistas.size > 0 ? (await db.seniorxVaga.updateMany({ where: { vistoEmSync: { lt: inicio }, removidaEmSenior: null }, data: { removidaEmSenior: inicio } })).count : 0;

  const aviso = semDetalhe > 0 ? `, ${semDetalhe} sem detalhe` : "";
  return `${vistas.size} vagas${aviso}, ${interrupcoes} suspensões, ${removidas} removidas em ${((Date.now() - t0) / 1000).toFixed(1)}s`;
}

export async function runSeniorxVagasSync(): Promise<void> {
  await executarJob(JOB_NAME, "listVacancies + getVacancy + getVacancyInterruptions", () => executarVagas());
}

export function scheduleSeniorxVagasSync(): void {
  cron.schedule(CRON_EXPR, runSeniorxVagasSync);
}
