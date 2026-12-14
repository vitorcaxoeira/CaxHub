// Plano de Evolução Profissional e Eficiência (consultores PJ) — tipos da API (routes/planoEvolucao.ts) e formatadores.
// Horas chegam em MINUTOS, como no resto do Painel de Eficiência (use hh/hn de ./eficiencia). Datas, como "AAAA-MM-DD".
import type { Tom } from "./eficiencia";

export type StatusCiclo = "rascunho" | "publicado" | "encerrado";

export interface IndicadorCiclo {
  chave: string;
  rotulo: string;
  descricao: string;
  tipo: "automatico" | "manual";
  peso: number;
  meta: number | null;
  ativo: boolean;
  ordem: number;
}

export interface CicloDto {
  id: number;
  ano: number;
  semestre: number;
  rotulo: string;
  inicio: string;
  fim: string;
  status: StatusCiclo;
  editavel: boolean;
  metaEficienciaGlobal: number | null;
  departamentosArea: number[];
  departamentosAreaRotulos: string[];
  amostraMinimaHoras: number;
  notaMinimaEficienciaIndividual: number;
  certificacoesExigidas: string | null;
  atividadesElegiveisClientes: string | null;
  corteEvidencias: string;
  apuracaoAte: string;
  devolutivaEm: string;
  contestacaoAte: string;
  publicadoEm: string | null;
  indicadores: IndicadorCiclo[];
  pendenciasPublicacao: string[];
}

export interface CiclosResposta {
  hoje: string;
  atualId: number | null;
  /** Admin do Plano (admin ou gestor da Consultoria ERP/HCM): cadastra e ajusta tudo, com valores em R$. */
  podeEditar: boolean;
  ciclos: CicloDto[];
  indicadoresDisponiveis: { chave: string; rotulo: string; tipo: string; descricao: string }[];
  departamentos: { valor: number; rotulo: string }[];
  motivosValorBase: { chave: string; rotulo: string }[];
}

export interface ResultadoCicloDto {
  status: "cumprido" | "descumprido" | "nao_apurado";
  statusRotulo: string;
  motivos: string[];
  pontuacaoBp: number;
  reforcadorBp: number;
  percentualBp: number;
  percentualRotulo: string;
  cicloNaSequencia: number | null;
  efetivou: boolean;
  /** R$ por hora. Só vem para o admin e para o próprio consultor. */
  valorHora?: number;
}

export interface ProjecaoDto {
  comGlobal: ResultadoCicloDto;
  semGlobal: ResultadoCicloDto;
}

export interface PreviaIndicador {
  horasMin: number;
  indice: number | null;
  meta: number | null;
  atingiu: boolean | null;
  semBase: boolean;
}

export interface PreviaConsultorDto {
  id: number;
  codfor: number;
  nome: string;
  produtividade: PreviaIndicador & { dentroMin: number; acimaMin: number; itens: number };
  online: PreviaIndicador & { onlineMin: number };
  cronograma: { itens: number; comData: number; noPrazo: number; indice: number | null; meta: number | null; atingiu: boolean | null; semBase: boolean };
  eficienciaIndividual: { cumpriu: boolean | null; pontos: number; base: number; nota: number | null; semBase: string[] };
  pendentes: string[];
  valorHoraBase?: number | null;
  projecao: ProjecaoDto | null;
}

export interface PreviaGlobalDto {
  orcadoMin: number;
  executadoMin: number;
  itens: number;
  itensSemHora: number;
  indice: number | null;
  meta: number | null;
  atingiu: boolean | null;
  semBase: boolean;
}

export interface PreviaResposta {
  calculadoEm: string;
  ciclo: CicloDto;
  mostraValores: boolean;
  escopo: "admin" | "gestor";
  global: PreviaGlobalDto;
  consultores: PreviaConsultorDto[];
}

export interface HistoricoBase {
  id: number;
  valorHoraBase: number;
  desde: string;
  motivo: string;
  motivoRotulo: string;
  observacao: string | null;
}

export interface ParticipanteDto {
  id: number;
  codfor: number;
  nome: string;
  departamento: string | null;
  dataAdesao: string;
  primeiroCicloInicio: string;
  versaoRegulamento: string;
  ciclosConsecutivosAntes: number;
  status: "ativo" | "encerrado";
  encerradoEm: string | null;
  motivoEncerramento: string | null;
  valorHoraBase?: number | null;
  /** Quando o valor cadastrado ainda não vale (começa no futuro), a data em que passa a valer. */
  valorHoraBaseDesde?: string | null;
  valorHoraBaseVigente?: boolean;
  /** Valor-hora do contrato (o da Home), sugerido ao lançar um novo valor base. Só vem para participante ativo com contrato. */
  valorHoraContrato?: number | null;
  /** Um único lançamento, diferente do contrato: o histórico oferece o ajuste para o valor do contrato. */
  podeCorrigirBase?: boolean;
  historicoBase?: HistoricoBase[];
}

