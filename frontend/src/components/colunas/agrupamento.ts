// Agrupamento das listas do servidor (11/12/2026, Certificações): funções puras do useGruposServidor. O servidor (rota `<url>/grupos`,
// backend/src/routes/listaConsultavel.ts) devolve os grupos de UMA coluna dentro de um `caminho` (os grupos já abertos acima); a lista e o
// `/resumo` aceitam o mesmo `caminho` para as linhas de um grupo do último nível.

/** Um passo do caminho: a coluna do nível e a chave do grupo (o valor como texto; null = grupo dos vazios). */
export interface PassoCaminho {
  coluna: string;
  chave: string | null;
}

/** Um grupo como a rota `/grupos` devolve: o valor (para mostrar), a chave (para o caminho), quantas linhas e o resumo do rodapé do grupo. */
export interface GrupoServidor {
  valor: unknown;
  chave: string | null;
  linhas: number;
  valores: Record<string, number | string | null>;
}

/** Chave de um nó da árvore (o caminho até ele). A raiz (grupos do 1º nível) é "[]". */
export const chaveDoCaminho = (caminho: PassoCaminho[]): string => JSON.stringify(caminho.map((p) => [p.coluna, p.chave]));

/** O caminho até um grupo: o do pai mais o passo do grupo. */
export const caminhoDoGrupo = (pai: PassoCaminho[], coluna: string, grupo: Pick<GrupoServidor, "chave">): PassoCaminho[] => [...pai, { coluna, chave: grupo.chave }];

/**
 * O que buscar para um nó: os grupos do próximo nível (`/grupos` com `coluna`) enquanto o caminho for mais curto que o agrupamento, ou as
 * LINHAS (a própria lista, com `caminho`) quando chegou ao último nível.
 */
export function pedidoDoNo(agrupar: string[], caminho: PassoCaminho[]): { tipo: "grupos"; coluna: string } | { tipo: "linhas" } {
  return caminho.length < agrupar.length ? { tipo: "grupos", coluna: agrupar[caminho.length] } : { tipo: "linhas" };
}

/** Parâmetros do pedido de um nó, somados aos da lista (filtros do topo e por coluna, ordem, calculadas, campos). */
export function paramsDoNo(agrupar: string[], caminho: PassoCaminho[], page: number, pageSize: number, resumo: string | undefined): Record<string, unknown> {
  const pedido = pedidoDoNo(agrupar, caminho);
  return {
    ...(caminho.length ? { caminho: JSON.stringify(caminho) } : {}),
    ...(pedido.tipo === "grupos" ? { coluna: pedido.coluna, ...(resumo ? { resumo } : {}) } : {}),
    page,
    pageSize,
  };
}

/** O caminho ainda vale para este agrupamento? (cada passo na coluna do nível certo; serve para descartar abertos de um agrupamento antigo) */
export const caminhoValido = (agrupar: string[], caminho: PassoCaminho[]): boolean => caminho.length <= agrupar.length && caminho.every((p, i) => p.coluna === agrupar[i]);
