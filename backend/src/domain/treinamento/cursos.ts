// Treinamentos e custos (Treinamento › Treinamentos, fase 2). Funções PURAS: validação do que a tela manda, valor/hora sugerido e as contas
// de custo. A rota (routes/treinamento.ts) busca as linhas e chama aqui.
//
// Contas, as mesmas da tabela "Custo Real dos Treinamentos" da planilha Indicadores DHO:
//  - custo das horas do participante = horas × valor/hora (o ajustado pelo DHO vale por cima do sugerido; sem horas ou sem valor = 0);
//  - valor do curso = inscrição + viagem (uma vez por curso, não por participante);
//  - investimento = Σ custo das horas + valor do curso.
// Quando o painel filtra pessoas, o valor do curso entra RATEADO igual entre os participantes (cada um carrega 1/n), para o total por
// filtro não contar o curso inteiro por pessoa.

export type Modalidade = "presencial" | "online";
export const MODALIDADES: Modalidade[] = ["presencial", "online"];
export const MODALIDADE_ROTULO: Record<Modalidade, string> = { presencial: "Presencial", online: "Online" };

/** Horas do mês para o CLT quando o parâmetro de custo `horas_mes` não está configurado (44 h semanais). */
export const HORAS_MES_PADRAO = 220;

export class CursoInvalido extends Error {}

export interface DadosCurso {
  nome: string;
  modalidade: Modalidade;
  ano: number;
  inicio: string | null;
  fim: string | null;
  cargaHoraria: number | null;
  valorInscricao: number;
  valorViagem: number;
  notaFiscal: string | null;
  observacao: string | null;
}

export interface DadosParticipante {
  colaborador: { numemp: number; tipcol: number; numcad: number };
  horas: number | null;
  valorHoraAjustado: number | null;
  concluido: boolean;
  observacao: string | null;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;

function texto(v: unknown, campo: string, max: number, obrigatorio = false): string | null {
  if (v == null || (typeof v === "string" && !v.trim())) {
    if (obrigatorio) throw new CursoInvalido(`Informe ${campo}.`);
    return null;
  }
  if (typeof v !== "string") throw new CursoInvalido(`${campo} inválido.`);
  const t = v.trim();
  if (t.length > max) throw new CursoInvalido(`${campo} passa de ${max} caracteres.`);
  return t;
}

/** Número ≥ 0 (aceita "1.234,56" e "1234.56"); vazio = null. */
export function numero(v: unknown, campo: string): number | null {
  if (v == null || v === "") return null;
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string") {
    const t = v.replace(/R\$|\s/g, "");
    n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  } else n = NaN;
  if (!Number.isFinite(n) || n < 0) throw new CursoInvalido(`${campo} inválido.`);
  return Math.round(n * 10000) / 10000;
}

function data(v: unknown, campo: string): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !DATA.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new CursoInvalido(`${campo} inválida.`);
  return v;
}

export function lerCurso(b: Record<string, unknown> | null | undefined): DadosCurso {
  const c = b ?? {};
  const modalidade = c.modalidade;
  if (!MODALIDADES.includes(modalidade as Modalidade)) throw new CursoInvalido("Escolha a modalidade: presencial ou online.");
  const inicio = data(c.inicio, "Data de início");
  const fim = data(c.fim, "Data de fim");
  if (inicio && fim && fim < inicio) throw new CursoInvalido("A data de fim é anterior à de início.");
  const anoInformado = c.ano == null || c.ano === "" ? null : Number(c.ano);
  const ano = inicio ? Number(inicio.slice(0, 4)) : anoInformado;
  if (ano == null || !Number.isInteger(ano) || ano < 2000 || ano > 2100) throw new CursoInvalido("Informe o ano ou a data de início.");
  return {
    nome: texto(c.nome, "o nome do curso", 255, true)!,
    modalidade: modalidade as Modalidade,
    ano,
    inicio,
    fim,
    cargaHoraria: numero(c.cargaHoraria, "Carga horária"),
    valorInscricao: numero(c.valorInscricao, "Valor da inscrição") ?? 0,
    valorViagem: numero(c.valorViagem, "Despesas de viagem") ?? 0,
    notaFiscal: texto(c.notaFiscal, "Nota fiscal", 60),
    observacao: texto(c.observacao, "Observação", 1000),
  };
}

