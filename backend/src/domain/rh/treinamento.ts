import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { DIAS_VENCE_EM_BREVE, SITUACAO_CERTIFICACAO_ROTULO, SituacaoCertificacao } from "../treinamento/relatorioSenior";
import { consulta, dataBr, exigirGrupo, exigirMes, numBr, OrigemDoIndicador, PedidoDeDetalhe, PedidoInvalido, periodoBr, respostaDeOrigem, rotuloMes } from "./comum";
import { hojeIso } from "../eficienciaAcoes";
import { condicoesColaborador, FiltroRh, somarMeses } from "./filtros";
import { CUSTO_HORAS_SQL, cursoNoPeriodo, VALOR_HORA_SQL } from "../treinamento/cursosDados";

// Painel "Treinamento" do RH (Pessoas › Treinamento). Fase 1: certificações da Universidade Corporativa Senior (importadas pelo DHO em
// Treinamento › Importar). Indicadores da planilha "Indicadores DHO" (abas Treinamento, Gráfico TR e Apresentação TR): certificações
// realizadas, aprovadas e taxa de aprovação; e os que a planilha não tinha: válidas, vencendo, vencidas, vencimentos por mês.
// Duas leituras de tempo, como no relatório: a SITUAÇÃO é a de hoje (vigente/vencendo/vencida), e as PROVAS contam pela data da tentativa
// dentro do período do filtro. Filtro de pessoas (empresa, filial, tipo, situação, centro, local, cargo) pelo colaborador do HCM ligado ao
// aluno; aluno sem vínculo só entra quando nenhum filtro de pessoa está ligado (aparece como "Sem vínculo").
// Diferença conhecida com a planilha 2026 do DHO: a aba Treinamento listava 14 provas/9 aprovadas; a Senior registra 30 tentativas/16
// aprovadas em 2026 (a planilha era preenchida à mão e ficou incompleta). O painel segue a Senior.
// Fase 2: treinamentos e custos (Treinamento › Treinamentos). Mesmas contas da tabela "Custo Real" da planilha: custo das horas = horas ×
// valor/hora; valor do curso = inscrição + viagem; investimento = soma dos dois. Período pela data de início do curso (sem data, pelo ano).
// Com filtro de pessoa, o valor do curso entra RATEADO igual entre os participantes; sem filtro, inteiro (inclusive curso sem participante).
// Fase 3: PDI da Senior X (espelho seniorx_pdi_*) e horas de estudo do Start/Stop (treinamento_pdi_sessoes). Hora conta pelo dia de Brasília do
// início da sessão; ação concluída conta pela última atualização na Senior X (a API não traz a data de conclusão); atrasada = aberta com prazo vencido hoje.

export interface CertificacaoPainel {
  id: number;
  aluno: string;
  colaborador: string | null;
  trilha: string;
  situacaoCodigo: SituacaoCertificacao;
  situacao: string;
  validade: string | null;
  diasParaVencer: number | null;
  ultimaTentativaEm: string | null;
}

export interface ProvaPainel {
  id: number;
  aluno: string;
  colaborador: string | null;
  trilha: string;
  prova: string;
  tentativa: number | null;
  nota: number | null;
  situacao: string;
  realizadaEm: string;
  resultado: "Aprovada" | "Reprovada" | "Outra";
}

export interface ParticipacaoPainel {
  id: number;
  cursoId: number;
  curso: string;
  modalidade: "Presencial" | "Online";
  colaborador: string | null;
  horas: number;
  valorHora: number | null;
  custoHoras: number;
  valorCurso: number;
  investimento: number;
  pendente: boolean;
}

export interface SessaoPdiPainel {
  id: number;
  colaborador: string | null;
  objetivo: string;
  acao: string;
  inicio: string;
  mes: string;
  horas: number;
  motivoParada: string | null;
}

export interface AcaoPdiPainel {
  id: string;
  colaborador: string | null;
  objetivo: string;
  acao: string;
  prazo: string | null;
  situacao: string;
  percentual: number | null;
  atualizadaEm: string | null;
  atrasada: boolean;
  horas: number;
}

const SITUACAO_PDI: Record<string, string> = { NOT_STARTED: "Não iniciada", IN_PROGRESS: "Em andamento", DONE: "Concluída", CANCELLED: "Cancelada" };
const MOTIVO_PARADA_PDI: Record<string, string> = { manual: "Parada pela pessoa", pagina_fechada: "Página fechada", fim_do_dia: "Virada do dia", ajuste: "Ajustada" };

