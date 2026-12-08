import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { consultoresDosDepartamentos, nomeConsultor, type ConsultorFiltravel } from "./contextoProjeto";
import { escopoDoUsuario, escopoSql, podeAdministrarDescontos, podeVerConsultor, type EscopoDescontos } from "./descontosAcesso";

// Quem pode o quê na Gestão de Bonificação:
//   - admin e administrativo ADMINISTRAM: processos (dados, departamentos-alvo, indicadores, regras, enquadramentos) e tudo do fechamento; veem todos os processos;
//   - gestor de um DEPARTAMENTO-ALVO do processo (08/12/2026, decisão do Vitor): vê o processo (Processos, só leitura) e apura, lança, fecha e reabre o fechamento dele,
//     com TODOS os consultores enquadrados, inclusive a competência aberta. Gestor de departamento que não é alvo não vê o processo;
//   - consultor vê só a própria bonificação, e só o que está FECHADO, em qualquer processo.
// "Gestor do departamento" vem de DepartamentoGestor (domain/contextoProjeto.ts), não de papel: o alvo é (codemp, depexe) em BonificacaoProcessoDepartamento.
// O escopo por consultor/time de Descontos (domain/descontosAcesso.ts) continua existindo (Descontos, Análise de Tempos e o detalhe da nota na Home usam),
// por isso o tipo é estendido, não trocado.

export { escopoDoUsuario, escopoSql, podeVerConsultor };
export const podeAdministrarBonificacao = podeAdministrarDescontos;

export interface EscopoBonificacao extends EscopoDescontos {
  /** Processos cujo departamento-alvo a pessoa gerencia; `null` = todos (admin e administrativo). */
  processosGeridos: Set<number> | null;
}

export async function escopoBonificacaoDoUsuario(userId: number, role: string): Promise<EscopoBonificacao | null> {
  const base = await escopoDoUsuario(userId, role);
  if (!base) return null;
  if (base.administra) return { ...base, processosGeridos: null };

  const consultor = base.contexto.consultor;
  const depexes = base.contexto.departamentosGerenciados;
  if (!consultor || depexes.length === 0) return { ...base, processosGeridos: new Set() };
  // DepartamentoGestor tem PK (codemp, depexe): o departamento que a pessoa gerencia é o da empresa do consultor dela.
  const alvos = await prisma.bonificacaoProcessoDepartamento.findMany({ where: { codemp: consultor.codemp, depexe: { in: depexes } }, select: { processoId: true } });
  return { ...base, processosGeridos: new Set(alvos.map((a) => a.processoId)) };
}

/** Gerencia o processo (admin/administrativo, ou gestor de um departamento-alvo): apura, lança, fecha, reabre e vê tudo dele. */
export function podeGerirProcesso(escopo: EscopoBonificacao, processoId: number): boolean {
  return escopo.processosGeridos == null || escopo.processosGeridos.has(processoId);
}

/** Tem alguma coisa para ver no módulo: administra, gere algum processo ou é consultor (vê a própria bonificação). */
export function temAcessoBonificacao(escopo: EscopoBonificacao): boolean {
  return escopo.administra || (escopo.processosGeridos?.size ?? 0) > 0 || escopo.proprio != null;
}

/** Gestor de algum departamento-alvo (ou quem administra): quem enxerga a gestão do módulo. */
export function gereAlgumProcesso(escopo: EscopoBonificacao): boolean {
  return escopo.processosGeridos == null || escopo.processosGeridos.size > 0;
}

/** Uma linha de resultado é visível? Quem gere o processo vê tudo (aberto ou fechado); o consultor, só o próprio e fechado. */
export function podeVerResultado(escopo: EscopoBonificacao, processoId: number, codfor: number, situacao: string): boolean {
  if (podeGerirProcesso(escopo, processoId)) return true;
  return situacao === "fechado" && escopo.proprio?.codfor === codfor;
}

