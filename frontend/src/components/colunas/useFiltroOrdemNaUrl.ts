import { useCallback, useMemo } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import type { FiltroColuna } from "./FiltroColunaServidor";
import { comDirecao, type Direcao, lerFiltros, lerOrdem, ordemParaTexto, proximaOrdem, type OrdemColuna } from "./estadoColunas";

/**
 * Filtros e ordem por coluna guardados na URL (`?f=` e `?o=`, ou com `prefixo` quando a tela tem duas tabelas: `?rf=`, `?ro=`), para F5,
 * "voltar" e link manterem o recorte. A URL é trocada com `replace` e REPASSANDO o `state` da navegação (é nele que mora a origem do
 * "Voltar para a tela de origem"; sem repassá-lo, trocar um filtro a apagaria). Qualquer mudança de filtro ou de ordem muda `chave`:
 * a tela usa isso para voltar à página 1.
 */
export function useFiltroOrdemNaUrl(prefixo = "") {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const chaveF = `${prefixo}f`;
  const chaveO = `${prefixo}o`;
  const fTexto = params.get(chaveF);
  const oTexto = params.get(chaveO);
  const filtros = useMemo(() => lerFiltros(fTexto), [fTexto]);
  const ordem = useMemo(() => lerOrdem(oTexto), [oTexto]);

  const atualizar = useCallback(
    (mudar: (n: URLSearchParams) => void) => {
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          mudar(n);
          return n;
        },
        { replace: true, state },
      );
    },
    [setParams, state],
  );

  const definirFiltros = useCallback(
    (novos: FiltroColuna[]) => atualizar((n) => (novos.length > 0 ? n.set(chaveF, JSON.stringify(novos)) : n.delete(chaveF))),
    [atualizar, chaveF],
  );
  const aplicarFiltro = useCallback(
    (coluna: string, filtro: FiltroColuna | null) => definirFiltros(filtro ? [...filtros.filter((f) => f.coluna !== coluna), filtro] : filtros.filter((f) => f.coluna !== coluna)),
    [definirFiltros, filtros],
  );
  const definirOrdem = useCallback(
    (nova: OrdemColuna[]) => atualizar((n) => (nova.length > 0 ? n.set(chaveO, ordemParaTexto(nova)) : n.delete(chaveO))),
    [atualizar, chaveO],
  );
  /** Tira os filtros e a ordem que citam uma coluna que saiu da lista (o servidor recusaria o pedido). Mesma forma do useFiltroOrdemLocal. */
  const tirarColuna = useCallback(
    (coluna: string) => {
      const filtrosSem = filtros.filter((f) => f.coluna !== coluna);
      const ordemSem = ordem.filter((o) => o.coluna !== coluna);
      if (filtrosSem.length === filtros.length && ordemSem.length === ordem.length) return;
      // Uma única troca de URL: duas seguidas (filtro e ordem) sobrescreveriam uma à outra.
      atualizar((n) => {
        if (filtrosSem.length > 0) n.set(chaveF, JSON.stringify(filtrosSem));
        else n.delete(chaveF);
        if (ordemSem.length > 0) n.set(chaveO, ordemParaTexto(ordemSem));
        else n.delete(chaveO);
      });
    },
    [atualizar, chaveF, chaveO, filtros, ordem],
  );
  const ordenar = useCallback((coluna: string, aditivo: boolean) => definirOrdem(proximaOrdem(ordem, coluna, aditivo)), [definirOrdem, ordem]);
  /** Põe a coluna na direção pedida, mantendo os outros critérios (ver comDirecao). Mesma forma do useFiltroOrdemLocal. */
  const ordenarComo = useCallback((coluna: string, direcao: Direcao) => definirOrdem(comDirecao(ordem, coluna, direcao)), [definirOrdem, ordem]);

  return {
    filtros,
    ordem,
    /** Para a query da API (`filtros=` e `ordem=`); undefined quando vazio, para o axios nem mandar. */
    filtrosParam: filtros.length > 0 ? JSON.stringify(filtros) : undefined,
    ordemParam: ordem.length > 0 ? ordemParaTexto(ordem) : undefined,
    aplicarFiltro,
    limparFiltros: () => definirFiltros([]),
    limparOrdem: () => definirOrdem([]),
    tirarColuna,
    /** Tira filtros e ordem de uma vez (troca de tabela). */
    limparTudo: () =>
      atualizar((n) => {
        n.delete(chaveF);
        n.delete(chaveO);
      }),
    ordenar,
    ordenarComo,
    /** Muda quando o filtro ou a ordem mudam: a tela zera a página. */
    chave: `${fTexto ?? ""}|${oTexto ?? ""}`,
  };
}
