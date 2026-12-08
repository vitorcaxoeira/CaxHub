import { describe, expect, it } from "vitest";
import { linhasDoResumo } from "./ImportarIndicadoresModal";

const ZERADO = { indicadoresCriados: 0, indicadoresAtualizados: 0, indicadoresExcluidos: 0, indicadoresInativados: 0, regrasCriadas: 0, regrasAtualizadas: 0, regrasExcluidas: 0, semMudanca: 0 };

describe("resumo da importação de indicadores", () => {
  it("mostra só o que não é zero, com singular e plural", () => {
    expect(linhasDoResumo({ ...ZERADO, indicadoresCriados: 1, regrasCriadas: 3 })).toEqual(["1 indicador criado", "3 regras criadas"]);
    expect(linhasDoResumo({ ...ZERADO, indicadoresAtualizados: 2, indicadoresInativados: 1, regrasAtualizadas: 1, regrasExcluidas: 2 })).toEqual([
      "2 indicadores atualizados · 1 indicador inativado",
      "1 regra atualizada · 2 regras excluídas",
    ]);
  });

  it("conta as regras que já estavam iguais", () => {
    expect(linhasDoResumo({ ...ZERADO, semMudanca: 1 })).toEqual(["1 regra já estava igual"]);
    expect(linhasDoResumo({ ...ZERADO, semMudanca: 4 })).toEqual(["4 regras já estavam iguais"]);
  });

  it("arquivo igual ao processo não gera linha de mudança", () => {
    expect(linhasDoResumo(ZERADO)).toEqual([]);
  });
});
