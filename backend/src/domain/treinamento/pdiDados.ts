import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { categoriaNaoIgnoradaSql } from "../hcmCategoriasIgnoradas";
import { codforsDoTime, resolverContextoConsultor, type ContextoConsultor } from "../contextoProjeto";
import { podeAcessarRh } from "../rh/acesso";
import { SITUACAO_PDI_ROTULO, type SituacaoPdi } from "../../seniorx/pdiMapeamento";
import { horasEntre, situacaoDoPrazo } from "./pdiSessoes";
import { chaveColaborador } from "./vinculo";

export type ChaveColaborador = { numemp: number; tipcol: number; numcad: number };

// Acesso a dados do PDI (Treinamento › Meu PDI / PDIs da equipe). Quem é quem:
//  - o usuário vira colaborador do HCM por Consultor (e-mail) -> ConsultorVinculo (matrícula), o mesmo caminho da Bonificação e do custo-hora;
//  - a equipe de um gestor são os consultores dos departamentos que ele gerencia (codforsDoTime), cada um pelo seu vínculo com o HCM;
//  - admin e gestor do DHO veem todo mundo que tem PDI.

export interface EuNoPdi {
  usuarioId: number;
  role: string;
  contexto: ContextoConsultor;
  codemp: number | null;
  codfor: number | null;
  colaborador: (ChaveColaborador & { nome: string | null }) | null;
}

export async function euNoPdi(usuarioId: number, role: string): Promise<EuNoPdi | null> {
  const user = await prisma.user.findUnique({ where: { id: usuarioId }, select: { email: true } });
  if (!user) return null;
  const contexto = await resolverContextoConsultor(user.email);
  const c = contexto.consultor;
  let colaborador: EuNoPdi["colaborador"] = null;
  if (c) {
    const v = await prisma.consultorVinculo.findUnique({
      where: { codemp_codusu: { codemp: c.codemp, codusu: c.codusu } },
      select: { hcmNumemp: true, hcmTipcol: true, hcmNumcad: true, colaborador: { select: { nomfun: true } } },
    });
    if (v?.hcmNumemp != null && v.hcmTipcol != null && v.hcmNumcad != null)
      colaborador = { numemp: v.hcmNumemp, tipcol: v.hcmTipcol, numcad: v.hcmNumcad, nome: v.colaborador?.nomfun ?? null };
  }
  return { usuarioId, role, contexto, codemp: c?.codemp ?? null, codfor: c?.codfor ?? null, colaborador };
}

/** Quem o usuário enxerga em "PDIs da equipe": null = todos (admin/DHO); senão as matrículas do time (sem ele mesmo). */
export async function escopoDaEquipe(eu: EuNoPdi): Promise<{ todos: boolean; chaves: Set<string>; gestor: boolean }> {
  if (await podeAcessarRh(eu.usuarioId, eu.role)) return { todos: true, chaves: new Set(), gestor: true };
  if (eu.contexto.departamentosGerenciados.length === 0) return { todos: false, chaves: new Set(), gestor: false };
  const codfors = await codforsDoTime(eu.role, eu.contexto);
  if (eu.codfor != null) codfors?.delete(eu.codfor);
  if (!codfors || codfors.size === 0) return { todos: false, chaves: new Set(), gestor: true };
  const vinculos = await prisma.consultorVinculo.findMany({
    where: { consultor: { codfor: { in: [...codfors] } }, hcmNumcad: { not: null } },
    select: { hcmNumemp: true, hcmTipcol: true, hcmNumcad: true },
  });
  return { todos: false, gestor: true, chaves: new Set(vinculos.map((v) => chaveColaborador({ numemp: v.hcmNumemp!, tipcol: v.hcmTipcol!, numcad: v.hcmNumcad! }))) };
}

export const podeVerColaborador = (escopo: { todos: boolean; chaves: Set<string> }, chave: string) => escopo.todos || escopo.chaves.has(chave);

