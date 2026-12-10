import { describe, expect, it } from "vitest";
import { fmtCompacto, fmtData, fmtHoras, fmtInt, fmtMoeda, fmtPct, fmtPessoas, fmtVariacao } from "./formato";
import { paramsDoFiltro, periodoDoPreset, recortesAtivos } from "./filtroStore";
import type { FiltroRhEstado } from "./filtroStore";
import { escalaInteira } from "./graficos";

describe("períodos pré-definidos", () => {
  const hoje = new Date(2026, 9, 9); // 09/10/2026

  it("últimos 12 meses começam no dia 1 do mês de 11 meses atrás", () => {
    expect(periodoDoPreset("12m", hoje)).toEqual({ de: "2025-11-01", ate: "2026-10-09" });
  });

  it("mês anterior vai do dia 1 ao último dia, mesmo em mês de 30 dias", () => {
    expect(periodoDoPreset("mesAnterior", hoje)).toEqual({ de: "2026-09-01", ate: "2026-09-30" });
  });

  it("este ano e trimestre", () => {
    expect(periodoDoPreset("ano", hoje)).toEqual({ de: "2026-01-01", ate: "2026-10-09" });
    expect(periodoDoPreset("3m", hoje)).toEqual({ de: "2026-08-01", ate: "2026-10-09" });
  });
});

describe("filtro enviado à API", () => {
  const base: FiltroRhEstado = { preset: "12m", de: "2025-11-01", ate: "2026-10-09", empresa: null, filial: null, tipcol: [], situacao: [], ccu: null, local: null, cargo: null };

  it("só manda o que foi escolhido", () => {
    expect(paramsDoFiltro(base)).toEqual({ de: "2025-11-01", ate: "2026-10-09" });
    expect(paramsDoFiltro({ ...base, empresa: 1, tipcol: [1, 3], ccu: "77205", cargo: "1:ANA" })).toEqual({
      de: "2025-11-01", ate: "2026-10-09", empresa: "1", tipcol: "1,3", ccu: "77205", cargo: "1:ANA",
    });
  });

  it("conta os recortes de cadastro ativos (o período não conta)", () => {
    expect(recortesAtivos(base)).toBe(0);
    expect(recortesAtivos({ ...base, empresa: 1, tipcol: [1], local: 3 })).toBe(3);
    expect(recortesAtivos({ ...base, situacao: [1, 7] })).toBe(1);
    // filtro escondido pela tela (ex.: Recrutamento) não conta como ativo, mesmo guardado de outra tela
    expect(recortesAtivos({ ...base, empresa: 1, tipcol: [1], ccu: "10", local: 3 }, ["tipcol", "situacao", "ccu"])).toBe(2);
  });

  it("a situação do colaborador vai como lista separada por vírgula, e vazia não vai", () => {
    expect(paramsDoFiltro({ ...base, situacao: [1, 7] })).toEqual({ de: "2025-11-01", ate: "2026-10-09", situacao: "1,7" });
    expect(paramsDoFiltro(base).situacao).toBeUndefined();
  });
});

describe("formatadores", () => {
  it("null é traço, nunca zero", () => {
    expect(fmtInt(null)).toBe("—");
    expect(fmtPct(null)).toBe("—");
    expect(fmtMoeda(undefined)).toBe("—");
    expect(fmtHoras(null)).toBe("—");
  });

  it("percentual, horas e variação com vírgula decimal", () => {
    expect(fmtPct(3.54, 2)).toBe("3,54%");
    expect(fmtHoras(1234.5)).toBe("1234:30");
  });

  it("horas em HH:MM: minuto exato, zero à esquerda, sinal na frente e sem estourar 59:60", () => {
    expect(fmtHoras(0)).toBe("00:00");
    expect(fmtHoras(0.5)).toBe("00:30");
    expect(fmtHoras(7.5833)).toBe("07:35"); // 7h35 vindo do backend com 4 casas
    expect(fmtHoras(125)).toBe("125:00");
    expect(fmtHoras(-0.5)).toBe("-00:30"); // saldo devedor do banco: o sinal sobrevive à hora zero
    expect(fmtHoras(-12.25)).toBe("-12:15");
    expect(fmtHoras(59.999)).toBe("60:00");
    expect(fmtHoras(-0.0001)).toBe("00:00");
    expect(fmtVariacao(8.8)).toBe("+8,8%");
    expect(fmtVariacao(-2.7)).toBe("-2,7%");
  });

  it("valor compacto para eixo de gráfico", () => {
    expect(fmtCompacto(145062)).toBe("145 mil");
    expect(fmtCompacto(1763753)).toBe("1,8 mi");
    expect(fmtCompacto(950)).toBe("950");
  });

  it("data do Senior é só data: não escorrega de dia por fuso", () => {
    expect(fmtData("2026-04-13T00:00:00.000Z")).toBe("13/04/2026");
  });

  it("pessoa no singular e no plural", () => {
    expect(fmtPessoas(1)).toBe("1 pessoa");
    expect(fmtPessoas(5)).toBe("5 pessoas");
  });
});

describe("eixo de contagens (escalaInteira)", () => {
  it("o topo é 4 × passo inteiro: as marcas de 25/50/75% também são inteiras", () => {
    expect(escalaInteira(5)).toBe(8); // 0, 2, 4, 6, 8 (antes: 0, 1, 3, 4, 5)
    expect(escalaInteira(4)).toBe(4);
    expect(escalaInteira(1)).toBe(4);
    expect(escalaInteira(10)).toBe(12);
    expect(escalaInteira(37)).toBe(40);
    expect(escalaInteira(70)).toBe(80);
    expect(escalaInteira(1340000)).toBe(1600000);
    for (const max of [1, 2, 3, 5, 7, 9, 13, 21, 33, 55, 89, 144, 999, 4321]) {
      const topo = escalaInteira(max);
      expect(topo).toBeGreaterThanOrEqual(max);
      expect(Number.isInteger(topo / 4)).toBe(true);
    }
  });
});