/** Sessões de estudo do PDI encerradas no período (dia de Brasília do início), de quem passa no filtro de pessoa. */
export async function sessoesPdiDoFiltro(f: FiltroRh): Promise<SessaoPdiPainel[]> {
  const linhas = await consulta<SessaoPdiPainel>(Prisma.sql`
    SELECT s.id, col.nomfun AS colaborador, o.descricao AS objetivo, a.descricao AS acao, to_char(s.inicio AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS inicio,
           to_char(s.inicio AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS mes,
           round((extract(epoch FROM s.fim - s.inicio) / 3600)::numeric, 4)::float8 AS horas, s.motivo_parada AS "motivoParada"
    FROM treinamento_pdi_sessoes s
    JOIN seniorx_pdi_acoes a ON a.id = s.acao_id
    JOIN seniorx_pdi_objetivos o ON o.id = a.objetivo_id
    JOIN hcm_colaboradores col ON col.numemp = s.numemp AND col.tipcol = s.tipcol AND col.numcad = s.numcad
    WHERE s.excluida_em IS NULL AND s.fim IS NOT NULL
      AND (s.inicio AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN ${f.de}::date AND ${f.ate}::date
      AND ${condicoesColaborador(f, "col")}
    ORDER BY s.inicio`);
  return linhas.map((l) => ({ ...l, motivoParada: l.motivoParada ? MOTIVO_PARADA_PDI[l.motivoParada] ?? l.motivoParada : null }));
}

/** Ações do PDI (sem removidas e sem objetivo cancelado) de quem passa no filtro de pessoa, com as horas de estudo de todo o histórico. */
export async function acoesPdiDoFiltro(f: FiltroRh, hoje: string): Promise<AcaoPdiPainel[]> {
  const linhas = await consulta<AcaoPdiPainel>(Prisma.sql`
    SELECT a.id, col.nomfun AS colaborador, o.descricao AS objetivo, a.descricao AS acao, a.prazo::text AS prazo, a.situacao,
           a.percentual::float8 AS percentual, a.atualizado_em_senior::text AS "atualizadaEm",
           (a.situacao IN ('NOT_STARTED','IN_PROGRESS') AND a.prazo < ${hoje}::date) AS atrasada,
           COALESCE((SELECT sum(extract(epoch FROM s.fim - s.inicio)) / 3600 FROM treinamento_pdi_sessoes s
                     WHERE s.acao_id = a.id AND s.excluida_em IS NULL AND s.fim IS NOT NULL), 0)::float8 AS horas
    FROM seniorx_pdi_acoes a
    JOIN seniorx_pdi_objetivos o ON o.id = a.objetivo_id
    JOIN hcm_colaboradores col ON col.numemp = o.numemp AND col.tipcol = o.tipcol AND col.numcad = o.numcad
    WHERE a.removido_em_senior IS NULL AND o.removido_em_senior IS NULL AND o.situacao <> 'CANCELLED' AND ${condicoesColaborador(f, "col")}
    ORDER BY col.nomfun, a.prazo NULLS LAST`);
  return linhas.map((l) => ({ ...l, situacao: SITUACAO_PDI[l.situacao] ?? l.situacao, horas: Math.round(l.horas * 100) / 100 }));
}

const ABERTA_PDI = (a: AcaoPdiPainel) => a.situacao === "Não iniciada" || a.situacao === "Em andamento";
const concluidaNoPeriodo = (a: AcaoPdiPainel, f: FiltroRh) => a.situacao === "Concluída" && !!a.atualizadaEm && a.atualizadaEm.slice(0, 10) >= f.de && a.atualizadaEm.slice(0, 10) <= f.ate;
const horasDe = (linhas: { horas: number }[]) => Math.round(linhas.reduce((t, l) => t + l.horas, 0) * 100) / 100;

const VALIDAS: SituacaoCertificacao[] = ["vigente", "vencendo", "equivalencia"];
const ORDEM_SITUACOES = Object.keys(SITUACAO_CERTIFICACAO_ROTULO) as SituacaoCertificacao[];

/** Algum filtro de pessoa ligado (o período não conta)? Tipo implícito (padrão da tela) não conta. */
const filtraPessoa = (f: FiltroRh) =>
  f.empresa !== undefined || f.filial !== undefined || (!!f.tipcol && !f.tipcolImplicito) || !!f.situacao || f.ccu !== undefined || f.local !== undefined || !!f.cargo;

/** Alunos do filtro: ligados a colaborador que passa no filtro único, ou (sem filtro de pessoa) sem vínculo. */
function alunosDoFiltro(f: FiltroRh): Prisma.Sql {
  const semVinculo = filtraPessoa(f) ? Prisma.sql`FALSE` : Prisma.sql`a.numcad IS NULL`;
  return Prisma.sql`(${semVinculo} OR EXISTS (
    SELECT 1 FROM hcm_colaboradores c WHERE c.numemp = a.numemp AND c.tipcol = a.tipcol AND c.numcad = a.numcad AND ${condicoesColaborador(f, "c")}))`;
}