/** Há sessão de PDI aberta para o consultor? (Start de atividade recusa: hora de estudo não é hora de projeto.) */
export async function temSessaoPdiAberta(codemp: number, codfor: number): Promise<boolean> {
  return (await prisma.treinamentoPdiSessao.count({ where: { codemp, codfor, fim: null, excluidaEm: null } })) > 0;
}

export interface AcaoDoPdi {
  id: string;
  descricao: string;
  prazo: string | null;
  situacao: SituacaoPdi;
  situacaoRotulo: string;
  prazoSituacao: ReturnType<typeof situacaoDoPrazo>;
  percentual: number | null;
  atualizadoEmSenior: string | null;
  horas: number;
  sessoes: number;
  primeiraSessao: string | null;
  ultimaSessao: string | null;
}

export interface ObjetivoDoPdi {
  id: string;
  descricao: string;
  criterioSucesso: string | null;
  competencia: string | null;
  prazo: string | null;
  situacao: SituacaoPdi;
  situacaoRotulo: string;
  prazoSituacao: ReturnType<typeof situacaoDoPrazo>;
  percentual: number | null;
  criadoPorNome: string | null;
  horas: number;
  acoes: AcaoDoPdi[];
}

const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Objetivos (sem cancelados nem removidos) de um colaborador, com as ações e as horas de estudo registradas no CaxHub por ação. */
export async function objetivosDoColaborador(k: ChaveColaborador, hoje: Date): Promise<ObjetivoDoPdi[]> {
  const objetivos = await prisma.seniorxPdiObjetivo.findMany({
    where: { numemp: k.numemp, tipcol: k.tipcol, numcad: k.numcad, removidoEmSenior: null, situacao: { not: "CANCELLED" } },
    include: { acoes: { where: { removidoEmSenior: null }, orderBy: [{ prazo: "asc" }, { descricao: "asc" }] } },
    orderBy: [{ prazo: "desc" }, { descricao: "asc" }],
  });
  const sessoes = await prisma.treinamentoPdiSessao.findMany({
    where: { numemp: k.numemp, tipcol: k.tipcol, numcad: k.numcad, excluidaEm: null, fim: { not: null } },
    select: { acaoId: true, inicio: true, fim: true },
  });
  const porAcao = new Map<string, { horas: number; n: number; primeira: Date; ultima: Date }>();
  for (const s of sessoes) {
    const a = porAcao.get(s.acaoId) ?? { horas: 0, n: 0, primeira: s.inicio, ultima: s.inicio };
    a.horas += horasEntre(s.inicio, s.fim!);
    a.n++;
    if (s.inicio < a.primeira) a.primeira = s.inicio;
    if (s.inicio > a.ultima) a.ultima = s.inicio;
    porAcao.set(s.acaoId, a);
  }
  const arred = (h: number) => Math.round(h * 100) / 100;
  return objetivos.map((o) => {
    const acoes: AcaoDoPdi[] = o.acoes.map((a) => {
      const h = porAcao.get(a.id);
      return {
        id: a.id,
        descricao: a.descricao,
        prazo: dia(a.prazo),
        situacao: a.situacao as SituacaoPdi,
        situacaoRotulo: SITUACAO_PDI_ROTULO[a.situacao as SituacaoPdi] ?? a.situacao,
        prazoSituacao: situacaoDoPrazo(a, hoje),
        percentual: a.percentual == null ? null : Number(a.percentual),
        atualizadoEmSenior: a.atualizadoEmSenior?.toISOString() ?? null,
        horas: arred(h?.horas ?? 0),
        sessoes: h?.n ?? 0,
        primeiraSessao: h?.primeira.toISOString() ?? null,
        ultimaSessao: h?.ultima.toISOString() ?? null,
      };
    });
    return {
      id: o.id,
      descricao: o.descricao,
      criterioSucesso: o.criterioSucesso,
      competencia: o.competencia,
      prazo: dia(o.prazo),
      situacao: o.situacao as SituacaoPdi,
      situacaoRotulo: SITUACAO_PDI_ROTULO[o.situacao as SituacaoPdi] ?? o.situacao,
      prazoSituacao: situacaoDoPrazo(o, hoje),
      percentual: o.percentual == null ? null : Number(o.percentual),
      criadoPorNome: o.criadoPorNome,
      horas: arred(acoes.reduce((s, a) => s + a.horas, 0)),
      acoes,
    };
  });
}