/** "numemp:tipcol:numcad" do seletor de colaborador. */
export function lerParticipante(b: Record<string, unknown> | null | undefined, lerChave: (v: unknown) => { numemp: number; tipcol: number; numcad: number } | null): DadosParticipante {
  const p = b ?? {};
  const colaborador = lerChave(p.colaborador);
  if (!colaborador) throw new CursoInvalido("Escolha o colaborador.");
  return {
    colaborador,
    horas: numero(p.horas, "Horas"),
    valorHoraAjustado: numero(p.valorHoraAjustado, "Valor/hora"),
    concluido: p.concluido === undefined ? true : p.concluido === true || p.concluido === "true",
    observacao: texto(p.observacao, "Observação", 500),
  };
}

export interface FontesValorHora {
  /** consultor_custo_hora do mês (ou o último antes dele), quando o colaborador é consultor vinculado. */
  custoConsultor: { valor: number; competencia: string; origem: string } | null;
  /** Salário do HCM (valsal) e o tipo (tipsal: 1 = mensalista, 2 = horista; outro tipo não vira sugestão). */
  salario: { valor: number; tipsal: number | null } | null;
  horasMes: number | null;
}

/** Valor/hora sugerido e a explicação da origem; null quando não há fonte. */
export function valorHoraSugerido(f: FontesValorHora): { valor: number; origem: string } | null {
  if (f.custoConsultor && f.custoConsultor.valor > 0) {
    const [a, m] = f.custoConsultor.competencia.slice(0, 7).split("-");
    return { valor: quatroCasas(f.custoConsultor.valor), origem: `Custo-hora do consultor (${f.custoConsultor.origem === "pj_contrato" ? "contrato PJ" : f.custoConsultor.origem}, ${m}/${a})` };
  }
  const sal = f.salario;
  if (sal && sal.valor > 0 && sal.tipsal === 2) return { valor: quatroCasas(sal.valor), origem: "Salário-hora do HCM (horista)" };
  if (sal && sal.valor > 0 && sal.tipsal === 1) {
    const horas = f.horasMes && f.horasMes > 0 ? f.horasMes : HORAS_MES_PADRAO;
    return { valor: quatroCasas(sal.valor / horas), origem: `Salário do HCM ÷ ${horas} h do mês` };
  }
  return null;
}

const quatroCasas = (v: number) => Math.round(v * 10000) / 10000;
const centavos = (v: number) => Math.round(v * 100) / 100;

export interface ParticipanteCusto {
  horas: number | null;
  valorHoraSugerido: number | null;
  valorHoraAjustado: number | null;
}

export const valorHoraDe = (p: ParticipanteCusto): number | null => p.valorHoraAjustado ?? p.valorHoraSugerido ?? null;

export const custoDasHoras = (p: ParticipanteCusto): number => {
  const v = valorHoraDe(p);
  return p.horas != null && v != null ? centavos(p.horas * v) : 0;
};

export interface CursoCusto {
  valorInscricao: number;
  valorViagem: number;
  participantes: ParticipanteCusto[];
}

export function custoDoCurso(c: CursoCusto) {
  const valorCurso = centavos(c.valorInscricao + c.valorViagem);
  const horas = c.participantes.reduce((s, p) => s + (p.horas ?? 0), 0);
  const custoHoras = centavos(c.participantes.reduce((s, p) => s + custoDasHoras(p), 0));
  const pendentes = c.participantes.filter((p) => p.horas == null || valorHoraDe(p) == null).length;
  return { valorCurso, horas: Math.round(horas * 100) / 100, custoHoras, investimento: centavos(custoHoras + valorCurso), pendentes };
}

/** Parte do valor do curso que cabe a um participante (rateio igual). Curso sem participante: 0 (o valor só entra sem filtro de pessoa). */
export const rateioDoCurso = (c: Pick<CursoCusto, "valorInscricao" | "valorViagem">, nParticipantes: number) =>
  nParticipantes > 0 ? (c.valorInscricao + c.valorViagem) / nParticipantes : 0;
