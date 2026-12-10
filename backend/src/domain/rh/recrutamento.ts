import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import {
  consulta,
  exigirGrupo,
  exigirMes,
  media,
  OrigemDoIndicador,
  PassoDaConta,
  PedidoDeDetalhe,
  PedidoInvalido,
  periodoBr,
  respostaDeOrigem,
  rotuloMes,
  somaDe,
} from "./comum";
import { condicoesColaborador, FiltroRh, somarMeses } from "./filtros";

// Painel "Recrutamento" do RH (Pessoas › Recrutamento): lê só o espelho local da Senior X (seniorx_*) e o complemento manual do DHO
// (seniorx_vagas_complemento), nunca a API ao vivo. Indicadores da planilha "Indicadores DHO" (abas R&S e Apresentação R&S): vagas abertas e
// fechadas por mês, tempo de fechamento por vaga, dias em aberto, indicação interna, taxa de aceite de propostas e permanência de 3 meses.
// Filtro de Pessoas: período (abertura/conclusão da vaga), empresa, filial, local e cargo. A Senior X não usa os códigos do HCM para
// departamento e cargo, mas os NOMES batem com o cadastro: local pelo nome do departamento da vaga (hcm_locais.nomloc) e cargo pelo
// título (hcm_cargos.titcar), sem diferenciar maiúsculas. Tipo de colaborador, situação e centro de custo não se aplicam a vaga
// (a tela esconde esses filtros).

const DIA_MS = 24 * 60 * 60 * 1000;
/** Dias completos de casa para "permanece 3 meses" (a planilha do DHO conta 3 meses de experiência). */
export const DIAS_PERMANENCIA = 90;

export const SITUACAO_ROTULO: Record<string, string> = {
  IN_PROGRESS: "Em andamento",
  SUSPENDED: "Suspensa",
  FINALIZED: "Concluída",
  CANCELED: "Cancelada",
};
const ORDEM_SITUACOES = ["IN_PROGRESS", "SUSPENDED", "FINALIZED", "CANCELED"];

export const MOTIVO_ROTULO: Record<string, string> = {
  STAFF_INCREASE: "Aumento de quadro",
  REPLACEMENT: "Substituição",
};
export const rotuloMotivo = (m: string | null) => (m ? MOTIVO_ROTULO[m] ?? m : "Não informado");
/** Status de prazo (SLA) da vaga na Senior X. UNDEFINED = a vaga não tem prazo configurado lá (67 das 69 em 10/12/2026); valor
 * desconhecido passa como veio. */
export const SLA_ROTULO: Record<string, string> = {
  UNDEFINED: "Sem prazo definido",
  ON_TIME: "No prazo",
  LATE: "Atrasada",
};
export const rotuloSla = (s: string | null) => (s ? SLA_ROTULO[s] ?? s : "Sem prazo definido");
const rotuloSimNao = (v: boolean | null) => (v == null ? "Não informado" : v ? "Sim" : "Não");

export type Permanencia = "Sim" | "Não" | "Em experiência";

/** Dia de Brasília (UTC-3) de um carimbo: a vaga aberta às 22h de 31/10 em Brasília é de outubro. */
export const diaBr = (d: Date | null): string | null => (d ? new Date(d.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10) : null);

/** Dias entre a abertura e a conclusão (vaga fechada) ou entre a abertura e agora (vaga aberta). */
export function diasDaVaga(abertaEm: Date | null, concluidaEm: Date | null, agora: Date): number | null {
  if (!abertaEm) return null;
  const fim = concluidaEm ?? agora;
  return Math.max(0, Math.floor((fim.getTime() - abertaEm.getTime()) / DIA_MS));
}

/**
 * O contratado permanece 3 meses? Pela admissão e pela demissão do HCM: demitido antes de completar 90 dias = "Não"; 90 dias completos
 * (ativo ou demitido depois) = "Sim"; admitido há menos de 90 dias e ativo = "Em experiência". Sem admissão no HCM, null.
 */