/** Situação em SQL (mesma regra de situacaoDaCertificacao) na data `hoje`. */
const situacaoSql = (hoje: string) => Prisma.sql`CASE
  WHEN c.certificado AND c.equivalencia AND c.validade IS NULL THEN 'equivalencia'
  WHEN c.certificado AND c.validade IS NULL THEN 'vigente'
  WHEN c.certificado AND c.validade < ${hoje}::date THEN 'vencida'
  WHEN c.certificado AND c.validade - ${hoje}::date <= ${DIAS_VENCE_EM_BREVE} THEN 'vencendo'
  WHEN c.certificado THEN 'vigente'
  WHEN c.validade IS NOT NULL AND c.validade < ${hoje}::date THEN 'vencida'
  WHEN ult.situacao ILIKE 'reprovad%' THEN 'reprovada'
  ELSE 'nao_concluida' END`;

export async function certificacoesDoFiltro(f: FiltroRh, hoje = hojeIso()): Promise<CertificacaoPainel[]> {
  const linhas = await consulta<Omit<CertificacaoPainel, "situacao">>(Prisma.sql`
    SELECT c.id, a.nome AS aluno, col.nomfun AS colaborador, t.nome AS trilha, ${situacaoSql(hoje)} AS "situacaoCodigo",
           to_char(c.validade, 'YYYY-MM-DD') AS validade, (c.validade - ${hoje}::date)::int AS "diasParaVencer",
           to_char(c.ultima_tentativa_em, 'YYYY-MM-DD') AS "ultimaTentativaEm"
    FROM treinamento_certificacoes c
    JOIN treinamento_alunos a ON a.id = c.aluno_id
    JOIN treinamento_trilhas t ON t.id = c.trilha_id
    LEFT JOIN hcm_colaboradores col ON col.numemp = a.numemp AND col.tipcol = a.tipcol AND col.numcad = a.numcad
    LEFT JOIN LATERAL (
      SELECT x.situacao FROM treinamento_recursos r JOIN treinamento_tentativas x ON x.recurso_id = r.id
      WHERE r.certificacao_id = c.id ORDER BY COALESCE(x.realizada_em, DATE '0001-01-01') DESC, r.ordem DESC, x.ordem DESC LIMIT 1
    ) ult ON TRUE
    WHERE NOT c.removida_no_relatorio AND ${alunosDoFiltro(f)}
    ORDER BY a.nome, t.nome`);
  return linhas.map((l) => ({ ...l, situacao: SITUACAO_CERTIFICACAO_ROTULO[l.situacaoCodigo] }));
}

const resultadoDaTentativa = (s: string | null): ProvaPainel["resultado"] =>
  s === "Aprovado" ? "Aprovada" : s && /^reprovad/i.test(s) ? "Reprovada" : "Outra";

export async function provasDoFiltro(f: FiltroRh): Promise<ProvaPainel[]> {
  const linhas = await consulta<Omit<ProvaPainel, "resultado">>(Prisma.sql`
    SELECT x.id, a.nome AS aluno, col.nomfun AS colaborador, t.nome AS trilha, r.nome AS prova, x.numero AS tentativa, x.nota::float8 AS nota,
           COALESCE(x.situacao, '') AS situacao, to_char(x.realizada_em, 'YYYY-MM-DD') AS "realizadaEm"
    FROM treinamento_tentativas x
    JOIN treinamento_recursos r ON r.id = x.recurso_id
    JOIN treinamento_certificacoes c ON c.id = r.certificacao_id
    JOIN treinamento_alunos a ON a.id = c.aluno_id
    JOIN treinamento_trilhas t ON t.id = c.trilha_id
    LEFT JOIN hcm_colaboradores col ON col.numemp = a.numemp AND col.tipcol = a.tipcol AND col.numcad = a.numcad
    WHERE NOT c.removida_no_relatorio AND x.realizada_em BETWEEN ${f.de}::date AND ${f.ate}::date AND ${alunosDoFiltro(f)}
    ORDER BY x.realizada_em, a.nome`);
  return linhas.map((l) => ({ ...l, resultado: resultadoDaTentativa(l.situacao) }));
}

/**
 * Uma linha por participante dos cursos do período, com a parte do valor do curso que cabe a ele (rateio igual). Sem filtro de pessoa, curso
 * sem participante entra como uma linha sem colaborador, com o valor inteiro (o investimento total bate com a soma dos cursos).
 */
