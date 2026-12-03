import { describe, expect, it } from "vitest";
import { mudancas, resumoDe, textoDoResumo, visiveis, type CategoriaEsocial } from "./categoriasEsocial";

const c = (cateso: number, colaboradores: number, extra: Partial<CategoriaEsocial> = {}): CategoriaEsocial => ({
  cateso, descricao: null, colaboradores, ativos: 0, consultores: 0, ignorada: false, ...extra,
});

const lista = [c(101, 93, { descricao: "Empregado - Geral", ativos: 40, consultores: 43 }), c(103, 0, { descricao: "Empregado - Aprendiz" }), c(555, 0, { ignorada: true }), c(9999, 58, { descricao: "Não se aplica", ativos: 27, consultores: 46 })];

describe("categorias eSocial", () => {
  it("só em uso esconde as sem colaborador, mas nunca as marcadas", () => {
    expect(visiveis(lista, new Set(), "", true).map((x) => x.cateso)).toEqual([101, 555, 9999]);
    expect(visiveis(lista, new Set([103]), "", true).map((x) => x.cateso)).toEqual([101, 103, 555, 9999]);
    expect(visiveis(lista, new Set(), "", false)).toHaveLength(4);
  });

  it("busca por código ou nome, sem acento", () => {
    expect(visiveis(lista, new Set(), "nao se", true).map((x) => x.cateso)).toEqual([9999]);
    expect(visiveis(lista, new Set(), "103", false).map((x) => x.cateso)).toEqual([103]);
  });

  it("mostra o que entra, o que sai e o efeito", () => {
    const m = mudancas(lista, new Set([9999]));
    expect(m.entram.map((x) => x.cateso)).toEqual([9999]);
    expect(m.saem.map((x) => x.cateso)).toEqual([555]);
    expect(textoDoResumo(resumoDe(m.entram))).toBe("58 colaboradores (27 ativos), 46 consultores vinculados");
    expect(textoDoResumo({ colaboradores: 1, ativos: 1, consultores: 1 })).toBe("1 colaborador (1 ativo), 1 consultor vinculado");
  });
});
