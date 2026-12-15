import { diffCampos, type DiffEntry } from "../audit/registrarEvento";
import { PRIPRO_LABELS, STAPRO_LABELS, priproLabel, staproLabel } from "./propostasDominio";

// Histórico da proposta (Gestão Propostas › Histórico, 15/12/2026). Regras puras (sem banco) de validação do registro novo e do diff dos 4 campos da
// proposta que a tela pode alterar (stapro, pripro, preent, hispro). Nada daqui toca a USU_TE777PROOB do Senior.

export const LIMITE_TEXTO = 4000;
export const LIMITE_RESPONSABILIDADE = 500;
export const LIMITE_HISPRO = 999;

export const TIPOS_ALVO = ["pasta_raiz", "item", "pasta", "atividade"] as const;
export type TipoAlvo = (typeof TIPOS_ALVO)[number];

/** Campos da proposta que o Histórico pode alterar, com o rótulo do diff de auditoria. */
export const CAMPOS_PROPOSTA_HISTORICO: Record<string, string> = {
  stapro: "Status",
  pripro: "Prioridade",
  preent: "Previsão de Entrega",
  hispro: "Histórico",
};

/** Valor pedido para cada campo: a chave ausente = não mexer; `null` = limpar. `preent` é "AAAA-MM-DD". */
export interface CamposPropostaPedidos {
  stapro?: number | null;
  pripro?: number | null;
  preent?: string | null;
  hispro?: string | null;
}

/** Os valores de agora da proposta, no formato do banco (`preent` como Date). */
export interface CamposPropostaAtuais {
  stapro: number | null;
  pripro: number | null;
  preent: Date | null;
  hispro: string | null;
}

export interface AlvoPedido {
  tipoAlvo: TipoAlvo;
  /** Item (`seqite`) quando tipoAlvo = "item"; nó da estrutura (`estruturaAtividadeId`) nos demais. */
  seqite: number | null;
  estruturaAtividadeId: number | null;
}

export interface ConsultorPedido {
  codfor: number;
  responsabilidade: string | null;
}

export interface RegistroPedido {
  tipoId: number;
  texto: string;
  alvos: AlvoPedido[];
  consultores: ConsultorPedido[];
  campos: CamposPropostaPedidos;
}

export type Lido<T> = { ok: true; dados: T } | { ok: false; erro: string };

function inteiro(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}

/** "AAAA-MM-DD" válido (ano >= 2000, para não aceitar o "0002-..." da digitação parcial) -> o mesmo texto; senão null. */
export function lerDataIso(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [ano, mes, dia] = v.split("-").map(Number);
  if (ano < 2000 || ano > 2100) return null;
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia ? v : null;
}

export function lerCamposProposta(entrada: unknown): Lido<CamposPropostaPedidos> {
  if (entrada == null) return { ok: true, dados: {} };
  if (typeof entrada !== "object" || Array.isArray(entrada)) return { ok: false, erro: "Campos da proposta inválidos" };
  const bruto = entrada as Record<string, unknown>;
  const dados: CamposPropostaPedidos = {};
  if ("stapro" in bruto) {
    if (bruto.stapro === null) dados.stapro = null;
    else {
      const n = inteiro(bruto.stapro);
      if (n == null || !(n in STAPRO_LABELS)) return { ok: false, erro: "Status inválido" };
      dados.stapro = n;
    }
  }
  if ("pripro" in bruto) {
    if (bruto.pripro === null) dados.pripro = null;
    else {
      const n = inteiro(bruto.pripro);
      if (n == null || !(n in PRIPRO_LABELS)) return { ok: false, erro: "Prioridade inválida" };
      dados.pripro = n;
    }
  }
  if ("preent" in bruto) {
    if (bruto.preent === null || bruto.preent === "") dados.preent = null;
    else {
      const d = lerDataIso(bruto.preent);
      if (d == null) return { ok: false, erro: "Previsão de entrega inválida (use uma data entre 2000 e 2100)" };
      dados.preent = d;
    }
  }
  if ("hispro" in bruto) {
    if (bruto.hispro === null) dados.hispro = null;
    else if (typeof bruto.hispro !== "string") return { ok: false, erro: "Histórico inválido" };
    else {
      const t = bruto.hispro.trim();
      if (t.length > LIMITE_HISPRO) return { ok: false, erro: `O histórico da proposta aceita até ${LIMITE_HISPRO} caracteres` };
      dados.hispro = t === "" ? null : t;
    }
  }
  return { ok: true, dados };
}

