import { describe, expect, it } from "vitest";
import { passosDoTurnover, tomTurnover } from "./formulaTurnover";

describe("faixas do DHO", () => {
  it("respeita os limites de 12, 20 e 30%", () => {
    expect([0, 12, 12.01, 20, 20.01, 30, 30.01, null].map(tomTurnover)).toEqual(["bom", "bom", "neutro", "neutro", "atencao", "atencao", "ruim", "neutro"]);
  });
});

describe("fórmula do turnover aplicada", () => {
  it("escreve as duas contas com os números do mês", () => {
    const [medio, giro] = passosDoTurnover({ headcountInicio: 29, headcountFim: 32, headcountMedio: 30.5, admissoes: 4, desligamentos: 1, turnover: 8.2 });
    expect(medio.conta).toBe("(29 no início + 32 no fim) ÷ 2 = 30,5");
    expect(giro.conta).toBe("((4 adm. + 1 desl.) ÷ 2) ÷ 30,5 = 2,5 ÷ 30,5 = 8,20%");
  });

  it("sem headcount não inventa percentual", () => {
    const [, giro] = passosDoTurnover({ headcountInicio: 0, headcountFim: 0, headcountMedio: 0, admissoes: 1, desligamentos: 1, turnover: null });
    expect(giro.conta).toContain("não há por quem dividir");
    expect(giro.conta).not.toContain("%");
  });
});