/** SQL: a coluna do processo é de um processo que a pessoa gere (TRUE para quem administra). */
export function geridoSql(escopo: EscopoBonificacao, colunaProcesso: Prisma.Sql): Prisma.Sql {
  if (escopo.processosGeridos == null) return Prisma.sql`TRUE`;
  if (escopo.processosGeridos.size === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`${colunaProcesso} = ANY(${[...escopo.processosGeridos]}::int[])`;
}

/** SQL: a linha é de um processo que a pessoa gere OU é do próprio consultor (a situação do fechamento é filtrada à parte: ver `geridoSql`). */
export function escopoLinhasSql(escopo: EscopoBonificacao, colunaProcesso: Prisma.Sql, colunaCodfor: Prisma.Sql): Prisma.Sql {
  if (escopo.processosGeridos == null) return Prisma.sql`TRUE`;
  const proprio = escopo.proprio ? Prisma.sql`${colunaCodfor} = ${escopo.proprio.codfor}::int` : Prisma.sql`FALSE`;
  return Prisma.sql`(${geridoSql(escopo, colunaProcesso)} OR ${proprio})`;
}

/** O consultor está enquadrado, na competência, em algum processo que a pessoa gere? (liberação do comprovante e dos filtros). */
export async function consultorEnquadradoEmProcessoGerido(escopo: EscopoBonificacao, codfor: number, competencia: Date): Promise<boolean> {
  if (escopo.processosGeridos == null) return true;
  if (escopo.processosGeridos.size === 0) return false;
  const inicio = new Date(Date.UTC(competencia.getUTCFullYear(), competencia.getUTCMonth(), 1));
  const proximo = new Date(Date.UTC(competencia.getUTCFullYear(), competencia.getUTCMonth() + 1, 1));
  const e = await prisma.bonificacaoEnquadramento.findFirst({
    where: { processoId: { in: [...escopo.processosGeridos] }, codfor, vigenciaInicio: { lt: proximo }, OR: [{ vigenciaFim: null }, { vigenciaFim: { gte: inicio } }] },
    select: { id: true },
  });
  return e != null;
}

/** Pode ver as horas/comprovante deste consultor na competência: ele mesmo, ou enquadrado em processo que a pessoa gere. */
export async function podeVerConsultorNaCompetencia(escopo: EscopoBonificacao, codfor: number, competencia: Date): Promise<boolean> {
  if (escopo.processosGeridos == null || escopo.proprio?.codfor === codfor) return true;
  return consultorEnquadradoEmProcessoGerido(escopo, codfor, competencia);
}

/** Departamentos (codemp, depexe) a partir dos quais a pessoa pode enquadrar consultores: quem administra, todos (`null`); o gestor, os que ele gerencia (08/12/2026, decisão do Vitor). */
export function departamentosEnquadraveis(escopo: EscopoBonificacao): { codemp: number; depexe: number }[] | null {
  if (escopo.processosGeridos == null) return null;
  const codemp = escopo.contexto.consultor?.codemp;
  return codemp == null ? [] : escopo.contexto.departamentosGerenciados.map((depexe) => ({ codemp, depexe }));
}

/** Consultores que a pessoa pode enquadrar, ajustar e excluir do enquadramento: quem administra, todos (`null`); o gestor, o time dos departamentos que gerencia (mesma definição de time de Descontos e da alocação). */
export async function codforsEnquadraveis(escopo: EscopoBonificacao): Promise<Set<number> | null> {
  if (escopo.processosGeridos == null) return null;
  const time = await consultoresDosDepartamentos(escopo.contexto.departamentosGerenciados);
  return new Set(time.flatMap((c) => (c.codfor != null ? [c.codfor] : [])));
}

/** Consultores que a pessoa pode escolher nos filtros: quem administra, todos os habilitados; o gestor, os enquadrados dos processos que gere; e ele mesmo, se for consultor. */
export async function consultoresVisiveis(escopo: EscopoBonificacao): Promise<ConsultorFiltravel[]> {
  if (escopo.processosGeridos == null) return escopo.consultores();
  const porCodfor = new Map<number, string>();
  if (escopo.processosGeridos.size > 0) {
    const enquadrados = await prisma.bonificacaoEnquadramento.findMany({ where: { processoId: { in: [...escopo.processosGeridos] } }, select: { codfor: true }, distinct: ["codfor"] });
    const codfors = enquadrados.map((e) => e.codfor);
    const consultores = codfors.length ? await prisma.consultor.findMany({ where: { codfor: { in: codfors } }, select: { codfor: true, nomcom: true, nomfor: true } }) : [];
    for (const c of consultores) if (c.codfor != null) porCodfor.set(c.codfor, nomeConsultor(c));
  }
  const proprio = escopo.contexto.consultor;
  if (proprio?.codfor != null) porCodfor.set(proprio.codfor, nomeConsultor(proprio));
  return [...porCodfor.entries()].map(([codfor, nome]) => ({ codfor, nome })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}
