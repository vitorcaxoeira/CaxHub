// Regras puras da manutenção de sessão: a já confirmada (PATCH /apontamentos/:id/sessao, só admin) e a ainda pendente de
// confirmação (PATCH /apontamentos/:id/sessao-pendente, admin, gestor do consultor e o próprio consultor com a chave ligada). Ficam à parte do router para serem testáveis sem Prisma nem rede.

import { doDiaBrasil, paraHoraBrasil } from "./fusoBrasil";

export const MENSAGEM_DURACAO_ABAIXO_DE_UM_MINUTO =
  "Sessão dura menos de 1 minuto — o Senior só registra por minuto cheio. Ajuste o horário antes de confirmar.";

export type HorariosSenior = { ok: true; horini: number; horfim: number } | { ok: false; erro: string };

// RatItem.horini/horfim são minutos desde a meia-noite em hora de parede brasileira. Validar `fim > inicio`
// em milissegundos não basta: dois instantes de segundos de diferença truncam para o MESMO minuto e o item
// nasce com duração zero, que o Senior não distingue de outro "zero" vizinho (caso real, RatItem 2336686 x
// 2336685, 18/08/2026). Por isso a guarda é na granularidade que vai ao ERP.
export function horariosDoSenior(inicio: Date, fim: Date): HorariosSenior {
  const horini = paraHoraBrasil(inicio).minutosDoDia;
  const horfim = paraHoraBrasil(fim).minutosDoDia;
  if (horfim <= horini) return { ok: false, erro: MENSAGEM_DURACAO_ABAIXO_DE_UM_MINUTO };
  return { ok: true, horini, horfim };
}

export interface CamposApontamento {
  datati: Date | null;
  horini: number | null;
  horfim: number | null;
  desati: string | null;
}

const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const texto = (s: string | null) => (s ?? "").trim();

// Quais dos 4 campos que viajam no `registrarAtividades` (datAti, horIni, horFim, desAti) mudaram.
// Vazio = nada a equalizar no Senior, então nenhuma pendência é criada.
export function camposQueMudaram(antes: CamposApontamento, depois: CamposApontamento): string[] {
  const mudou: string[] = [];
  if (dia(antes.datati) !== dia(depois.datati)) mudou.push("datati");
  if (antes.horini !== depois.horini) mudou.push("horini");
  if (antes.horfim !== depois.horfim) mudou.push("horfim");
  if (texto(antes.desati) !== texto(depois.desati)) mudou.push("desati");
  return mudou;
}

// Quem pode manter a sessão e quando. Uma função só, usada pelo PATCH (que impõe) e por GET /rats/:id/itens (que
// informa a tela), para a tela nunca oferecer o que o servidor recusa. `null` = pode.
export function motivoBloqueioManutencao(ctx: {
  souAdmin: boolean;
  temRatItem: boolean;
  removidaNoSenior: boolean;
  sitrat: number | null;
}): string | null {
  if (!ctx.souAdmin) return "Somente o administrador pode alterar os dados da sessão.";
  if (!ctx.temRatItem) return "Esta sessão ainda não foi confirmada — ela não faz parte de nenhuma RAT.";
  if (ctx.removidaNoSenior) return "A RAT deste apontamento foi excluída no Senior — não é possível alterar.";
  if (ctx.sitrat !== 9) return "Só é possível alterar a sessão enquanto a RAT está com a situação Digitado.";
  return null;
}

// Sessão ainda NÃO confirmada: o admin mantém qualquer uma; o gestor, as dos consultores do time dele — nunca a própria, que
// segue pelo "Pedir ajuste de horário" para ninguém aprovar o próprio horário. Mesma função na listagem e no PATCH. `null` = pode.
// A chave `permiteEditarProprios` (Meta diária, só o admin liga) libera o dono em sessão pendente própria.
export function motivoBloqueioManutencaoPendente(ctx: {
  souAdmin: boolean;
  souDono: boolean;
  consultorNoMeuTime: boolean;
  permiteEditarProprios?: boolean;
}): string | null {
  if (ctx.souAdmin) return null;
  if (ctx.souDono) return ctx.permiteEditarProprios ? null : "Na sua própria sessão, use \"Pedir ajuste de horário\".";
  if (!ctx.consultorNoMeuTime) return "Somente o administrador ou o gestor do consultor pode alterar a sessão.";
  return null;
}

export function mesmoDiaBrasil(a: Date, b: Date): boolean {
  const x = paraHoraBrasil(a);
  const y = paraHoraBrasil(b);
  return x.ano === y.ano && x.mes === y.mes && x.dia === y.dia;
}

// A tela devolve só HH:MM e a sessão rastreada tem segundos. Se o minuto não mudou, vale o instante gravado: truncar alteraria o
// horário sem ninguém pedir e poderia acusar conflito com a sessão vizinha que terminou no mesmo minuto.
export function preservarSegundos(novo: Date, atual: Date): Date {
  return Math.floor(novo.getTime() / 60_000) === Math.floor(atual.getTime() / 60_000) ? atual : novo;
}

// O Senior aceita um dia por apontamento: um trecho por dia de Brasília. O trecho que acaba na virada termina às 23:59, porque o
// horfim não chega a 24:00 (a divisão perde esse minuto). Trecho sem 1 minuto cheio é descartado (ex.: fim às 00:00).
export function dividirNaMeiaNoite(inicio: Date, fim: Date): { inicio: Date; fim: Date }[] {
  if (!(fim.getTime() > inicio.getTime())) return [];
  const trechos: { inicio: Date; fim: Date }[] = [];
  let atual = inicio;
  while (!mesmoDiaBrasil(atual, fim)) {
    trechos.push({ inicio: atual, fim: doDiaBrasil(atual, 24 * 60 - 1) });
    atual = doDiaBrasil(atual, 24 * 60);
  }
  trechos.push({ inicio: atual, fim });
  return trechos.filter((t) => horariosDoSenior(t.inicio, t.fim).ok);
}
