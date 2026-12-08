import { describe, expect, it } from "vitest";
import { podeMarcar, sugerirTimes, type ConsultorDoTime } from "./EnquadrarConsultoresModal";

const consultor = (enquadramentoVigente: ConsultorDoTime["enquadramentoVigente"]): ConsultorDoTime => ({ codfor: 1, nome: "Ana", fotoUrl: null, enquadramentoVigente });

describe("enquadrar consultores em lote", () => {
  it("só marca quem ainda não tem enquadramento vigente no processo", () => {
    expect(podeMarcar(consultor(null))).toBe(true);
    expect(podeMarcar(consultor({ inicio: "2026-01-01", fim: null }))).toBe(false);
  });

  it("sugere os times do departamento somando aos já marcados, só entre os ativos", () => {
    const r = sugerirTimes(new Set(["a"]), ["b", "inativo"], ["a", "b", "c"]);
    expect([...r].sort()).toEqual(["a", "b"]);
  });

  it("sem sugestão, mantém o que já estava marcado", () => {
    expect([...sugerirTimes(new Set(["a"]), [], ["a", "b"])]).toEqual(["a"]);
    expect(sugerirTimes(new Set(), ["x"], []).size).toBe(0);
  });
});
