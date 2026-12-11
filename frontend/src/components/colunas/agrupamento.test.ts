import { describe, expect, it } from "vitest";
import { caminhoDoGrupo, caminhoValido, chaveDoCaminho, paramsDoNo, pedidoDoNo } from "./agrupamento";

const AGRUPAR = ["aluno", "situacao"];

describe("agrupamento", () => {
  it("chave do caminho: a raiz é [], cada passo entra com a coluna e a chave (vazio = null)", () => {
    expect(chaveDoCaminho([])).toBe("[]");
    expect(chaveDoCaminho([{ coluna: "aluno", chave: "Ana" }, { coluna: "situacao", chave: null }])).toBe('[["aluno","Ana"],["situacao",null]]');
  });

  it("caminho do grupo = o do pai + o passo do grupo", () => {
    expect(caminhoDoGrupo([{ coluna: "aluno", chave: "Ana" }], "situacao", { chave: "Vencida" })).toEqual([
      { coluna: "aluno", chave: "Ana" },
      { coluna: "situacao", chave: "Vencida" },
    ]);
  });

  it("pedido do nó: grupos do próximo nível até o último; depois, as linhas", () => {
    expect(pedidoDoNo(AGRUPAR, [])).toEqual({ tipo: "grupos", coluna: "aluno" });
    expect(pedidoDoNo(AGRUPAR, [{ coluna: "aluno", chave: "Ana" }])).toEqual({ tipo: "grupos", coluna: "situacao" });
    expect(pedidoDoNo(AGRUPAR, [{ coluna: "aluno", chave: "Ana" }, { coluna: "situacao", chave: null }])).toEqual({ tipo: "linhas" });
  });

  it("params do nó: caminho em JSON (fora na raiz), coluna e resumo só nos grupos, página", () => {
    expect(paramsDoNo(AGRUPAR, [], 2, 50, '[{"coluna":"carga","funcao":"soma"}]')).toEqual({ coluna: "aluno", resumo: '[{"coluna":"carga","funcao":"soma"}]', page: 2, pageSize: 50 });
    const folha = [{ coluna: "aluno", chave: "Ana" }, { coluna: "situacao", chave: null }];
    expect(paramsDoNo(AGRUPAR, folha, 1, 50, "x")).toEqual({ caminho: JSON.stringify(folha), page: 1, pageSize: 50 });
    expect(paramsDoNo(AGRUPAR, [{ coluna: "aluno", chave: "Ana" }], 1, 20, undefined)).toEqual({ caminho: '[{"coluna":"aluno","chave":"Ana"}]', coluna: "situacao", page: 1, pageSize: 20 });
  });

  it("caminho válido: cada passo na coluna do seu nível, sem passar do agrupamento", () => {
    expect(caminhoValido(AGRUPAR, [{ coluna: "aluno", chave: "Ana" }])).toBe(true);
    expect(caminhoValido(AGRUPAR, [{ coluna: "situacao", chave: "Ana" }])).toBe(false);
    expect(caminhoValido(["aluno"], [{ coluna: "aluno", chave: "Ana" }, { coluna: "situacao", chave: null }])).toBe(false);
  });
});

describe("agruparDoFunil", () => {
  it("oferece agrupar (próximo nível), tirar (com o nível) e trava no 5º; coluna que não agrupa não oferece", async () => {
    const { agruparDoFunil } = await import("./GrupoVisual");
    const chamadas: string[][] = [];
    const por = (n: string[]) => chamadas.push(n);
    expect(agruparDoFunil("x", [], false, por)).toBeUndefined();
    const novo = agruparDoFunil("trilha", ["aluno"], true, por)!;
    expect([novo.nivel, novo.pode]).toEqual([null, true]);
    novo.onAlternar();
    const ja = agruparDoFunil("aluno", ["aluno", "trilha"], true, por)!;
    expect(ja.nivel).toBe(1);
    ja.onAlternar();
    expect(chamadas).toEqual([["aluno", "trilha"], ["trilha"]]);
    expect(agruparDoFunil("e", ["a", "b", "c", "d"], true, por)!.pode).toBe(false);
  });
});