export interface ParticipantesResposta {
  mostraValores: boolean;
  participantes: ParticipanteDto[];
}

/** GET /plano-evolucao/participantes/opcoes: departamentos da área do ciclo atual, cada um com os integrantes ativos (regra da alocação). */
export interface OpcoesAdesao {
  ciclo: { id: number; rotulo: string } | null;
  departamentos: { depexe: number; rotulo: string; integrantes: { codfor: number; nome: string; fotoUrl: string | null; jaNoPlano: boolean; valorHora: number | null }[] }[];
}

export interface MeuPlanoResposta {
  participante: {
    dataAdesao: string;
    primeiroCicloInicio: string;
    versaoRegulamento: string;
    status: string;
    ciclosConsecutivosAntes: number;
    historicoBase: HistoricoBase[];
  };
  ciclo: CicloDto | null;
  calculadoEm?: string;
  global?: PreviaGlobalDto;
  consultor?: PreviaConsultorDto | null;
  aviso: string | null;
  /** Resultados já devolvidos (apuração em "devolutiva" ou "encerrado"), do mais recente ao mais antigo. */
  historico: HistoricoResultadoDto[];
}

export interface HistoricoResultadoDto {
  apuracaoId: number;
  cicloRotulo: string;
  inicio: string;
  fim: string;
  status: StatusApuracao;
  statusRotulo: string;
  statusCiclo: "cumprido" | "descumprido" | "nao_apurado" | null;
  percentualBp: number | null;
  valorHora: number | null;
  efetivou: boolean;
  devolutivaEm: string | null;
  contestacao: { recebidaEm: string | null; texto: string } | null;
  desfecho: { resultado: string; texto: string | null } | null;
}

// ---------------------------------------------------------------- apuração (Fase 2)

export type StatusApuracao = "rascunho" | "apurado" | "devolutiva" | "encerrado";
export type TomMemoria = "ok" | "bad" | "warn" | "off";

export interface LancamentosDto {
  contratoAtivoNoCiclo: boolean;
  cicloCompleto: boolean;
  interrupcaoDias: number;
  interrupcaoInicio?: string | null;
  interrupcaoFim?: string | null;
  competenciasPct: number | null;
  certificacoesCumpriu: boolean | null;
  clientesMedia: number | null;
  clientesRespostas: number | null;
  caseCumpriu: boolean | null;
  eficienciaIndividualDecisao: boolean | null;
  manuais: { chave: string; atingiu: boolean | null }[];
}

export type ChaveObservacao = "competencias" | "certificacoes" | "clientes" | "case" | "eficiencia" | "geral";

export interface IndicadorApuradoDto {
  chave: string;
  rotulo: string;
  tipo: "automatico" | "manual";
  peso: number;
  meta: number | null;
  valor: number | null;
  atingiu: boolean | null;
  semBase: boolean;
  origem: "automatico" | "gestor";
}

export interface LinhaMemoria {
  rotulo: string;
  valor: string;
  detalhe?: string;
  tom?: TomMemoria;
}
export interface SecaoMemoria {
  titulo: string;
  nota?: string;
  linhas: LinhaMemoria[];
}
export interface MemoriaDeCalculoDto {
  titulo: string;
  consultor: string;
  ciclo: string;
  periodo: string;
  apuradoEm: string;
  resumo: string;
  secoes: SecaoMemoria[];
  formula: string;
}

export interface ApuracaoListaItem {
  participanteId: number;
  codfor: number;
  nome: string;
  departamento: string | null;
  apuracaoId: number | null;
  status: StatusApuracao | "nao_iniciada";
  statusRotulo: string;
  pendentes: { chave: string; rotulo: string }[];
  statusCiclo: "cumprido" | "descumprido" | "nao_apurado" | null;
  percentualBp: number | null;
  efetivou: boolean;
  devolutivaEm: string | null;
  contestacaoPendente: boolean;
  /** Prazo de resposta (10 dias corridos) da contestação aberta; null sem contestação aberta. */
  contestacaoPrazo: SituacaoPrazoDto | null;
  /** Só o admin recebe. */
  valorHora?: number | null;
}