export function lerRegistro(entrada: unknown): Lido<RegistroPedido> {
  const b = (entrada ?? {}) as Record<string, unknown>;
  const tipoId = inteiro(b.tipoId);
  if (tipoId == null) return { ok: false, erro: "Informe o tipo de informação" };

  const texto = typeof b.texto === "string" ? b.texto.trim() : "";
  if (texto === "") return { ok: false, erro: "Descreva a informação do registro" };
  if (texto.length > LIMITE_TEXTO) return { ok: false, erro: `A descrição aceita até ${LIMITE_TEXTO} caracteres` };

  const alvosBrutos = b.alvos == null ? [] : b.alvos;
  if (!Array.isArray(alvosBrutos)) return { ok: false, erro: "Alvos inválidos" };
  const alvos: AlvoPedido[] = [];
  const vistos = new Set<string>();
  for (const a of alvosBrutos) {
    const o = (a ?? {}) as Record<string, unknown>;
    const tipoAlvo = o.tipoAlvo;
    if (!(TIPOS_ALVO as readonly unknown[]).includes(tipoAlvo)) return { ok: false, erro: "Tipo de alvo inválido" };
    const seqite = tipoAlvo === "item" ? inteiro(o.seqite) : null;
    const estruturaAtividadeId = tipoAlvo === "item" ? null : inteiro(o.estruturaAtividadeId);
    if (tipoAlvo === "item" ? seqite == null : estruturaAtividadeId == null) return { ok: false, erro: "Alvo do cronograma inválido" };
    const chave = `${tipoAlvo}:${seqite ?? estruturaAtividadeId}`;
    if (vistos.has(chave)) return { ok: false, erro: "Há alvos do cronograma repetidos" };
    vistos.add(chave);
    alvos.push({ tipoAlvo: tipoAlvo as TipoAlvo, seqite, estruturaAtividadeId });
  }

  const consultoresBrutos = b.consultores == null ? [] : b.consultores;
  if (!Array.isArray(consultoresBrutos)) return { ok: false, erro: "Consultores inválidos" };
  const consultores: ConsultorPedido[] = [];
  const codfors = new Set<number>();
  for (const c of consultoresBrutos) {
    const o = (c ?? {}) as Record<string, unknown>;
    const codfor = inteiro(o.codfor);
    if (codfor == null) return { ok: false, erro: "Consultor inválido" };
    if (codfors.has(codfor)) return { ok: false, erro: "Há consultores repetidos" };
    codfors.add(codfor);
    const resp = typeof o.responsabilidade === "string" ? o.responsabilidade.trim() : "";
    if (resp.length > LIMITE_RESPONSABILIDADE) return { ok: false, erro: `A responsabilidade aceita até ${LIMITE_RESPONSABILIDADE} caracteres` };
    consultores.push({ codfor, responsabilidade: resp === "" ? null : resp });
  }

  const campos = lerCamposProposta(b.campos);
  if (!campos.ok) return campos;
  return { ok: true, dados: { tipoId, texto, alvos, consultores, campos: campos.dados } };
}

/** "AAAA-MM-DD" do `Date` @db.Date (meia-noite UTC). */
export function dataParaIso(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

function dataBr(iso: string | null): string {
  if (!iso) return "—";
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

export interface AlteracaoDoHistorico extends DiffEntry {
  /** O de/para já em texto de gente (ex.: "Novo" -> "Iniciada"; data como dd/mm/aaaa). */
  deRotulo: string;
  paraRotulo: string;
}

function textoDoCampo(campo: string, valor: unknown): string {
  if (valor == null || valor === "") return "—";
  if (campo === "stapro") return staproLabel(valor as number);
  if (campo === "pripro") return priproLabel(valor as number);
  if (campo === "preent") return dataBr(valor as string);
  return String(valor);
}

/**
 * O Senior guarda "vazio" de jeito próprio: status e prioridade 0 (fora do domínio), data 31/12/1900 e histórico só com espaço. Para a tela e para o diff
 * isso tudo é "não informado" (null), senão aparece "Status 0" e uma data de 1900.
 */
export function normalizarCamposAtuais(atuais: CamposPropostaAtuais): CamposPropostaAtuais {
  const hispro = atuais.hispro?.trim() ?? "";
  return {
    stapro: atuais.stapro != null && atuais.stapro in STAPRO_LABELS ? atuais.stapro : null,
    pripro: atuais.pripro != null && atuais.pripro in PRIPRO_LABELS ? atuais.pripro : null,
    preent: atuais.preent != null && atuais.preent.getUTCFullYear() >= 2000 ? atuais.preent : null,
    hispro: hispro === "" ? null : hispro,
  };
}

/**
 * Só o que MUDOU entre o valor de agora e o pedido (campo ausente no pedido = não mexe). `preent` é comparado como "AAAA-MM-DD" para não depender de
 * fuso. Devolve também o que gravar na proposta (`novos`, com `preent` como Date à meia-noite UTC, o que o Prisma espera para @db.Date).
 */
export function diffCamposProposta(
  atuais: CamposPropostaAtuais,
  pedidos: CamposPropostaPedidos,
): { alteracoes: Record<string, AlteracaoDoHistorico>; novos: Record<string, number | string | Date | null>; algumaMudanca: boolean } {
  const normalizados = normalizarCamposAtuais(atuais);
  const antes = { stapro: normalizados.stapro, pripro: normalizados.pripro, preent: dataParaIso(normalizados.preent), hispro: normalizados.hispro };
  const depois: Record<string, unknown> = { ...antes };
  for (const campo of Object.keys(CAMPOS_PROPOSTA_HISTORICO)) {
    if (campo in pedidos) depois[campo] = (pedidos as Record<string, unknown>)[campo] ?? null;
  }
  const { alteracoes: brutas, algumaMudanca } = diffCampos(CAMPOS_PROPOSTA_HISTORICO, antes, depois);
  const alteracoes: Record<string, AlteracaoDoHistorico> = {};
  const novos: Record<string, number | string | Date | null> = {};
  for (const [campo, e] of Object.entries(brutas)) {
    alteracoes[campo] = { ...e, deRotulo: textoDoCampo(campo, e.de), paraRotulo: textoDoCampo(campo, e.para) };
    novos[campo] = campo === "preent" ? (e.para ? new Date(`${e.para as string}T00:00:00.000Z`) : null) : (e.para as number | string | null);
  }
  return { alteracoes, novos, algumaMudanca };
}