export interface SessaoDoPdi {
  id: number;
  acaoId: string;
  acao: string;
  objetivo: string;
  inicio: string;
  fim: string | null;
  horas: number | null;
  motivoParada: string | null;
  observacao: string | null;
  ajustada: boolean;
}

/** Sessões de um colaborador (as mais recentes primeiro), opcionalmente de uma ação. */
export async function sessoesDoColaborador(k: ChaveColaborador, acaoId?: string, limite = 200): Promise<SessaoDoPdi[]> {
  const linhas = await prisma.treinamentoPdiSessao.findMany({
    where: { numemp: k.numemp, tipcol: k.tipcol, numcad: k.numcad, excluidaEm: null, ...(acaoId ? { acaoId } : {}) },
    include: { acao: { select: { descricao: true, objetivo: { select: { descricao: true } } } } },
    orderBy: { inicio: "desc" },
    take: limite,
  });
  return linhas.map((s) => ({
    id: s.id,
    acaoId: s.acaoId,
    acao: s.acao.descricao,
    objetivo: s.acao.objetivo.descricao,
    inicio: s.inicio.toISOString(),
    fim: s.fim?.toISOString() ?? null,
    horas: s.fim ? Math.round(horasEntre(s.inicio, s.fim) * 100) / 100 : null,
    motivoParada: s.motivoParada,
    observacao: s.observacao,
    ajustada: s.ajustadaEm != null,
  }));
}

export interface LinhaEquipe {
  chave: string;
  nome: string | null;
  objetivosAbertos: number;
  acoesAbertas: number;
  acoesAtrasadas: number;
  acoesConcluidasAno: number;
  horasMes: number;
  horasAno: number;
  ultimaSessao: string | null;
}

