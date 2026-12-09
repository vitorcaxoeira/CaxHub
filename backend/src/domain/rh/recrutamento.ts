import { prisma } from "../../db/prisma";

// Painel "Recrutamento" do RH: lê só o espelho local da Senior X (seniorx_*), nunca a API ao vivo. Não depende do filtro do HCM (período,
// tipo de colaborador): as vagas são da empresa toda e o recorte é feito na própria tela. Sem nenhum dado pessoal de candidato (a leitura de
// candidatos ainda não foi construída): só vaga, solicitante, recrutador e contagens.

const DIA_MS = 24 * 60 * 60 * 1000;

export interface VagaRecrutamento {
  id: string;
  codigo: number;
  titulo: string;
  local: string | null;
  situacao: string;
  motivo: string | null;
  solicitante: string | null;
  recrutador: string | null;
  cargo: string | null;
  empresa: string | null;
  filial: string | null;
  departamento: string | null;
  vagas: number;
  preenchidas: number;
  inscritos: number;
  triados: number;
  sla: string | null;
  naoLidas: number;
  diasSuspensa: number | null;
  pcd: boolean;
  bancoTalentos: boolean;
  abertaEm: string | null;
  admissaoPrevista: string | null;
  concluidaEm: string | null;
  diasEmAberto: number | null;
  etapas: { id: string; nome: string | null; ordem: number | null; tipo: string | null }[];
  semDetalhe: boolean;
  removidaEmSenior: boolean;
  suspensoes: { quando: string | null; suspensa: boolean; tipo: string | null; comentario: string | null }[];
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Dias entre a abertura e a conclusão (vaga fechada) ou entre a abertura e agora (vaga aberta). */
export function diasDaVaga(abertaEm: Date | null, concluidaEm: Date | null, agora: Date): number | null {
  if (!abertaEm) return null;
  const fim = concluidaEm ?? agora;
  return Math.max(0, Math.floor((fim.getTime() - abertaEm.getTime()) / DIA_MS));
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

export async function recrutamento(agora = new Date()) {
  const [vagas, indicadores, tempo, fotos, requisicoes, ultimaVaga, ultimaFoto] = await Promise.all([
    prisma.seniorxVaga.findMany({ include: { interrupcoes: { orderBy: { quando: "asc" } } }, orderBy: [{ abertaEm: "desc" }, { codigo: "desc" }] }),
    prisma.seniorxIndicadorMes.findMany({ orderBy: [{ ano: "asc" }, { mes: "asc" }] }),
    prisma.seniorxTempoContratacao.findMany({ orderBy: { inicio: "asc" } }),
    prisma.seniorxFotoDiaria.findMany({ orderBy: { data: "desc" }, take: 90 }),
    prisma.seniorxRequisicao.findMany({ orderBy: { criadaEm: "desc" } }),
    prisma.seniorxVaga.aggregate({ _max: { sincronizadoEm: true } }),
    prisma.seniorxFotoDiaria.aggregate({ _max: { sincronizadoEm: true } }),
  ]);

  const lista: VagaRecrutamento[] = vagas.map((v) => ({
    id: v.id,
    codigo: v.codigo,
    titulo: v.titulo,
    local: v.local,
    situacao: v.situacao,
    motivo: v.motivo,
    solicitante: v.solicitante,
    recrutador: v.recrutadorNome,
    cargo: v.cargo,
    empresa: v.empresa,
    filial: v.filial,
    departamento: v.departamento,
    vagas: v.vagas,
    preenchidas: v.preenchidas,
    inscritos: v.inscritos,
    triados: v.triados,
    sla: v.sla,
    naoLidas: v.naoLidas,
    diasSuspensa: v.diasSuspensa,
    pcd: v.pcd,
    bancoTalentos: v.bancoTalentos,
    abertaEm: iso(v.abertaEm),
    admissaoPrevista: iso(v.admissaoPrevista),
    concluidaEm: iso(v.concluidaEm),
    diasEmAberto: diasDaVaga(v.abertaEm, v.concluidaEm, agora),
    etapas: etapasDaVaga(v.etapas),
    semDetalhe: v.semDetalhe,
    removidaEmSenior: v.removidaEmSenior != null,
    suspensoes: v.interrupcoes.map((i) => ({ quando: iso(i.quando), suspensa: i.suspensa, tipo: i.tipo, comentario: i.comentario })),
  }));

  // Só as vagas que ainda existem na Senior entram nas contagens por situação.
  const vivas = lista.filter((v) => !v.removidaEmSenior);
  const porSituacao = { IN_PROGRESS: 0, SUSPENDED: 0, FINALIZED: 0, CANCELED: 0 } as Record<string, number>;
  for (const v of vivas) porSituacao[v.situacao] = (porSituacao[v.situacao] ?? 0) + 1;

  const abertas = vivas.filter((v) => v.situacao === "IN_PROGRESS" || v.situacao === "SUSPENDED");
  const fechadas = vivas.filter((v) => v.situacao === "FINALIZED" && v.diasEmAberto != null);
  const medio = fechadas.length ? fechadas.reduce((s, v) => s + (v.diasEmAberto ?? 0), 0) / fechadas.length : null;

  const foto = fotos[0] ?? null;
  const ultima = [ultimaVaga._max.sincronizadoEm, ultimaFoto._max.sincronizadoEm].filter((d): d is Date => d != null).sort((a, b) => b.getTime() - a.getTime())[0];

  return {
    sincronizadoEm: iso(ultima),
    kpis: {
      vagasAbertas: foto?.vagasAbertas ?? abertas.length,
      aumentoQuadro: foto?.aumentoQuadro ?? null,
      substituicao: foto?.substituicao ?? null,
      curriculos: foto?.curriculos ?? null,
      curriculosIncompletos: foto?.curriculosIncompletos ?? null,
      posicoesEmAberto: abertas.reduce((s, v) => s + Math.max(v.vagas - v.preenchidas, 0), 0),
      inscritosNasAbertas: abertas.reduce((s, v) => s + v.inscritos, 0),
      tempoMedioDeVagaFechadaDias: medio,
      totalDeVagas: vivas.length,
      dataDaFoto: foto ? foto.data.toISOString().slice(0, 10) : null,
    },
    porSituacao,
    indicadoresMes: indicadores.map((i) => ({ ano: i.ano, mes: i.mes, abertas: i.abertas, fechadas: i.fechadas, canceladas: i.canceladas, saldo: i.saldo })),
    tempoContratacao: tempo.map((t) => ({ inicio: t.inicio.toISOString().slice(0, 10), fim: t.fim.toISOString().slice(0, 10), rotulo: t.rotulo, dias: Number(t.dias) })),
    fotos: fotos
      .slice()
      .reverse()
      .map((f) => ({
        data: f.data.toISOString().slice(0, 10),
        vagasAbertas: f.vagasAbertas,
        curriculos: f.curriculos,
        curriculosIncompletos: f.curriculosIncompletos,
        emAndamento: f.emAndamento,
        suspensas: f.suspensas,
      })),
    vagas: lista,
    requisicoes: requisicoes.map((r) => ({
      id: r.id,
      solicitante: r.solicitante,
      cargo: r.cargo,
      motivo: r.motivo,
      status: r.status,
      criadaEm: iso(r.criadaEm),
      sequenciaVaga: r.sequenciaVaga,
    })),
  };
}