export interface GlobalFechadoDto {
  orcadoMin: number;
  executadoMin: number;
  itens: number;
  itensSemHora: number;
  indice: number | null;
  meta: number | null;
  atingiu: boolean | null;
  semBase: boolean;
  calculadoEm: string;
}

export interface ApuracaoListaResposta {
  ciclo: CicloDto;
  mostraValores: boolean;
  global: GlobalFechadoDto | null;
  globalAgora: { orcadoMin: number; executadoMin: number; itens: number; itensSemHora: number; indice: number | null; atingiu: boolean | null; semBase: boolean };
  podeFecharGlobal: boolean;
  abreEm: string;
  participantes: ApuracaoListaItem[];
}

export interface ApuracaoDetalheResposta {
  ciclo: CicloDto;
  mostraValores: boolean;
  participante: { id: number; codfor: number; nome: string; departamento: string | null; primeiroCicloInicio: string };
  apuracao: {
    id: number | null;
    status: StatusApuracao;
    statusRotulo: string;
    lancamentos: LancamentosDto;
    observacoes: Partial<Record<ChaveObservacao, string>>;
    avaliacoesClientes: AvaliacoesClientesDto;
    lancadoEm: string | null;
    indicadores: IndicadorApuradoDto[];
    eficienciaIndividual: { cumpriu: boolean | null; nota: number | null; semBase: boolean | string[]; decisaoManual: boolean };
    pendentes: { chave: string; rotulo: string }[];
    apuradoEm: string | null;
    resultado: {
      statusCiclo: "cumprido" | "descumprido" | "nao_apurado";
      pontuacaoBp: number;
      reforcadorBp: number;
      percentualBp: number;
      efetivou: boolean;
      motivos: string[];
      consecutivosAntes: number;
      consecutivosDepois: number;
      valorHora?: number;
      valorHoraBase?: number;
    } | null;
    devolutiva: { em: string; observacao: string | null; contestarAte: SituacaoPrazoDto } | null;
    contestacao: { recebidaEm: string | null; texto: string; resposta: SituacaoPrazoDto | null } | null;
    /** Calendário deste consultor: o do ciclo, prorrogado quando a interrupção formal passa de 30 dias. */
    calendario: { abertura: string; corteEvidencias: string; apuracaoAte: string; devolutivaEm: string; contestacaoAte: string; encerramento: string };
    prorrogadoPorInterrupcao: boolean;
    desfecho: { resultado: "mantida" | "procedente"; texto: string | null; em: string | null } | null;
    encerradoEm: string | null;
    revisoes: number;
  };
  global: GlobalFechadoDto | null;
  bloqueios: string[];
  podeApurar: boolean;
  estadoAntes: { consecutivos: number; valorHoraBase?: number | null; temBase: boolean };
  memoria: MemoriaDeCalculoDto | null;
}

export interface MemoriaResposta {
  id: number;
  status: StatusApuracao;
  statusRotulo: string;
  mostraValores: boolean;
  devolutivaEm: string | null;
  contestacao: { recebidaEm: string | null; texto: string } | null;
  desfecho: { resultado: string; texto: string | null } | null;
  memoria: MemoriaDeCalculoDto;
}

export const rotuloStatusApuracao: Record<StatusApuracao | "nao_iniciada", string> = {
  nao_iniciada: "Não iniciada",
  rascunho: "Em lançamento",
  apurado: "Apurado",
  devolutiva: "Devolutiva feita",
  encerrado: "Encerrado",
};

export const tomDoStatusApuracao = (s: StatusApuracao | "nao_iniciada"): Tom => (s === "encerrado" ? "ok" : s === "devolutiva" ? "warn" : s === "apurado" ? "warn" : "off");
export const rotuloSituacaoCiclo = (s: "cumprido" | "descumprido" | "nao_apurado" | null) => (s === "cumprido" ? "Cumprido" : s === "descumprido" ? "Descumprido" : s === "nao_apurado" ? "Não apurado" : "—");
export const tomDaSituacaoCiclo = (s: "cumprido" | "descumprido" | "nao_apurado" | null): Tom => (s === "cumprido" ? "ok" : s === "descumprido" ? "bad" : "off");

// ---------------------------------------------------------------- apresentação

/** Rótulo de cada requisito/motivo que a API devolve. */
export const ROTULO_REQUISITO: Record<string, string> = {
  competencias: "Avaliação de Competências (mínimo 80%)",
  certificacoes: "Certificações Técnicas",
  avaliacaoClientes: "Avaliação de Clientes",
  caseTecnico: "Case Técnico",
  eficienciaIndividual: "Eficiência Individual",
  global: "Eficiência Global da área",
  contrato: "Contrato ativo no ciclo",
  ciclo_incompleto: "Ciclo completo (6 meses)",
};