/** Resumo por pessoa para "PDIs da equipe": quem tem PDI (objetivo aberto ou concluído no ano) ou horas de estudo, dentro do escopo. */
export async function resumoDaEquipe(escopo: { todos: boolean; chaves: Set<string> }, hoje: Date): Promise<LinhaEquipe[]> {
  if (!escopo.todos && escopo.chaves.size === 0) return [];
  const ano = hoje.toISOString().slice(0, 4);
  const mes = hoje.toISOString().slice(0, 7);
  const filtro = escopo.todos
    ? Prisma.sql`TRUE`
    : Prisma.sql`(x.numemp::text || ':' || x.tipcol::text || ':' || x.numcad::text) IN (${Prisma.join([...escopo.chaves])})`;
  const linhas = await prisma.$queryRaw<
    { numemp: number; tipcol: number; numcad: number; nome: string | null; oa: number; aa: number; at: number; ac: number; hm: number; ha: number; ult: Date | null }[]
  >(Prisma.sql`
    WITH pessoas AS (
      SELECT DISTINCT numemp, tipcol, numcad FROM seniorx_pdi_objetivos
      WHERE numcad IS NOT NULL AND removido_em_senior IS NULL AND situacao <> 'CANCELLED'
        AND (situacao IN ('NOT_STARTED','IN_PROGRESS') OR to_char(prazo, 'YYYY') = ${ano})
      UNION
      SELECT DISTINCT numemp, tipcol, numcad FROM treinamento_pdi_sessoes WHERE excluida_em IS NULL
    )
    SELECT x.numemp, x.tipcol, x.numcad, c.nomfun AS nome,
      (SELECT count(*)::int FROM seniorx_pdi_objetivos o WHERE o.numemp = x.numemp AND o.tipcol = x.tipcol AND o.numcad = x.numcad
         AND o.removido_em_senior IS NULL AND o.situacao IN ('NOT_STARTED','IN_PROGRESS')) AS oa,
      (SELECT count(*)::int FROM seniorx_pdi_acoes a JOIN seniorx_pdi_objetivos o ON o.id = a.objetivo_id
         WHERE o.numemp = x.numemp AND o.tipcol = x.tipcol AND o.numcad = x.numcad AND o.removido_em_senior IS NULL AND a.removido_em_senior IS NULL
           AND o.situacao <> 'CANCELLED' AND a.situacao IN ('NOT_STARTED','IN_PROGRESS')) AS aa,
      (SELECT count(*)::int FROM seniorx_pdi_acoes a JOIN seniorx_pdi_objetivos o ON o.id = a.objetivo_id
         WHERE o.numemp = x.numemp AND o.tipcol = x.tipcol AND o.numcad = x.numcad AND o.removido_em_senior IS NULL AND a.removido_em_senior IS NULL
           AND o.situacao <> 'CANCELLED' AND a.situacao IN ('NOT_STARTED','IN_PROGRESS') AND a.prazo < ${hoje.toISOString().slice(0, 10)}::date) AS at,
      (SELECT count(*)::int FROM seniorx_pdi_acoes a JOIN seniorx_pdi_objetivos o ON o.id = a.objetivo_id
         WHERE o.numemp = x.numemp AND o.tipcol = x.tipcol AND o.numcad = x.numcad AND o.removido_em_senior IS NULL AND a.removido_em_senior IS NULL
           AND a.situacao = 'DONE' AND to_char(a.prazo, 'YYYY') = ${ano}) AS ac,
      COALESCE((SELECT sum(extract(epoch FROM s.fim - s.inicio)) / 3600 FROM treinamento_pdi_sessoes s
         WHERE s.numemp = x.numemp AND s.tipcol = x.tipcol AND s.numcad = x.numcad AND s.excluida_em IS NULL AND s.fim IS NOT NULL
           AND to_char(s.inicio AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = ${mes}), 0)::float8 AS hm,
      COALESCE((SELECT sum(extract(epoch FROM s.fim - s.inicio)) / 3600 FROM treinamento_pdi_sessoes s
         WHERE s.numemp = x.numemp AND s.tipcol = x.tipcol AND s.numcad = x.numcad AND s.excluida_em IS NULL AND s.fim IS NOT NULL
           AND to_char(s.inicio AT TIME ZONE 'America/Sao_Paulo', 'YYYY') = ${ano}), 0)::float8 AS ha,
      (SELECT max(s.inicio) FROM treinamento_pdi_sessoes s WHERE s.numemp = x.numemp AND s.tipcol = x.tipcol AND s.numcad = x.numcad AND s.excluida_em IS NULL) AS ult
    FROM pessoas x
    LEFT JOIN hcm_colaboradores c ON c.numemp = x.numemp AND c.tipcol = x.tipcol AND c.numcad = x.numcad
    -- Categoria eSocial ignorada fica fora do painel, como nos demais dashboards de Pessoas (sem cadastro no HCM, entra).
    WHERE ${filtro} AND (c.numcad IS NULL OR ${categoriaNaoIgnoradaSql("c")})
    ORDER BY c.nomfun NULLS LAST`);
  const arred = (h: number) => Math.round(h * 100) / 100;
  return linhas.map((l) => ({
    chave: chaveColaborador(l),
    nome: l.nome,
    objetivosAbertos: l.oa,
    acoesAbertas: l.aa,
    acoesAtrasadas: l.at,
    acoesConcluidasAno: l.ac,
    horasMes: arred(l.hm),
    horasAno: arred(l.ha),
    ultimaSessao: l.ult?.toISOString() ?? null,
  }));
}

/** Quando o espelho do PDI foi atualizado pela última vez (log do job). */
export async function pdiSincronizadoEm(): Promise<string | null> {
  const log = await prisma.syncLog.findFirst({ where: { jobName: "seniorx-pdi-sync", status: "success" }, orderBy: { runAt: "desc" }, select: { runAt: true } });
  return log?.runAt.toISOString() ?? null;
}
