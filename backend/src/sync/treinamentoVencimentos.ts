import cron from "node-cron";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { hojeIso } from "../domain/eficienciaAcoes";
import { criarNotificacao } from "../domain/notificacoes";
import { DEPEXE_DHO } from "../domain/rh/acesso";
import { Marco, marcoAAvisar, MARCOS_DE_AVISO, mensagemDeAviso } from "../domain/treinamento/vencimentos";

// Aviso de vencimento das certificações da Universidade Corporativa (Treinamento). Regras dos marcos: domain/treinamento/vencimentos.ts.
// Quem recebe: o DHO (admins ativos + gestores do departamento 11 com login) um aviso AGRUPADO por marco, e o próprio colaborador, quando o
// aluno está ligado a uma matrícula do HCM que pertence a um consultor com login (ConsultorVinculo → Consultor.email → User), um aviso com
// as dele. Agrupado de propósito: no primeiro uso, 171 certificações venciam no mesmo dia (31/12/2026); uma notificação por certificação
// enterraria o sino.
// De hora em hora em dias úteis (07:30–18:30): se o servidor estiver fora às 07:30, a próxima pega. O updateMany reserva o marco ANTES de
// enviar (molde: sync/planoPrazosContestacao.ts), então duas execuções ao mesmo tempo não avisam duas vezes.
const CRON_EXPR = "30 7-18 * * 1-5";

interface Pendente {
  id: number;
  validade: string;
  alertaDias: number | null;
  alertaValidade: string | null;
  pessoa: string;
  trilha: string;
  numemp: number | null;
  tipcol: number | null;
  numcad: number | null;
}

export interface ResultadoVencimentos {
  analisadas: number;
  marcadas: number;
  avisosDho: number;
  avisosProprios: number;
}

/** Admins ativos e gestores do DHO com login. */
export async function destinatariosDho(): Promise<number[]> {
  const ids = new Set<number>();
  for (const u of await prisma.user.findMany({ where: { role: { name: "admin" }, status: { not: "inativo" } }, select: { id: true } })) ids.add(u.id);
  const gestores = await prisma.departamentoGestor.findMany({ where: { depexe: DEPEXE_DHO, removidoEmSenior: null } });
  if (gestores.length) {
    const consultores = await prisma.consultor.findMany({ where: { OR: gestores.map((g) => ({ codemp: g.codemp, codusu: Number(g.usuges) })) }, select: { email: true } });
    const emails = consultores.map((c) => c.email).filter((e): e is string => !!e);
    if (emails.length) for (const u of await prisma.user.findMany({ where: { email: { in: emails, mode: "insensitive" }, status: { not: "inativo" } }, select: { id: true } })) ids.add(u.id);
  }
  return [...ids];
}

/** Usuário do CaxHub dono de uma matrícula do HCM (via vínculo do consultor), ou null. */
async function usuarioDaMatricula(numemp: number, tipcol: number, numcad: number): Promise<number | null> {
  const r = await prisma.$queryRaw<{ id: number }[]>(Prisma.sql`
    SELECT u.id FROM consultor_vinculos v
    JOIN consultores c ON c.codemp = v.codemp AND c.codusu = v.codusu
    JOIN "User" u ON lower(u.email) = lower(c.email) AND u.status <> 'inativo'
    WHERE v.hcm_numemp = ${numemp} AND v.hcm_tipcol = ${tipcol} AND v.hcm_numcad = ${numcad}
    LIMIT 1`);
  return r[0]?.id ?? null;
}

export async function avisarVencimentos(agora: Date = new Date()): Promise<ResultadoVencimentos> {
  const hoje = hojeIso(agora);
  // Só certificadas, com validade, sem ser por equivalência, ainda no relatório; o filtro de datas fino é o do marco (função pura).
  const candidatas = await prisma.$queryRaw<Pendente[]>(Prisma.sql`
    SELECT c.id, to_char(c.validade, 'YYYY-MM-DD') AS validade, c.alerta_dias AS "alertaDias", to_char(c.alerta_validade, 'YYYY-MM-DD') AS "alertaValidade",
           a.nome AS pessoa, t.nome AS trilha, a.numemp, a.tipcol, a.numcad
    FROM treinamento_certificacoes c
    JOIN treinamento_alunos a ON a.id = c.aluno_id
    JOIN treinamento_trilhas t ON t.id = c.trilha_id
    WHERE c.certificado AND c.validade IS NOT NULL AND NOT c.removida_no_relatorio
      AND c.validade BETWEEN (${hoje}::date - 30) AND (${hoje}::date + 60)`);
  const resultado: ResultadoVencimentos = { analisadas: candidatas.length, marcadas: 0, avisosDho: 0, avisosProprios: 0 };

  const porMarco = new Map<Marco, Pendente[]>();
  for (const c of candidatas) {
    const marco = marcoAAvisar(c, hoje);
    if (marco == null) continue;
    const reserva = await prisma.treinamentoCertificacao.updateMany({
      where: { id: c.id, alertaDias: c.alertaDias, alertaValidade: c.alertaValidade ? new Date(`${c.alertaValidade}T00:00:00Z`) : null },
      data: { alertaDias: marco, alertaValidade: new Date(`${c.validade}T00:00:00Z`) },
    });
    if (reserva.count !== 1) continue;
    resultado.marcadas++;
    porMarco.set(marco, [...(porMarco.get(marco) ?? []), c]);
  }
  if (resultado.marcadas === 0) return resultado;

  const dho = await destinatariosDho();
  for (const marco of MARCOS_DE_AVISO) {
    const itens = porMarco.get(marco);
    if (!itens?.length) continue;
    const msg = mensagemDeAviso(marco, itens, false);
    for (const id of dho) if (await enviar(id, `treinamento_vencimento_${marco}`, msg)) resultado.avisosDho++;

    // O próprio colaborador: só as dele, uma mensagem por marco (quem já está no DHO recebe as duas: a da equipe e a sua).
    const porMatricula = new Map<string, Pendente[]>();
    for (const i of itens) if (i.numemp != null && i.tipcol != null && i.numcad != null) {
      const k = `${i.numemp}:${i.tipcol}:${i.numcad}`;
      porMatricula.set(k, [...(porMatricula.get(k) ?? []), i]);
    }
    for (const lista of porMatricula.values()) {
      const p = lista[0];
      const userId = await usuarioDaMatricula(p.numemp!, p.tipcol!, p.numcad!);
      if (userId && (await enviar(userId, `treinamento_vencimento_${marco}`, mensagemDeAviso(marco, lista, true)))) resultado.avisosProprios++;
    }
  }
  return resultado;
}

async function enviar(userId: number, tipo: string, mensagem: string): Promise<boolean> {
  try {
    await criarNotificacao(userId, tipo, mensagem);
    return true;
  } catch (error) {
    console.error("[treinamento-vencimentos] falha ao avisar o usuário", userId, error instanceof Error ? error.message : error);
    return false;
  }
}

export function agendarAvisosDeVencimento() {
  cron.schedule(
    CRON_EXPR,
    () => {
      avisarVencimentos().catch((error) => console.error("[treinamento-vencimentos] erro na varredura:", error instanceof Error ? error.message : error));
    },
    { timezone: "America/Sao_Paulo" }
  );
}
