import cron from "node-cron";
import { prisma } from "../db/prisma";
import { hojeIso } from "../domain/eficienciaAcoes";
import { criarNotificacao } from "../domain/notificacoes";
import { DEPEXES_PLANO_EVOLUCAO } from "../domain/propostasDominio";
import { diasEntre, prazoParaResponder } from "../domain/planoEvolucao/calendario";

// Prazo de RESPOSTA da contestação do Plano de Evolução (regulamento 11.3): a gestão tem 10 dias corridos, a partir do recebimento, para responder
// formalmente (registrar o desfecho). Este job avisa pelo sino, UMA vez cada, quem administra o Plano (admin e gestores da Consultoria ERP/HCM):
//   · "vence em breve": faltam até 2 dias (avisoPrazoEm)
//   · "venceu": o prazo passou sem desfecho (avisoVencidoEm)
// Nova contestação zera os dois avisos (ver a rota de contestação). Molde: sync/acoesEficienciaVencidas.ts.
//
// De hora em hora em dias úteis: se o servidor estiver fora às 07:30, a próxima tentativa pega. O updateMany reserva o aviso ANTES de enviar, então duas
// execuções ao mesmo tempo (ou um reinício no meio) não avisam duas vezes.
const CRON_EXPR = "30 7-18 * * 1-5";
export const DIAS_DE_ANTECEDENCIA_DO_AVISO = 2;

export interface ResultadoPrazosContestacao {
  analisadas: number;
  avisosDePrazo: number;
  avisosDeVencida: number;
}

/** Quem administra o Plano: todo admin ativo e os gestores (Senior) dos departamentos da área, que tenham login no CaxHub. */
export async function destinatariosDoPlano(): Promise<number[]> {
  const ids = new Set<number>();
  for (const u of await prisma.user.findMany({ where: { role: { name: "admin" }, status: { not: "inativo" } }, select: { id: true } })) ids.add(u.id);
  const gestores = await prisma.departamentoGestor.findMany({ where: { depexe: { in: [...DEPEXES_PLANO_EVOLUCAO] }, removidoEmSenior: null } });
  if (gestores.length > 0) {
    const consultores = await prisma.consultor.findMany({
      where: { OR: gestores.map((g) => ({ codemp: g.codemp, codusu: Number(g.usuges) })) },
      select: { email: true },
    });
    const emails = consultores.map((c) => c.email).filter((e): e is string => !!e);
    if (emails.length > 0) {
      for (const u of await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" }, status: { not: "inativo" } }, select: { id: true } })) ids.add(u.id);
    }
  }
  return [...ids];
}

const dataBr = (iso: string) => iso.split("-").reverse().join("/");

export async function avisarPrazosDeContestacao(agora: Date = new Date()): Promise<ResultadoPrazosContestacao> {
  const hoje = hojeIso(agora);
  // Contestação aberta = recebida e sem desfecho. Só a que ainda tem aviso a dar entra.
  const abertas = await prisma.planoApuracao.findMany({
    where: { contestacaoTexto: { not: null }, contestacaoRecebidaEm: { not: null }, desfecho: null, OR: [{ avisoPrazoEm: null }, { avisoVencidoEm: null }] },
    include: { ciclo: true, participante: true },
  });
  const resultado: ResultadoPrazosContestacao = { analisadas: abertas.length, avisosDePrazo: 0, avisosDeVencida: 0 };
  if (abertas.length === 0) return resultado;

  const destinatarios = await destinatariosDoPlano();
  for (const a of abertas) {
    const recebida = a.contestacaoRecebidaEm!.toISOString().slice(0, 10);
    const prazo = prazoParaResponder(recebida);
    const faltam = diasEntre(hoje, prazo);
    const vencida = hoje > prazo;
    const nomeConsultor = (await prisma.consultor.findFirst({ where: { codfor: a.participante.codfor }, select: { nomcom: true, nomfor: true } })) ?? null;
    const nome = nomeConsultor?.nomcom ?? nomeConsultor?.nomfor ?? `Consultor ${a.participante.codfor}`;
    const ciclo = `${a.ciclo.semestre}º semestre de ${a.ciclo.ano}`;

    // Vencida: aviso de "venceu" (e, se nunca avisou o "em breve", ele não faz mais sentido: marca junto para não chegar depois).
    if (vencida && a.avisoVencidoEm == null) {
      const reserva = await prisma.planoApuracao.updateMany({ where: { id: a.id, avisoVencidoEm: null }, data: { avisoVencidoEm: agora, avisoPrazoEm: a.avisoPrazoEm ?? agora } });
      if (reserva.count === 1) {
        resultado.avisosDeVencida++;
        await enviar(destinatarios, "plano_contestacao_vencida", `O prazo para responder a contestação de ${nome} (${ciclo}) venceu em ${dataBr(prazo)}. Registre o desfecho.`);
      }
      continue;
    }
    if (!vencida && faltam <= DIAS_DE_ANTECEDENCIA_DO_AVISO && a.avisoPrazoEm == null) {
      const reserva = await prisma.planoApuracao.updateMany({ where: { id: a.id, avisoPrazoEm: null }, data: { avisoPrazoEm: agora } });
      if (reserva.count === 1) {
        resultado.avisosDePrazo++;
        await enviar(destinatarios, "plano_contestacao_prazo", `A contestação de ${nome} (${ciclo}) precisa de resposta até ${dataBr(prazo)}${faltam === 0 ? " (hoje)" : ` (faltam ${faltam} dia${faltam === 1 ? "" : "s"})`}.`);
      }
    }
  }
  return resultado;
}

async function enviar(userIds: number[], tipo: string, mensagem: string) {
  for (const id of userIds) {
    try {
      await criarNotificacao(id, tipo, mensagem);
    } catch (error) {
      console.error("[plano-prazos-contestacao] falha ao avisar o usuário", id, error instanceof Error ? error.message : error);
    }
  }
}

export function agendarPrazosDeContestacao() {
  // Fuso explícito: o container pode estar em UTC e "07:30" tem que ser a manhã de São Paulo.
  cron.schedule(
    CRON_EXPR,
    () => {
      avisarPrazosDeContestacao().catch((error) => {
        console.error("[plano-prazos-contestacao] erro na varredura:", error instanceof Error ? error.message : error);
      });
    },
    { timezone: "America/Sao_Paulo" }
  );
}