export function permanencia(admissao: string | null, demissao: string | null, hoje: string): Permanencia | null {
  if (!admissao) return null;
  const dias = (fim: string) => Math.floor((Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${admissao}T00:00:00Z`)) / DIA_MS);
  if (demissao && dias(demissao) < DIAS_PERMANENCIA) return "Não";
  return dias(hoje) >= DIAS_PERMANENCIA ? "Sim" : "Em experiência";
}

/** Taxa de aceite (%), 1 casa: aceitas ÷ feitas. Sem proposta registrada, null. */
export function taxaDeAceite(feitas: number, aceitas: number): number | null {
  return feitas > 0 ? Math.round((aceitas / feitas) * 1000) / 10 : null;
}

const noPeriodo = (dia: string | null, f: FiltroRh) => dia != null && dia >= f.de && dia <= f.ate;

/** Os meses do período (AAAA-MM), do primeiro ao último. */
export function mesesDe(f: FiltroRh): string[] {
  const meses: string[] = [];
  for (let m = f.de.slice(0, 7); m <= f.ate.slice(0, 7); m = somarMeses(`${m}-01`, 1).slice(0, 7)) meses.push(m);
  return meses;
}

// ---------------------------------------------------------------------------------------------
// Leitura: vagas + complemento + admitido no HCM.
// ---------------------------------------------------------------------------------------------

export interface VagaRecrutamento {
  id: string;
  codigo: number;
  titulo: string;
  local: string | null;
  situacao: string;
  situacaoRotulo: string;
  motivo: string;
  solicitante: string | null;
  recrutador: string | null;
  cargo: string | null;
  empresa: string | null;
  filial: string | null;
  departamento: string;
  vagas: number;
  preenchidas: number;
  inscritos: number;
  triados: number;
  sla: string;
  diasSuspensa: number | null;
  abertaEm: string | null;
  concluidaEm: string | null;
  admissaoPrevista: string | null;
  dias: number | null;
  etapas: { id: string; nome: string | null; ordem: number | null; tipo: string | null }[];
  semDetalhe: boolean;
  suspensoes: { quando: string | null; suspensa: boolean; tipo: string | null; comentario: string | null }[];
  // Complemento do DHO
  propostasFeitas: number | null;
  propostasAceitas: number | null;
  indicacaoInterna: boolean | null;
  preenchidaInternamente: boolean | null;
  observacao: string | null;
  admitidoNumemp: number | null;
  admitidoTipcol: number | null;
  admitidoNumcad: number | null;
  admitidoNome: string | null;
  admitidoEm: string | null;
  admitidoDemissao: string | null;
  permanencia: Permanencia | null;
}

function etapasDaVaga(json: unknown): VagaRecrutamento["etapas"] {
  if (!Array.isArray(json)) return [];
  return json
    .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
    .map((e) => ({
      id: String(e.id ?? ""),
      nome: typeof e.nome === "string" ? e.nome : null,
      ordem: typeof e.ordem === "number" ? e.ordem : null,
      tipo: typeof e.tipo === "string" ? e.tipo : null,
    }));
}

/** Só a regra comum das telas de Pessoas (removido no Senior e categoria eSocial ignorada): o admitido é procurado pela matrícula, sem os
 * outros recortes do filtro. */
const SO_A_REGRA = condicoesColaborador({ de: "1900-01-01", ate: "2999-12-31" });

interface Admitido {
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
  admissao: string | null;
  demissao: string | null;
}

async function admitidos(chaves: { numemp: number; tipcol: number; numcad: number }[]): Promise<Map<string, Admitido>> {
  if (!chaves.length) return new Map();
  const linhas = await consulta<Admitido>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, btrim(c.nomfun) AS nome, to_char(c.datadm, 'YYYY-MM-DD') AS admissao,
      CASE WHEN c.sitafa = 7 THEN to_char(c.datafa, 'YYYY-MM-DD') END AS demissao
    FROM hcm_colaboradores c
    WHERE ${SO_A_REGRA} AND (c.numemp, c.tipcol, c.numcad) IN (${Prisma.join(chaves.map((k) => Prisma.sql`(${k.numemp}, ${k.tipcol}, ${k.numcad})`))})`);
  return new Map(linhas.map((l) => [`${l.numemp}|${l.tipcol}|${l.numcad}`, l]));
}

const nomeComparavel = (s: string | null | undefined) => (s ?? "").trim().toLocaleLowerCase("pt-BR");

/** Nomes do HCM que valem para o local e o cargo do filtro. `null` = o filtro não recorta. Local repete o nome em mais de uma
 * estrutura do organograma (taborg): qualquer um deles traz as mesmas vagas. */
async function nomesDoRecorte(f: Pick<FiltroRh, "local" | "cargo">): Promise<{ locais: Set<string> | null; cargos: Set<string> | null }> {
  const [locais, cargos] = await Promise.all([
    f.local != null ? prisma.hcmLocal.findMany({ where: { numloc: f.local }, select: { nomloc: true } }) : null,
    f.cargo ? prisma.hcmCargo.findMany({ where: { estcar: f.cargo.estcar, codcar: f.cargo.codcar }, select: { titcar: true } }) : null,
  ]);
  return {
    locais: locais && new Set(locais.map((l) => nomeComparavel(l.nomloc)).filter(Boolean)),
    cargos: cargos && new Set(cargos.map((c) => nomeComparavel(c.titcar)).filter(Boolean)),
  };
}

/** Todas as vagas que ainda existem na Senior X, na empresa, filial, local e cargo do filtro (sem período: cada indicador recorta o seu). */
export async function vagasDoFiltro(f: Pick<FiltroRh, "empresa" | "filial" | "local" | "cargo">, agora = new Date()): Promise<VagaRecrutamento[]> {
  const recorte = await nomesDoRecorte(f);
  const todas = await prisma.seniorxVaga.findMany({
    where: {
      removidaEmSenior: null,
      ...(f.empresa != null ? { empresaCodigo: f.empresa } : {}),
      ...(f.filial != null ? { filialCodigo: f.filial } : {}),
    },
    include: { interrupcoes: { orderBy: { quando: "asc" } }, complemento: true },
    orderBy: [{ abertaEm: "desc" }, { codigo: "desc" }],
  });
  const vagas = todas.filter(
    (v) => (!recorte.locais || recorte.locais.has(nomeComparavel(v.departamento))) && (!recorte.cargos || recorte.cargos.has(nomeComparavel(v.cargo)))
  );
  const chaves = vagas
    .map((v) => v.complemento)
    .filter((c): c is NonNullable<typeof c> => c?.admitidoNumemp != null && c.admitidoTipcol != null && c.admitidoNumcad != null)
    .map((c) => ({ numemp: c.admitidoNumemp!, tipcol: c.admitidoTipcol!, numcad: c.admitidoNumcad! }));
  const hcm = await admitidos(chaves);
  const hoje = diaBr(agora)!;

  return vagas.map((v) => {
    const c = v.complemento;
    const adm = c?.admitidoNumcad != null ? hcm.get(`${c.admitidoNumemp}|${c.admitidoTipcol}|${c.admitidoNumcad}`) ?? null : null;
    return {
      id: v.id,
      codigo: v.codigo,
      titulo: v.titulo.trim(),
      local: v.local,
      situacao: v.situacao,
      situacaoRotulo: SITUACAO_ROTULO[v.situacao] ?? v.situacao,
      motivo: rotuloMotivo(v.motivo),
      solicitante: v.solicitante,
      recrutador: v.recrutadorNome,
      cargo: v.cargo,
      empresa: v.empresa,
      filial: v.filial,
      departamento: v.departamento ?? "Sem departamento",
      vagas: v.vagas,
      preenchidas: v.preenchidas,
      inscritos: v.inscritos,
      triados: v.triados,
      sla: rotuloSla(v.sla),
      diasSuspensa: v.diasSuspensa,
      abertaEm: diaBr(v.abertaEm),
      concluidaEm: diaBr(v.concluidaEm),
      admissaoPrevista: v.admissaoPrevista ? v.admissaoPrevista.toISOString().slice(0, 10) : null,
      dias: diasDaVaga(v.abertaEm, v.concluidaEm, agora),
      etapas: etapasDaVaga(v.etapas),
      semDetalhe: v.semDetalhe,
      suspensoes: v.interrupcoes.map((i) => ({ quando: diaBr(i.quando), suspensa: i.suspensa, tipo: i.tipo, comentario: i.comentario })),
      propostasFeitas: c?.propostasFeitas ?? null,
      propostasAceitas: c?.propostasAceitas ?? null,
      indicacaoInterna: c?.indicacaoInterna ?? null,
      preenchidaInternamente: c?.preenchidaInternamente ?? null,
      observacao: c?.observacao ?? null,
      admitidoNumemp: c?.admitidoNumemp ?? null,
      admitidoTipcol: c?.admitidoTipcol ?? null,
      admitidoNumcad: c?.admitidoNumcad ?? null,
      admitidoNome: adm?.nome ?? null,
      admitidoEm: adm?.admissao ?? null,
      admitidoDemissao: adm?.demissao ?? null,
      permanencia: adm ? permanencia(adm.admissao, adm.demissao, hoje) : null,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Recortes (os mesmos na tela e no detalhe de origem).
// ---------------------------------------------------------------------------------------------

export const emAberto = (vs: VagaRecrutamento[]) => vs.filter((v) => v.situacao === "IN_PROGRESS" || v.situacao === "SUSPENDED");
export const abertasNoPeriodo = (vs: VagaRecrutamento[], f: FiltroRh) => vs.filter((v) => noPeriodo(v.abertaEm, f));
export const concluidasNoPeriodo = (vs: VagaRecrutamento[], f: FiltroRh) => vs.filter((v) => v.situacao === "FINALIZED" && noPeriodo(v.concluidaEm, f));
export const canceladasNoPeriodo = (vs: VagaRecrutamento[], f: FiltroRh) => vs.filter((v) => v.situacao === "CANCELED" && noPeriodo(v.concluidaEm, f));
const comPropostas = (vs: VagaRecrutamento[]) => vs.filter((v) => (v.propostasFeitas ?? 0) > 0);
/** Admitidos com o prazo de 3 meses já decidido (sim ou não): a base da taxa de permanência. */
const permanenciaDecidida = (vs: VagaRecrutamento[]) => vs.filter((v) => v.permanencia === "Sim" || v.permanencia === "Não");

function contarPor<T>(linhas: T[], rotulo: (l: T) => string, ordem: string[] = []): { rotulo: string; valor: number }[] {
  const mapa = new Map<string, number>();
  for (const r of ordem) mapa.set(r, 0);
  for (const l of linhas) mapa.set(rotulo(l), (mapa.get(rotulo(l)) ?? 0) + 1);
  return [...mapa.entries()].map(([r, valor]) => ({ rotulo: r, valor })).filter((i) => i.valor > 0);
}

// ---------------------------------------------------------------------------------------------
// Tela.
// ---------------------------------------------------------------------------------------------

export async function recrutamento(f: FiltroRh, _individual = true, agora = new Date()) {
  const [vagas, tempo, fotos, requisicoes, ultimaVaga, ultimaFoto] = await Promise.all([
    vagasDoFiltro(f, agora),
    prisma.seniorxTempoContratacao.findMany({ orderBy: { inicio: "asc" } }),
    prisma.seniorxFotoDiaria.findMany({ orderBy: { data: "desc" }, take: 90 }),
    prisma.seniorxRequisicao.findMany({ orderBy: { criadaEm: "desc" } }),
    prisma.seniorxVaga.aggregate({ _max: { sincronizadoEm: true } }),
    prisma.seniorxFotoDiaria.aggregate({ _max: { sincronizadoEm: true } }),
  ]);

  const abertas = abertasNoPeriodo(vagas, f);
  const concluidas = concluidasNoPeriodo(vagas, f);
  const canceladas = canceladasNoPeriodo(vagas, f);
  const naoFechadas = emAberto(vagas);
  const propostas = comPropostas(concluidas);
  const feitas = somaDe(propostas, (v) => v.propostasFeitas ?? 0);
  const aceitas = somaDe(propostas, (v) => v.propostasAceitas ?? 0);
  const decididas = permanenciaDecidida(concluidas);
  const ficaram = decididas.filter((v) => v.permanencia === "Sim").length;

  const foto = fotos[0] ?? null;
  const ultima = [ultimaVaga._max.sincronizadoEm, ultimaFoto._max.sincronizadoEm]
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0];

  const porMes = mesesDe(f).map((mes) => ({
    mes,
    rotulo: rotuloMes(mes),
    abertas: abertas.filter((v) => v.abertaEm!.startsWith(mes)).length,
    concluidas: concluidas.filter((v) => v.concluidaEm!.startsWith(mes)).length,
    canceladas: canceladas.filter((v) => v.concluidaEm!.startsWith(mes)).length,
  }));

  return {
    sincronizadoEm: ultima ? ultima.toISOString() : null,
    kpis: {
      emAberto: naoFechadas.length,
      emAbertoSuspensas: naoFechadas.filter((v) => v.situacao === "SUSPENDED").length,
      abertas: abertas.length,
      concluidas: concluidas.length,
      canceladas: canceladas.length,
      tempoMedioDias: media(concluidas.filter((v) => v.dias != null).map((v) => v.dias!)),
      propostasFeitas: feitas,
      propostasAceitas: aceitas,
      taxaAceite: taxaDeAceite(feitas, aceitas),
      vagasComPropostas: propostas.length,
      permanencia: decididas.length ? Math.round((ficaram / decididas.length) * 1000) / 10 : null,
      permanenciaBase: decididas.length,
      emExperiencia: concluidas.filter((v) => v.permanencia === "Em experiência").length,
      curriculos: foto?.curriculos ?? null,
      curriculosIncompletos: foto?.curriculosIncompletos ?? null,
      dataDaFoto: foto ? foto.data.toISOString().slice(0, 10) : null,
      semComplemento: concluidas.filter((v) => v.propostasFeitas == null && v.indicacaoInterna == null && v.admitidoNumcad == null).length,
    },
    porSituacao: contarPor(vagas, (v) => v.situacaoRotulo, ORDEM_SITUACOES.map((s) => SITUACAO_ROTULO[s])),
    porMotivo: contarPor(abertas, (v) => v.motivo),
    indicacao: contarPor(concluidas, (v) => rotuloSimNao(v.indicacaoInterna), ["Sim", "Não", "Não informado"]),
    interna: contarPor(concluidas, (v) => rotuloSimNao(v.preenchidaInternamente), ["Sim", "Não", "Não informado"]),
    permanencia: contarPor(concluidas, (v) => v.permanencia ?? "Sem admitido informado", ["Sim", "Não", "Em experiência", "Sem admitido informado"]),
    porMes,
    tempoPorVaga: concluidas
      .filter((v) => v.dias != null)
      .sort((a, b) => b.dias! - a.dias!)
      .map((v) => ({ id: v.id, rotulo: `${v.codigo} · ${v.titulo}`, dias: v.dias! })),
    diasEmAberto: naoFechadas
      .filter((v) => v.dias != null)
      .sort((a, b) => b.dias! - a.dias!)
      .map((v) => ({ id: v.id, rotulo: `${v.codigo} · ${v.titulo}`, dias: v.dias!, situacao: v.situacaoRotulo })),
    tempoContratacao: tempo
      .filter((t) => t.fim.toISOString().slice(0, 10) >= f.de && t.inicio.toISOString().slice(0, 10) <= f.ate)
      .map((t) => ({ inicio: t.inicio.toISOString().slice(0, 10), fim: t.fim.toISOString().slice(0, 10), rotulo: t.rotulo, dias: Number(t.dias) })),
    fotos: fotos
      .slice()
      .reverse()
      .map((x) => ({ data: x.data.toISOString().slice(0, 10), vagasAbertas: x.vagasAbertas, curriculos: x.curriculos })),
    vagas,
    requisicoes: requisicoes
      .filter((r) => noPeriodo(diaBr(r.criadaEm), f))
      .map((r) => ({ id: r.id, solicitante: r.solicitante, cargo: r.cargo, motivo: rotuloMotivo(r.motivo), status: r.status, criadaEm: diaBr(r.criadaEm), sequenciaVaga: r.sequenciaVaga })),
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem (GET /rh/recrutamento/detalhe).
// ---------------------------------------------------------------------------------------------

export const INDICADORES_RECRUTAMENTO = [
  "emAberto", "abertas", "concluidas", "canceladas", "tempoMedio", "aceite", "permanencia",
  "situacao", "motivo", "indicacao", "interna", "permanenciaGrupo", "mes",
] as const;

const NOTA = "Vagas da Senior X (Recrutamento e Seleção) e o complemento preenchido pelo DHO no CaxHub. Abertura e conclusão pelo dia de Brasília; a situação é a que a Senior X mostra hoje.";

export async function detalheRecrutamento(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const vagas = await vagasDoFiltro(f);
  const periodo = periodoBr(f);
  const devolver = (o: Omit<OrigemDoIndicador<VagaRecrutamento>, "tipoLinha" | "nota" | "formato"> & { nota?: string; formato?: OrigemDoIndicador<VagaRecrutamento>["formato"] }) =>
    respostaDeOrigem<VagaRecrutamento>({ formato: "int", ...o, tipoLinha: "vagas", nota: o.nota ?? NOTA }, individual, "departamento");
  const contagem = (titulo: string, subtitulo: string, linhas: VagaRecrutamento[], regra: string) =>
    devolver({ titulo, subtitulo, valor: linhas.length, conta: [{ rotulo: titulo, conta: `${regra} = ${linhas.length}` }], linhas });
  const concluidas = concluidasNoPeriodo(vagas, f);

  switch (p.indicador) {
    case "emAberto":
      return contagem("Vagas em aberto", "situação atual", emAberto(vagas), "vagas em andamento ou suspensas hoje");
    case "abertas":
      return contagem("Vagas abertas no período", periodo, abertasNoPeriodo(vagas, f), "vagas com data de abertura no período");
    case "concluidas":
      return contagem("Vagas concluídas no período", periodo, concluidas, "vagas concluídas com data de conclusão no período");
    case "canceladas":
      return contagem("Vagas canceladas no período", periodo, canceladasNoPeriodo(vagas, f), "vagas canceladas com data de conclusão no período");
    case "tempoMedio": {
      const linhas = concluidas.filter((v) => v.dias != null);
      const valor = media(linhas.map((v) => v.dias!));
      const total = somaDe(linhas, (v) => v.dias!);
      return devolver({
        formato: "dias", titulo: "Tempo médio de fechamento", subtitulo: periodo, valor, linhas,
        conta: [{ rotulo: "Dias somados", conta: `${total} dias em ${linhas.length} vagas concluídas` }, { rotulo: "Média", conta: `${total} ÷ ${linhas.length} = ${valor ?? "—"} dias` }],
        nota: "Dias corridos entre a abertura e a conclusão da vaga na Senior X (a coluna 'Tempo Fechamento' da planilha do DHO).",
      });
    }
    case "aceite": {
      const linhas = comPropostas(concluidas);
      const feitas = somaDe(linhas, (v) => v.propostasFeitas ?? 0);
      const aceitas = somaDe(linhas, (v) => v.propostasAceitas ?? 0);
      const valor = taxaDeAceite(feitas, aceitas);
      return devolver({
        formato: "pct", titulo: "Taxa de aceite de propostas", subtitulo: periodo, valor, linhas,
        conta: [{ rotulo: "Propostas feitas", conta: `${feitas}` }, { rotulo: "Propostas aceitas", conta: `${aceitas}` }, { rotulo: "Taxa", conta: `${aceitas} ÷ ${feitas} = ${valor ?? "—"}%` }],
        nota: "Só as vagas concluídas no período com propostas informadas pelo DHO (complemento da vaga).",
      });
    }
    case "permanencia": {
      const linhas = permanenciaDecidida(concluidas);
      const ficaram = linhas.filter((v) => v.permanencia === "Sim").length;
      const valor = linhas.length ? Math.round((ficaram / linhas.length) * 1000) / 10 : null;
      return devolver({
        formato: "pct", titulo: "Permanência de 3 meses", subtitulo: periodo, valor, linhas,
        conta: [{ rotulo: "Permaneceram", conta: `${ficaram} de ${linhas.length} admitidos com o prazo decidido` }, { rotulo: "Taxa", conta: `${ficaram} ÷ ${linhas.length} = ${valor ?? "—"}%` }],
        nota: `Admitido informado pelo DHO, admissão e demissão do HCM. Permanece = ${DIAS_PERMANENCIA} dias completos sem demissão; quem ainda não completou o prazo fica de fora.`,
      });
    }
    case "situacao": {
      const g = exigirGrupo(p);
      return contagem(`Situação: ${g}`, "situação atual", vagas.filter((v) => v.situacaoRotulo === g), "vagas nesta situação hoje");
    }
    case "motivo": {
      const g = exigirGrupo(p);
      return contagem(`Motivo: ${g}`, periodo, abertasNoPeriodo(vagas, f).filter((v) => v.motivo === g), "vagas abertas no período com este motivo");
    }
    case "indicacao": {
      const g = exigirGrupo(p);
      return contagem(`Indicação interna: ${g}`, periodo, concluidas.filter((v) => rotuloSimNao(v.indicacaoInterna) === g), "vagas concluídas no período");
    }
    case "interna": {
      const g = exigirGrupo(p);
      return contagem(`Preenchida internamente: ${g}`, periodo, concluidas.filter((v) => rotuloSimNao(v.preenchidaInternamente) === g), "vagas concluídas no período");
    }
    case "permanenciaGrupo": {
      const g = exigirGrupo(p);
      return contagem(`Permanência de 3 meses: ${g}`, periodo, concluidas.filter((v) => (v.permanencia ?? "Sem admitido informado") === g), "vagas concluídas no período");
    }
    case "mes": {
      const mes = exigirMes(p);
      const abertas = abertasNoPeriodo(vagas, f).filter((v) => v.abertaEm!.startsWith(mes));
      const fechadas = concluidas.filter((v) => v.concluidaEm!.startsWith(mes));
      const canceladas = canceladasNoPeriodo(vagas, f).filter((v) => v.concluidaEm!.startsWith(mes));
      const linhas = [...new Map([...abertas, ...fechadas, ...canceladas].map((v) => [v.id, v])).values()];
      const conta: PassoDaConta[] = [
        { rotulo: "Abertas", conta: `${abertas.length}` },
        { rotulo: "Concluídas", conta: `${fechadas.length}` },
        { rotulo: "Canceladas", conta: `${canceladas.length}` },
      ];
      return devolver({ titulo: `Vagas de ${rotuloMes(mes)}`, subtitulo: "abertas, concluídas e canceladas no mês", valor: linhas.length, conta, linhas });
    }
    default:
      throw new PedidoInvalido("Indicador desconhecido");
  }
}

// ---------------------------------------------------------------------------------------------
// Complemento manual da vaga (PUT /rh/recrutamento/vagas/:id/complemento).
// ---------------------------------------------------------------------------------------------

export class ComplementoInvalido extends Error {}

const inteiroOpcional = (v: unknown, campo: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 999) throw new ComplementoInvalido(`${campo}: informe um número inteiro de 0 a 999`);
  return v;
};
const simNaoOpcional = (v: unknown, campo: string): boolean | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "boolean") throw new ComplementoInvalido(`${campo}: informe sim, não ou deixe em branco`);
  return v;
};

export interface ComplementoLido {
  propostasFeitas: number | null;
  propostasAceitas: number | null;
  indicacaoInterna: boolean | null;
  preenchidaInternamente: boolean | null;
  admitidoNumcad: number | null;
  observacao: string | null;
}

/** Valida o corpo do PUT (função pura). Aceitas > feitas, número negativo ou tipo errado lançam ComplementoInvalido. */
export function lerComplemento(corpo: unknown): ComplementoLido {
  const b = (typeof corpo === "object" && corpo !== null ? corpo : {}) as Record<string, unknown>;
  const propostasFeitas = inteiroOpcional(b.propostasFeitas, "Propostas feitas");
  const propostasAceitas = inteiroOpcional(b.propostasAceitas, "Propostas aceitas");
  if (propostasAceitas != null && propostasFeitas != null && propostasAceitas > propostasFeitas) throw new ComplementoInvalido("Propostas aceitas não pode passar das propostas feitas");
  if (propostasAceitas != null && propostasFeitas == null) throw new ComplementoInvalido("Informe também as propostas feitas");
  const admitidoNumcad = b.admitidoNumcad === null || b.admitidoNumcad === undefined || b.admitidoNumcad === "" ? null : b.admitidoNumcad;
  if (admitidoNumcad !== null && (typeof admitidoNumcad !== "number" || !Number.isInteger(admitidoNumcad) || admitidoNumcad <= 0)) throw new ComplementoInvalido("Matrícula do admitido: informe um número inteiro");
  const obs = b.observacao;
  if (obs != null && (typeof obs !== "string" || obs.length > 2000)) throw new ComplementoInvalido("Observação: até 2000 caracteres");
  return {
    propostasFeitas,
    propostasAceitas,
    indicacaoInterna: simNaoOpcional(b.indicacaoInterna, "Indicação interna"),
    preenchidaInternamente: simNaoOpcional(b.preenchidaInternamente, "Preenchida internamente"),
    admitidoNumcad: admitidoNumcad as number | null,
    observacao: typeof obs === "string" && obs.trim() ? obs.trim() : null,
  };
}

/**
 * Grava o complemento da vaga. A matrícula do admitido é procurada no HCM (empregados primeiro, na empresa da vaga quando ela é conhecida):
 * sem colaborador, ou com mais de um e nenhum empregado, a matrícula é recusada.
 */
export async function salvarComplemento(vagaId: string, corpo: unknown, usuarioId: number) {
  const dados = lerComplemento(corpo);
  const vaga = await prisma.seniorxVaga.findUnique({ where: { id: vagaId }, select: { id: true, empresaCodigo: true } });
  if (!vaga) return null;

  let admitido: { numemp: number; tipcol: number; numcad: number } | null = null;
  if (dados.admitidoNumcad != null) {
    const achados = await consulta<{ numemp: number; tipcol: number; numcad: number }>(Prisma.sql`
      SELECT c.numemp, c.tipcol, c.numcad FROM hcm_colaboradores c
      WHERE ${SO_A_REGRA} AND c.numcad = ${dados.admitidoNumcad}${vaga.empresaCodigo != null ? Prisma.sql` AND c.numemp = ${vaga.empresaCodigo}` : Prisma.empty}`);
    const empregados = achados.filter((a) => a.tipcol === 1);
    const escolhido = achados.length === 1 ? achados[0] : empregados.length === 1 ? empregados[0] : null;
    if (!escolhido) {
      throw new ComplementoInvalido(achados.length ? `A matrícula ${dados.admitidoNumcad} existe em mais de uma empresa ou tipo: fale com o administrador` : `Matrícula ${dados.admitidoNumcad} não encontrada no HCM`);
    }
    admitido = escolhido;
  }

  const campos = {
    propostasFeitas: dados.propostasFeitas,
    propostasAceitas: dados.propostasAceitas,
    indicacaoInterna: dados.indicacaoInterna,
    preenchidaInternamente: dados.preenchidaInternamente,
    admitidoNumemp: admitido?.numemp ?? null,
    admitidoTipcol: admitido?.tipcol ?? null,
    admitidoNumcad: admitido?.numcad ?? null,
    observacao: dados.observacao,
    atualizadoPor: usuarioId,
  };
  await prisma.seniorxVagaComplemento.upsert({ where: { vagaId }, create: { vagaId, ...campos }, update: campos });
  return { ok: true };
}