export async function participacoesDoFiltro(f: FiltroRh): Promise<ParticipacaoPainel[]> {
  const pessoa = filtraPessoa(f);
  const linhas = await consulta<Omit<ParticipacaoPainel, "investimento" | "modalidade"> & { modalidade: string }>(Prisma.sql`
    WITH cursos AS (
      SELECT cu.*, (SELECT count(*) FROM treinamento_participantes x WHERE x.curso_id = cu.id)::int AS n FROM treinamento_cursos cu WHERE ${cursoNoPeriodo(f.de, f.ate)}
    )
    SELECT p.id, cu.id AS "cursoId", cu.nome AS curso, cu.modalidade, col.nomfun AS colaborador, COALESCE(p.horas, 0)::float8 AS horas,
           ${VALOR_HORA_SQL}::float8 AS "valorHora", ${CUSTO_HORAS_SQL}::float8 AS "custoHoras",
           (round((cu.valor_inscricao + cu.valor_viagem) / cu.n, 2) + CASE WHEN row_number() OVER (PARTITION BY cu.id ORDER BY p.id) = 1
             THEN (cu.valor_inscricao + cu.valor_viagem) - round((cu.valor_inscricao + cu.valor_viagem) / cu.n, 2) * cu.n ELSE 0 END)::float8 AS "valorCurso",
           (p.horas IS NULL OR ${VALOR_HORA_SQL} IS NULL) AS pendente
    FROM cursos cu
    JOIN treinamento_participantes p ON p.curso_id = cu.id
    JOIN hcm_colaboradores col ON col.numemp = p.numemp AND col.tipcol = p.tipcol AND col.numcad = p.numcad
    WHERE ${condicoesColaborador(f, "col")}
    UNION ALL
    SELECT -cu.id, cu.id, cu.nome, cu.modalidade, NULL, 0, NULL, 0, (cu.valor_inscricao + cu.valor_viagem)::float8, FALSE
    FROM cursos cu WHERE cu.n = 0 AND ${pessoa ? Prisma.sql`FALSE` : Prisma.sql`TRUE`}
    ORDER BY 3, 5 NULLS FIRST`);
  return linhas.map((l) => ({
    ...l,
    modalidade: l.modalidade === "presencial" ? "Presencial" : "Online",
    investimento: Math.round((l.custoHoras + l.valorCurso) * 100) / 100,
  }));
}

const soma = (linhas: ParticipacaoPainel[], campo: "horas" | "custoHoras" | "valorCurso" | "investimento") =>
  Math.round(linhas.reduce((s, l) => s + l[campo], 0) * 100) / 100;

function somarPor(linhas: ParticipacaoPainel[], chave: (l: ParticipacaoPainel) => string, campo: "horas" | "investimento") {
  const mapa = new Map<string, number>();
  for (const l of linhas) mapa.set(chave(l), (mapa.get(chave(l)) ?? 0) + l[campo]);
  return [...mapa.entries()]
    .map(([rotulo, valor]) => ({ rotulo, valor: Math.round(valor * 100) / 100 }))
    .filter((x) => x.valor > 0)
    .sort((a, b) => b.valor - a.valor || a.rotulo.localeCompare(b.rotulo));
}

function somarPorHoras(linhas: SessaoPdiPainel[]) {
  const mapa = new Map<string, number>();
  for (const l of linhas) if (l.colaborador) mapa.set(l.colaborador, (mapa.get(l.colaborador) ?? 0) + l.horas);
  return [...mapa.entries()]
    .map(([rotulo, valor]) => ({ rotulo, valor: Math.round(valor * 100) / 100 }))
    .sort((a, b) => b.valor - a.valor || a.rotulo.localeCompare(b.rotulo))
    .slice(0, 15);
}

/** Provas "realizadas" como a planilha conta: aprovadas + reprovadas (não iniciado/pendente ficam de fora). */
const realizadas = (p: ProvaPainel[]) => p.filter((x) => x.resultado !== "Outra");
const taxa = (aprov: number, total: number) => (total ? Math.round((aprov / total) * 1000) / 10 : null);

function mesesDoPeriodo(f: FiltroRh): string[] {
  const r: string[] = [];
  for (let m = f.de.slice(0, 7); m <= f.ate.slice(0, 7); m = somarMeses(`${m}-01`, 1).slice(0, 7)) r.push(m);
  return r;
}

/** Os 12 meses a partir do atual (vencimentos futuros). */
const proximosMeses = (hoje: string) => Array.from({ length: 12 }, (_, i) => somarMeses(`${hoje.slice(0, 7)}-01`, i).slice(0, 7));

