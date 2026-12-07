// Horas em HH:MM: a regra única do front (RH, filtro por coluna). O backend tem o gêmeo `hhmm` em backend/src/domain/rh/comum.ts.

/** Minutos inteiros -> "07:35". No mínimo 2 dígitos de hora, sem separador de milhar, sinal na frente ("-00:30"). */
export function minutosParaHhmm(minutos: number): string {
  const total = Math.round(Math.abs(minutos));
  const sinal = minutos < 0 && total > 0 ? "-" : "";
  return `${sinal}${String(Math.trunc(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** Horas decimais (7,5833) -> "07:35". Arredonda os minutos TOTAIS (59,999 h vira "60:00", nunca "59:60"). */
export const horasParaHhmm = (horas: number): string => minutosParaHhmm(Math.round(horas * 60));

/** Texto digitado -> minutos inteiros. Aceita "1:30", "01:30", "-0:30", "125:00" e, por hábito, horas decimais ("1,5" ou "1.5" = 1:30).
 * Minutos com 2 dígitos e de 00 a 59; qualquer outra coisa devolve null. */
export function lerHhmm(texto: string): number | null {
  const t = texto.trim();
  const hm = /^(-)?(\d{1,6}):([0-5]\d)$/.exec(t);
  if (hm) {
    const minutos = Number(hm[2]) * 60 + Number(hm[3]);
    return hm[1] ? -minutos : minutos;
  }
  if (/^-?\d+([.,]\d+)?$/.test(t)) return Math.round(Number(t.replace(",", ".")) * 60);
  return null;
}
