import { fmtDec, fmtInt, fmtPct } from "./formato";

// A fórmula do turnover mensal escrita com os números de um local num mês (detalhe de "Turnover por local").

export interface NumerosDoMes {
  headcountInicio: number;
  headcountFim: number;
  headcountMedio: number;
  admissoes: number;
  desligamentos: number;
  turnover: number | null;
}

/** Faixas da planilha do DHO para um turnover acumulado (período ou ano). A planilha não nomeia de 20% a 30%: aqui é "atenção". */
export function tomTurnover(v: number | null) {
  if (v == null || (v > 12 && v <= 20)) return "neutro" as const;
  return v <= 12 ? ("bom" as const) : v <= 30 ? ("atencao" as const) : ("ruim" as const);
}

export const LEGENDA_FAIXAS = "Faixas do DHO: até 12% bom, de 12% a 20% normal, de 20% a 30% atenção, acima de 30% crítico.";

export const FORMULA_TURNOVER = "Turnover = ((admissões + desligamentos) ÷ 2) ÷ headcount médio";

export function passosDoTurnover(n: NumerosDoMes): { rotulo: string; conta: string }[] {
  const medio = fmtDec(n.headcountMedio);
  const passos = [{ rotulo: "Headcount médio", conta: `(${fmtInt(n.headcountInicio)} no início + ${fmtInt(n.headcountFim)} no fim) ÷ 2 = ${medio}` }];
  const movimento = `((${fmtInt(n.admissoes)} adm. + ${fmtInt(n.desligamentos)} desl.) ÷ 2)`;
  passos.push({
    rotulo: "Turnover",
    conta:
      n.turnover == null
        ? "sem headcount no início nem no fim do mês, não há por quem dividir (—)"
        : `${movimento} ÷ ${medio} = ${fmtDec((n.admissoes + n.desligamentos) / 2)} ÷ ${medio} = ${fmtPct(n.turnover, 2)}`,
  });
  return passos;
}