/** Verdadeiro = no alvo, falso = fora, null = sem base ainda. */
export const tomDaMeta = (atingiu: boolean | null): Tom => (atingiu == null ? "off" : atingiu ? "ok" : "bad");

const nf1 = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nfMoeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 83,3% a partir de um número já em % (0 a 100). */
export const pctNum = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? "—" : `${nf1.format(x)}%`);
/** R$ 1.234,50 */
export const brl2 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : nfMoeda.format(v));
/** "5,5%" a partir de pontos-base (550). */
export const pctBp = (bp: number) => `${(bp / 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`;

export const dataBr = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");

export const rotuloStatusCiclo: Record<StatusCiclo, string> = { rascunho: "Rascunho", publicado: "Publicado", encerrado: "Encerrado" };

/** Os 10 ciclos da matriz do regulamento (item 7.3): pontuação + reforçador, com e sem o requisito global. */
export function matrizDoRegulamento(base = 100): { ciclo: number; reforcador: number; comGlobal: { pct: number; valor: number }; semGlobal: { pct: number; valor: number } }[] {
  return Array.from({ length: 10 }, (_, i) => {
    const reforcador = 0.5 * i;
    const comGlobal = 5 + reforcador;
    const semGlobal = 4 + reforcador;
    const valor = (p: number) => Math.round((base * 100 * (100 + p)) / 100) / 100;
    return { ciclo: i + 1, reforcador, comGlobal: { pct: comGlobal, valor: valor(comGlobal) }, semGlobal: { pct: semGlobal, valor: valor(semGlobal) } };
  });
}

// ---------------------------------------------------------------- Avaliação de Clientes por link (6.2.1)

/** Prazo em dias corridos: `diasRestantes` 0 = vence hoje, negativo = venceu há tantos dias. */
export interface SituacaoPrazoDto {
  prazo: string;
  diasRestantes: number;
  vencido: boolean;
}

export type EstadoAvaliacao = "gerado" | "respondido" | "cancelado" | "expirado";

export interface AvaliacaoFormularioDto {
  id: number;
  codemp: number;
  codpro: number;
  cliente: string | null;
  atendimento: string | null;
  estado: EstadoAvaliacao;
  criadoEm: string;
  expiraEm: string;
  respondidoEm: string | null;
  /** Só nos respondidos. O comentário é qualitativo: aparece na devolutiva e não entra na média. */
  notas?: (number | null)[];
  comentario?: string | null;
}

export interface AvaliacoesClientesDto {
  resumo: { respostas: number; media: number | null; abertos: number };
  formularios: AvaliacaoFormularioDto[];
}

export interface AtendimentoAvaliavelDto {
  codemp: number;
  codpro: number;
  codcli: number;
  cliente: string | null;
  descricao: string | null;
}

export const rotuloEstadoAvaliacao: Record<EstadoAvaliacao, string> = {
  gerado: "Aguardando o cliente",
  respondido: "Respondido",
  cancelado: "Cancelado",
  expirado: "Expirado",
};

// ---------------------------------------------------------------- anexos de evidência (11.2)

export type CategoriaAnexo = "certificado" | "case" | "aprovacao_case" | "competencias";

export interface AnexoEvidenciaDto {
  id: number;
  categoria: CategoriaAnexo;
  categoriaRotulo: string;
  nomeArquivo: string;
  tamanhoBytes: number;
  enviadoEm: string;
  enviadoPeloConsultor: boolean;
}

export interface EstadoAnexosDto {
  anexos: AnexoEvidenciaDto[];
  /** Corte de evidências (D+150) deste consultor, já prorrogado quando há interrupção formal acima de 30 dias. */
  corteEvidencias: string;
  prazoEncerrado: boolean;
  apuracaoFechada: boolean;
  /** Categorias que esta pessoa pode anexar agora (vazio = trancado). */
  categoriasPermitidas: CategoriaAnexo[];
  /** O que falta anexar para os lançamentos feitos valerem. */
  faltando: string[];
}

export const rotuloCategoriaAnexo: Record<CategoriaAnexo, string> = {
  certificado: "Certificado Senior",
  case: "Case Técnico (documento e apresentação)",
  aprovacao_case: "Aprovação do case pelo gestor",
  competencias: "Avaliação de Competências",
};