function contarPor<T>(linhas: T[], chave: (l: T) => string, ordem?: string[]) {
  const mapa = new Map<string, number>();
  for (const l of linhas) mapa.set(chave(l), (mapa.get(chave(l)) ?? 0) + 1);
  const rot = ordem ? [...ordem.filter((o) => mapa.has(o)), ...[...mapa.keys()].filter((k) => !ordem.includes(k))] : [...mapa.keys()].sort((a, b) => mapa.get(b)! - mapa.get(a)! || a.localeCompare(b));
  return rot.map((rotulo) => ({ rotulo, valor: mapa.get(rotulo)! }));
}

const pessoaDe = (l: { colaborador: string | null; aluno: string }) => l.colaborador ?? `${l.aluno} (sem vínculo)`;

export async function treinamento(f: FiltroRh, _individual = true, hoje = hojeIso()) {
  const [certs, provas, ultima, part, sessoesPdi, acoesPdi] = await Promise.all([
    certificacoesDoFiltro(f, hoje),
    provasDoFiltro(f),
    prisma.treinamentoImportacao.findFirst({ orderBy: { importadoEm: "desc" }, select: { importadoEm: true, emitidoEm: true } }),
    participacoesDoFiltro(f),
    sessoesPdiDoFiltro(f),
    acoesPdiDoFiltro(f, hoje),
  ]);
  const cursos = new Map(part.map((p) => [p.cursoId, p.modalidade]));
  const validas = certs.filter((c) => VALIDAS.includes(c.situacaoCodigo));
  const feitas = realizadas(provas);
  const aprovadas = feitas.filter((p) => p.resultado === "Aprovada");
  const meses = proximosMeses(hoje);

  return {
    sincronizadoEm: (ultima?.emitidoEm ?? ultima?.importadoEm)?.toISOString() ?? null,
    importadoEm: ultima?.importadoEm?.toISOString() ?? null,
    kpis: {
      validas: validas.length,
      vencendo: certs.filter((c) => c.situacaoCodigo === "vencendo").length,
      vencidas: certs.filter((c) => c.situacaoCodigo === "vencida").length,
      pessoasCertificadas: new Set(validas.map(pessoaDe)).size,
      realizadas: feitas.length,
      aprovadas: aprovadas.length,
      reprovadas: feitas.length - aprovadas.length,
      taxaAprovacao: taxa(aprovadas.length, feitas.length),
      semVinculo: new Set(certs.filter((c) => !c.colaborador).map((c) => c.aluno)).size,
      treinamentos: cursos.size,
      presenciais: [...cursos.values()].filter((m) => m === "Presencial").length,
      online: [...cursos.values()].filter((m) => m === "Online").length,
      horasTreinamento: soma(part, "horas"),
      valorCursos: soma(part, "valorCurso"),
      custoHoras: soma(part, "custoHoras"),
      investimento: soma(part, "investimento"),
      participacoesPendentes: part.filter((p) => p.pendente).length,
    },
    pdi: {
      horas: horasDe(sessoesPdi),
      sessoes: sessoesPdi.length,
      pessoasEstudaram: new Set(sessoesPdi.map((x) => x.colaborador)).size,
      pessoasComPdi: new Set(acoesPdi.filter(ABERTA_PDI).map((x) => x.colaborador)).size,
      acoesAbertas: acoesPdi.filter(ABERTA_PDI).length,
      acoesAtrasadas: acoesPdi.filter((x) => x.atrasada).length,
      acoesConcluidas: acoesPdi.filter((x) => concluidaNoPeriodo(x, f)).length,
    },
    horasPdiPorMes: mesesDoPeriodo(f).map((mes) => ({ mes, rotulo: rotuloMes(mes), valor: horasDe(sessoesPdi.filter((x) => x.mes === mes)) })),
    horasPdiPorPessoa: somarPorHoras(sessoesPdi),
    porModalidade: contarPor([...cursos.values()], (m) => m, ["Presencial", "Online"]),
    investimentoPorCurso: somarPor(part, (p) => p.curso, "investimento").slice(0, 15),
    horasPorPessoa: somarPor(part.filter((p) => p.colaborador), (p) => p.colaborador!, "horas").slice(0, 15),
    porSituacao: contarPor(certs, (c) => c.situacao, ORDEM_SITUACOES.map((s) => SITUACAO_CERTIFICACAO_ROTULO[s])),
    porMes: mesesDoPeriodo(f).map((mes) => {
      const doMes = feitas.filter((p) => p.realizadaEm.startsWith(mes));
      const ap = doMes.filter((p) => p.resultado === "Aprovada").length;
      return { mes, rotulo: rotuloMes(mes), aprovadas: ap, reprovadas: doMes.length - ap };
    }),
    vencimentosPorMes: meses.map((mes) => ({
      mes,
      rotulo: rotuloMes(mes),
      valor: certs.filter((c) => c.validade?.startsWith(mes) && (c.situacaoCodigo === "vigente" || c.situacaoCodigo === "vencendo")).length,
    })),
    porPessoa: contarPor(validas, pessoaDe),
    porTrilha: contarPor(validas, (c) => c.trilha).slice(0, 15),
    vencendo: certs
      .filter((c) => c.situacaoCodigo === "vencendo")
      .sort((a, b) => (a.validade ?? "").localeCompare(b.validade ?? "") || a.aluno.localeCompare(b.aluno)),
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem (GET /rh/treinamento/detalhe).
// ---------------------------------------------------------------------------------------------

export const INDICADORES_TREINAMENTO = [
  "validas", "vencendo", "vencidas", "pessoas", "realizadas", "aprovadas", "taxa",
  "situacao", "mes", "vencimentoMes", "pessoa", "trilha",
  "treinamentos", "modalidade", "horasTreinamento", "valorCursos", "custoHoras", "investimento", "curso", "pessoaTreinamento",
  "horasPdi", "mesPdi", "pessoaPdi", "pessoasComPdi", "acoesPdiAbertas", "acoesPdiAtrasadas", "acoesPdiConcluidas",
] as const;

const NOTA_PDI =
  "PDI da Senior X (objetivos e ações importados todo dia, só leitura) e horas de estudo registradas no Start/Stop de Treinamento › Meu PDI. A hora conta no dia de Brasília em que a sessão começou; sessão excluída pelo gestor não conta. A Senior X não informa a data de conclusão da ação: \"concluída no período\" usa a última atualização dela na Senior X.";

const NOTA_CURSO =
  "Treinamentos cadastrados em Treinamento › Treinamentos com início no período (sem data, pelo ano). Custo das horas = horas × valor/hora (o informado pelo DHO vale por cima do sugerido); valor do curso = inscrição + viagem, rateado igual entre os participantes; investimento = custo das horas + valor do curso.";

const NOTA_CERT =
  "Certificações da Universidade Corporativa Senior (relatório importado pelo DHO). A situação é a de hoje: válida = vigente, vence em até 60 dias ou liberada por equivalência; a validade é a maior entre as tentativas aprovadas.";
const NOTA_PROVA =
  "Tentativas de prova da Universidade Corporativa com data no período. Realizadas = aprovadas + reprovadas (como a planilha do DHO conta); 'não iniciado' e 'pendente' ficam de fora.";

export async function detalheTreinamento(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean, hoje = hojeIso()) {
  const periodo = periodoBr(f);
  const hojeBr = `hoje (${dataBr(hoje)})`;
  const cert = (titulo: string, subtitulo: string, linhas: CertificacaoPainel[], regra: string): ReturnType<typeof respostaDeOrigem> =>
    respostaDeOrigem<CertificacaoPainel>(
      { tipoLinha: "certificacoes", formato: "int", titulo, subtitulo, valor: linhas.length, conta: [{ rotulo: titulo, conta: `${regra} = ${linhas.length}` }], nota: NOTA_CERT, linhas },
      individual,
      "situacao"
    );
  const prova = (o: Omit<OrigemDoIndicador<ProvaPainel>, "tipoLinha" | "nota" | "formato"> & { formato?: OrigemDoIndicador<ProvaPainel>["formato"] }) =>
    respostaDeOrigem<ProvaPainel>({ formato: "int", ...o, tipoLinha: "provas", nota: NOTA_PROVA }, individual, "resultado");

  const certificacoes = () => certificacoesDoFiltro(f, hoje);
  switch (p.indicador) {
    case "validas":
      return cert("Certificações válidas", hojeBr, (await certificacoes()).filter((c) => VALIDAS.includes(c.situacaoCodigo)), "vigentes + vencem em breve + por equivalência");
    case "vencendo":
      return cert("Vencem em até 60 dias", hojeBr, (await certificacoes()).filter((c) => c.situacaoCodigo === "vencendo"), `certificadas com validade nos próximos ${DIAS_VENCE_EM_BREVE} dias`);
    case "vencidas":
      return cert("Certificações vencidas", hojeBr, (await certificacoes()).filter((c) => c.situacaoCodigo === "vencida"), "validade anterior a hoje, sem renovação");
    case "pessoas": {
      const linhas = (await certificacoes()).filter((c) => VALIDAS.includes(c.situacaoCodigo));
      const pessoas = new Set(linhas.map(pessoaDe)).size;
      return respostaDeOrigem<CertificacaoPainel>(
        { tipoLinha: "certificacoes", formato: "int", titulo: "Pessoas com certificação válida", subtitulo: hojeBr, valor: pessoas, conta: [{ rotulo: "Pessoas", conta: `${pessoas} pessoas com ao menos uma das ${linhas.length} certificações válidas` }], nota: NOTA_CERT, linhas },
        individual,
        "situacao"
      );
    }
    case "situacao": {
      const g = exigirGrupo(p);
      return cert(`Situação: ${g}`, hojeBr, (await certificacoes()).filter((c) => c.situacao === g), "trilhas nesta situação hoje");
    }
    case "vencimentoMes": {
      const g = exigirGrupo(p);
      const mes = proximosMeses(hoje).find((m) => rotuloMes(m) === g);
      if (!mes) throw new PedidoInvalido("Mês de vencimento inválido");
      return cert(`Vencem em ${g}`, "vigentes hoje", (await certificacoes()).filter((c) => c.validade?.startsWith(mes) && (c.situacaoCodigo === "vigente" || c.situacaoCodigo === "vencendo")), "certificações vigentes com validade no mês");
    }
    case "pessoa": {
      const g = exigirGrupo(p);
      return cert(`Certificações válidas: ${g}`, hojeBr, (await certificacoes()).filter((c) => VALIDAS.includes(c.situacaoCodigo) && pessoaDe(c) === g), "certificações válidas da pessoa");
    }
    case "trilha": {
      const g = exigirGrupo(p);
      return cert(`Trilha: ${g}`, hojeBr, (await certificacoes()).filter((c) => VALIDAS.includes(c.situacaoCodigo) && c.trilha === g), "pessoas com a trilha válida");
    }
    case "realizadas": {
      const linhas = realizadas(await provasDoFiltro(f));
      return prova({ titulo: "Certificações realizadas", subtitulo: periodo, valor: linhas.length, linhas, conta: [{ rotulo: "Provas", conta: `tentativas aprovadas + reprovadas no período = ${linhas.length}` }] });
    }
    case "aprovadas": {
      const linhas = realizadas(await provasDoFiltro(f)).filter((x) => x.resultado === "Aprovada");
      return prova({ titulo: "Certificações aprovadas", subtitulo: periodo, valor: linhas.length, linhas, conta: [{ rotulo: "Aprovadas", conta: `tentativas aprovadas no período = ${linhas.length}` }] });
    }
    case "taxa": {
      const linhas = realizadas(await provasDoFiltro(f));
      const ap = linhas.filter((x) => x.resultado === "Aprovada").length;
      const valor = taxa(ap, linhas.length);
      return prova({
        formato: "pct", titulo: "Taxa de aprovação", subtitulo: periodo, valor, linhas,
        conta: [{ rotulo: "Aprovadas", conta: `${ap}` }, { rotulo: "Realizadas", conta: `${linhas.length}` }, { rotulo: "Taxa", conta: `${ap} ÷ ${linhas.length} = ${valor ?? "—"}%` }],
      });
    }
    case "mes": {
      const mes = exigirMes(p);
      const g = p.grupo;
      const linhas = realizadas(await provasDoFiltro(f)).filter((x) => x.realizadaEm.startsWith(mes) && (!g || x.resultado === (g === "Aprovadas" ? "Aprovada" : "Reprovada")));
      return prova({ titulo: `Provas de ${rotuloMes(mes)}${g ? `: ${g.toLowerCase()}` : ""}`, subtitulo: periodo, valor: linhas.length, linhas, conta: [{ rotulo: "Provas", conta: `tentativas no mês = ${linhas.length}` }] });
    }
    case "treinamentos":
    case "modalidade":
    case "horasTreinamento":
    case "valorCursos":
    case "custoHoras":
    case "investimento":
    case "curso":
    case "pessoaTreinamento": {
      let linhas = await participacoesDoFiltro(f);
      const g = p.indicador === "modalidade" || p.indicador === "curso" || p.indicador === "pessoaTreinamento" ? exigirGrupo(p) : null;
      if (p.indicador === "modalidade") linhas = linhas.filter((l) => l.modalidade === g);
      if (p.indicador === "curso") linhas = linhas.filter((l) => l.curso === g);
      if (p.indicador === "pessoaTreinamento") linhas = linhas.filter((l) => l.colaborador === g);
      const nCursos = new Set(linhas.map((l) => l.cursoId)).size;
      const [titulo, formato, valor, conta] = (() => {
        switch (p.indicador) {
          case "horasTreinamento":
            return ["Horas de treinamento", "horas" as const, soma(linhas, "horas"), `soma das horas dos participantes = ${numBr(soma(linhas, "horas"))} h`];
          case "valorCursos":
            return ["Valor dos cursos", "moeda" as const, soma(linhas, "valorCurso"), "inscrição + viagem de cada curso (rateado entre os participantes)"];
          case "custoHoras":
            return ["Custo das horas", "moeda" as const, soma(linhas, "custoHoras"), "Σ horas × valor/hora de cada participante"];
          case "investimento":
            return ["Investimento real", "moeda" as const, soma(linhas, "investimento"), `custo das horas R$ ${numBr(soma(linhas, "custoHoras"))} + valor dos cursos R$ ${numBr(soma(linhas, "valorCurso"))}`];
          case "curso":
            return [`Treinamento: ${g}`, "moeda" as const, soma(linhas, "investimento"), "investimento do curso no filtro"];
          case "pessoaTreinamento":
            return [`Treinamentos de ${g}`, "horas" as const, soma(linhas, "horas"), "horas de treinamento da pessoa no período"];
          default:
            return [p.indicador === "modalidade" ? `Treinamentos: ${g}` : "Treinamentos realizados", "int" as const, nCursos, `cursos distintos = ${nCursos}`];
        }
      })();
      return respostaDeOrigem<ParticipacaoPainel>(
        { tipoLinha: "participacoes", formato, titulo, subtitulo: periodo, valor, conta: [{ rotulo: titulo, conta }], nota: NOTA_CURSO, linhas },
        individual,
        "curso",
        ["horas", "custoHoras", "valorCurso", "investimento"]
      );
    }
    case "horasPdi":
    case "mesPdi":
    case "pessoaPdi": {
      let linhas = await sessoesPdiDoFiltro(f);
      let titulo = "Horas de estudo do PDI";
      if (p.indicador === "mesPdi") {
        const mes = exigirMes(p);
        linhas = linhas.filter((x) => x.mes === mes);
        titulo = `Horas de estudo do PDI em ${rotuloMes(mes)}`;
      }
      if (p.indicador === "pessoaPdi") {
        const g = exigirGrupo(p);
        linhas = linhas.filter((x) => x.colaborador === g);
        titulo = `Horas de estudo do PDI: ${g}`;
      }
      const valor = horasDe(linhas);
      return respostaDeOrigem<SessaoPdiPainel>(
        {
          tipoLinha: "sessoesPdi", formato: "horas", titulo, subtitulo: periodo, valor,
          conta: [{ rotulo: titulo, conta: `soma de ${linhas.length} sessões de estudo (Start/Stop) = ${numBr(valor)} h` }],
          nota: NOTA_PDI, linhas,
        },
        individual, "colaborador", ["horas"]
      );
    }
    case "pessoasComPdi":
    case "acoesPdiAbertas":
    case "acoesPdiAtrasadas":
    case "acoesPdiConcluidas": {
      const todas = await acoesPdiDoFiltro(f, hoje);
      const linhas =
        p.indicador === "acoesPdiAtrasadas" ? todas.filter((x) => x.atrasada)
        : p.indicador === "acoesPdiConcluidas" ? todas.filter((x) => concluidaNoPeriodo(x, f))
        : todas.filter(ABERTA_PDI);
      const pessoas = new Set(linhas.map((x) => x.colaborador)).size;
      const [titulo, valor, conta] =
        p.indicador === "pessoasComPdi" ? ["Pessoas com PDI em aberto", pessoas, `pessoas com ação não iniciada ou em andamento = ${pessoas}`]
        : p.indicador === "acoesPdiAtrasadas" ? ["Ações do PDI atrasadas", linhas.length, `ações abertas com prazo antes de hoje = ${linhas.length}`]
        : p.indicador === "acoesPdiConcluidas" ? ["Ações do PDI concluídas no período", linhas.length, `ações concluídas com última atualização na Senior X no período = ${linhas.length}`]
        : ["Ações do PDI em aberto", linhas.length, `ações não iniciadas ou em andamento = ${linhas.length}`];
      return respostaDeOrigem<AcaoPdiPainel>(
        { tipoLinha: "acoesPdi", formato: "int", titulo, subtitulo: p.indicador === "acoesPdiConcluidas" ? periodo : "situação de hoje", valor, conta: [{ rotulo: titulo, conta }], nota: NOTA_PDI, linhas },
        individual, "colaborador", ["horas"]
      );
    }
    default:
      throw new PedidoInvalido("Indicador desconhecido");
  }
}
