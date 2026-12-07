// Plano de Evolução Profissional e Eficiência — Avaliação de Clientes por formulário (itens 6.2.1 e 6.2.2). Funções PURAS.
// O cliente responde 5 perguntas fixas com nota de 0 a 10; o campo aberto é qualitativo e NÃO entra na conta.
// Média = soma de TODAS as notas ÷ (5 × formulários respondidos). Não é média de médias (aqui são equivalentes, pois todo formulário tem 5 notas,
// mas a conta é feita sobre as notas para nunca depender disso).
import { createHash, randomBytes } from "crypto";

export const PERGUNTAS_AVALIACAO: readonly { numero: number; dimensao: string; texto: string }[] = [
  { numero: 1, dimensao: "Domínio técnico", texto: "O consultor demonstrou domínio do módulo e respondeu às dúvidas da sua equipe com segurança?" },
  { numero: 2, dimensao: "Cumprimento de prazos", texto: "As entregas e os prazos combinados no início do atendimento foram cumpridos?" },
  { numero: 3, dimensao: "Comunicação e transparência", texto: "Você foi mantido informado sobre o andamento, os riscos e as pendências, sem precisar cobrar?" },
  { numero: 4, dimensao: "Aderência da solução", texto: "A solução entregue atendeu à necessidade que você apresentou no início do atendimento?" },
  { numero: 5, dimensao: "Recomendação", texto: "Você recomendaria este consultor para um próximo projeto da sua empresa?" },
];
export const PERGUNTA_ABERTA = "Algum ponto que o consultor poderia melhorar?";
export const VALIDADE_LINK_DIAS = 30;
export const COMENTARIO_MAX = 1000;

export type StatusLink = "gerado" | "respondido" | "cancelado" | "expirado";

export interface NotasFormulario {
  nota1: number | null;
  nota2: number | null;
  nota3: number | null;
  nota4: number | null;
  nota5: number | null;
}

/** Token do link: 32 bytes aleatórios em base64url (43 caracteres). Só o hash vai para o banco. */
export const gerarToken = (): string => randomBytes(32).toString("base64url");
export const hashDoToken = (token: string): string => createHash("sha256").update(token).digest("hex");
/** Token com o formato que gerarToken produz: barra lixo antes de ir ao banco. */
export const tokenComFormatoValido = (token: unknown): token is string => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

export function expiraEmDe(agora: Date): Date {
  return new Date(agora.getTime() + VALIDADE_LINK_DIAS * 24 * 60 * 60 * 1000);
}

/** Estado do link no instante `agora`: respondido e cancelado são definitivos; só o "gerado" vence por prazo. */
export function estadoDoLink(l: { status: string; expiraEm: Date }, agora: Date): StatusLink {
  if (l.status === "respondido") return "respondido";
  if (l.status === "cancelado") return "cancelado";
  return l.expiraEm.getTime() <= agora.getTime() ? "expirado" : "gerado";
}

const NOTAS = ["nota1", "nota2", "nota3", "nota4", "nota5"] as const;

export type RespostaValidada = { ok: true; notas: [number, number, number, number, number]; comentario: string | null } | { ok: false; erro: string };

/** Valida o corpo do POST público: 5 notas inteiras de 0 a 10 e comentário opcional (texto, até 1000 caracteres). */
export function validarResposta(corpo: unknown): RespostaValidada {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  const notas: number[] = [];
  for (const [i, chave] of NOTAS.entries()) {
    const n = c[chave];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 10) return { ok: false, erro: `Dê uma nota de 0 a 10 à pergunta ${i + 1}.` };
    notas.push(n);
  }
  let comentario: string | null = null;
  if (c.comentario !== undefined && c.comentario !== null) {
    if (typeof c.comentario !== "string") return { ok: false, erro: "O comentário precisa ser um texto." };
    const t = c.comentario.trim();
    if (t.length > COMENTARIO_MAX) return { ok: false, erro: `O comentário pode ter até ${COMENTARIO_MAX} caracteres.` };
    comentario = t === "" ? null : t;
  }
  return { ok: true, notas: notas as [number, number, number, number, number], comentario };
}

export interface MediaClientes {
  /** Formulários respondidos (os únicos que entram na conta). */
  respostas: number;
  /** Soma de todas as notas recebidas. */
  somaNotas: number;
  /** Quantidade de notas somadas (5 por formulário). */
  qtdNotas: number;
  /** Média de todas as notas, truncada em 2 casas (7,996 nunca vira 8,00: a meta é "igual ou superior a 8,0"). null sem respostas. */
  media: number | null;
}

/** Média aritmética simples de TODAS as notas dos formulários respondidos (6.2.2). */
export function calcularMediaClientes(formularios: NotasFormulario[]): MediaClientes {
  let soma = 0;
  let qtd = 0;
  let respostas = 0;
  for (const f of formularios) {
    const notas = [f.nota1, f.nota2, f.nota3, f.nota4, f.nota5];
    if (notas.some((n) => n == null)) continue; // formulário incompleto não é resposta (o banco só grava os 5 juntos)
    respostas++;
    for (const n of notas) {
      soma += n as number;
      qtd++;
    }
  }
  const media = qtd > 0 ? Math.floor((soma / qtd) * 100 + 1e-9) / 100 : null;
  return { respostas, somaNotas: soma, qtdNotas: qtd, media };
}
