import { diasEntre } from "./relatorioSenior";

// Aviso de vencimento de certificação (sino). Função PURA, com teste; o envio está em sync/treinamentoVencimentos.ts.
// Marcos: 60 dias antes, 30 dias antes e no dia (ou depois). Cada marco é avisado UMA vez por validade (renovou = validade nova = recomeça).
// Pular marco é normal: uma certificação importada a 21 dias do vencimento recebe só o de 30 (o de 60 não faz mais sentido).
// Vencida há mais de 30 dias não avisa (histórico antigo, não é novidade para ninguém).

export const MARCOS_DE_AVISO = [60, 30, 0] as const;
export type Marco = (typeof MARCOS_DE_AVISO)[number];
const DIAS_DE_TOLERANCIA_VENCIDA = 30;

/** Marco em que a certificação está hoje (o menor que já foi alcançado), ou null se ainda está longe ou venceu há muito tempo. */
export function marcoDoDia(validade: string, hoje: string): Marco | null {
  const faltam = diasEntre(hoje, validade);
  if (faltam < -DIAS_DE_TOLERANCIA_VENCIDA) return null;
  if (faltam <= 0) return 0;
  if (faltam <= 30) return 30;
  if (faltam <= 60) return 60;
  return null;
}

/** Marco a avisar agora, considerando o último aviso dado para esta mesma validade (null = nada a avisar). */
export function marcoAAvisar(c: { validade: string; alertaDias: number | null; alertaValidade: string | null }, hoje: string): Marco | null {
  const marco = marcoDoDia(c.validade, hoje);
  if (marco == null) return null;
  const mesmaValidade = c.alertaValidade === c.validade;
  if (mesmaValidade && c.alertaDias != null && c.alertaDias <= marco) return null;
  return marco;
}

export const ROTULO_MARCO: Record<Marco, string> = { 60: "vencem em até 60 dias", 30: "vencem em até 30 dias", 0: "venceram" };

/** Texto do aviso agrupado (o sino aceita 500 caracteres): total e as primeiras trilhas/pessoas, o resto como "e mais N". */
export function mensagemDeAviso(marco: Marco, itens: { pessoa: string; trilha: string; validade: string }[], proprio: boolean): string {
  const dataBr = (iso: string) => iso.split("-").reverse().join("/");
  const n = itens.length;
  const cabeca = proprio
    ? `${n === 1 ? "Sua certificação" : `${n} certificações suas`} ${marco === 0 ? (n === 1 ? "venceu" : "venceram") : n === 1 ? `vence em até ${marco} dias` : ROTULO_MARCO[marco]}: `
    : `${n} certificaç${n === 1 ? "ão" : "ões"} da equipe ${marco === 0 ? (n === 1 ? "venceu" : "venceram") : n === 1 ? `vence em até ${marco} dias` : ROTULO_MARCO[marco]}: `;
  const partes = proprio
    ? itens.map((i) => `${i.trilha} (${dataBr(i.validade)})`)
    : resumirPorPessoa(itens);
  let texto = cabeca;
  let usados = 0;
  for (const p of partes) {
    const prox = `${usados ? "; " : ""}${p}`;
    if ((texto + prox).length > 440) break;
    texto += prox;
    usados++;
  }
  if (usados < partes.length) texto += `; e mais ${partes.length - usados}`;
  return `${texto}. Veja em Treinamento › Certificações.`;
}

function resumirPorPessoa(itens: { pessoa: string }[]): string[] {
  const porPessoa = new Map<string, number>();
  for (const i of itens) porPessoa.set(i.pessoa, (porPessoa.get(i.pessoa) ?? 0) + 1);
  return [...porPessoa.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([p, n]) => `${p} ${n}`);
}
