import { describe, expect, it } from "vitest";
import { horasParaHhmm, lerHhmm, minutosParaHhmm } from "./horas";

describe("horas em HH:MM", () => {
  it("formata minutos e horas decimais com sinal, 2 dígitos e sem estourar 59:60", () => {
    expect(minutosParaHhmm(455)).toBe("07:35");
    expect(minutosParaHhmm(7500)).toBe("125:00");
    expect(minutosParaHhmm(-30)).toBe("-00:30");
    expect(minutosParaHhmm(0)).toBe("00:00");
    expect(horasParaHhmm(7.5833)).toBe("07:35");
    expect(horasParaHhmm(59.999)).toBe("60:00");
    expect(horasParaHhmm(-0.0001)).toBe("00:00");
  });

  it("lê o que o usuário digita: HH:MM, negativo e, por hábito, horas decimais", () => {
    expect(lerHhmm("01:30")).toBe(90);
    expect(lerHhmm("1:30")).toBe(90);
    expect(lerHhmm(" 125:00 ")).toBe(7500);
    expect(lerHhmm("-0:30")).toBe(-30);
    expect(lerHhmm("1,5")).toBe(90);
    expect(lerHhmm("1.5")).toBe(90);
    expect(lerHhmm("0")).toBe(0);
  });

  it("recusa o que não é hora: minutos fora de 00–59, 1 dígito de minuto, texto", () => {
    for (const t of ["1:60", "1:5", "abc", "", "1:30:00", "1,2,3", "--1:00"]) expect(lerHhmm(t)).toBeNull();
  });
});
