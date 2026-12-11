import axios from "axios";
import { useEffect, useRef, useState } from "react";
import { caminhoValido, chaveDoCaminho, type GrupoServidor, type PassoCaminho, paramsDoNo, pedidoDoNo } from "./agrupamento";
import type { PedidoResumo } from "./resumo";

/** Um nó da árvore: os grupos do próximo nível ou, no último nível, as linhas do grupo. */
export interface NoGrupo<T> {
  tipo: "grupos" | "linhas";
  grupos: GrupoServidor[];
  linhas: T[];
  /** Quantos grupos (ou linhas) o nó tem ao todo; os carregados podem ser menos ("Carregar mais"). */
  total: number;
  /** Última página carregada. */
  page: number;
  carregando: boolean;
  erro: string | null;
}

const NO_VAZIO = { grupos: [], linhas: [], total: 0, page: 0, carregando: true, erro: null };

/**
 * Árvore do agrupamento de uma ListaServidor (11/12/2026, Certificações), carregada aos poucos: os grupos do 1º nível (paginados pela
 * paginação da lista, `page`) e, a cada grupo aberto, os do nível seguinte — no último nível, as linhas do grupo (com "Carregar mais").
 * Cada grupo traz a quantidade e o resumo do rodapé (`pedidos`) só daquele grupo. Nada é buscado com `agrupar` vazio.
 *
 * Mudar a consulta (params, filtros, agrupamento, página) fecha os grupos; mudar só o resumo escolhido ou `recarga` recarrega mantendo abertos.
 * `params` = os mesmos da lista (filtros do topo, `filtros` e `ordem` por coluna, calculadas, campos).
 */
export function useGruposServidor<T>({
  url,
  params,
  agrupar,
  pedidos,
  page,
  pageSize,
  recarga,
  pronto = true,
}: {
  url: string;
  params: Record<string, unknown>;
  agrupar: string[];
  pedidos: PedidoResumo[];
  page: number;
  pageSize: number;
  recarga?: unknown;
  /** false = ainda não buscar (ex.: a lista espera os campos extras salvos chegarem). */
  pronto?: boolean;
}) {
  const ativo = agrupar.length > 0 && pronto;
  const resumo = pedidos.length ? JSON.stringify(pedidos) : undefined;
  // Estrutura: o que muda os grupos em si (fecha tudo). Consulta: a estrutura + o que só muda os números (recarrega, mantém os abertos).
  const estrutura = JSON.stringify([url, params, agrupar, page, pageSize]);
  const consulta = JSON.stringify([estrutura, resumo ?? null, recarga ?? null]);

  const [arvore, setArvore] = useState<{ consulta: string; nos: Record<string, NoGrupo<T>> }>({ consulta: "", nos: {} });
  const [abertosEstado, setAbertos] = useState<{ estrutura: string; abertos: Record<string, PassoCaminho[]> }>({ estrutura: "", abertos: {} });
  const nos = arvore.consulta === consulta ? arvore.nos : {};
  const abertos = abertosEstado.estrutura === estrutura ? abertosEstado.abertos : {};

  const consultaAtual = useRef(consulta);
  consultaAtual.current = consulta;
  const emVoo = useRef(new Set<string>());

  function mudarNo(k: string, mudar: (no: NoGrupo<T> | undefined) => NoGrupo<T>) {
    setArvore((a) => {
      const base = a.consulta === consulta ? a.nos : {};
      return { consulta, nos: { ...base, [k]: mudar(base[k]) } };
    });
  }

  function buscar(caminho: PassoCaminho[], pagina: number, anexar: boolean) {
    const k = chaveDoCaminho(caminho);
    const voo = `${consulta}|${k}|${pagina}`;
    if (emVoo.current.has(voo)) return;
    emVoo.current.add(voo);
    const pedido = pedidoDoNo(agrupar, caminho);
    mudarNo(k, (no) => ({ ...(no ?? { ...NO_VAZIO, tipo: pedido.tipo }), carregando: true, erro: null }));
    const doServidor = { ...params, ...paramsDoNo(agrupar, caminho, pagina, pageSize, resumo) };
    const requisicao =
      pedido.tipo === "grupos"
        ? axios.get<{ grupos: GrupoServidor[]; total: number }>(`${url}/grupos`, { params: doServidor }).then(({ data }) => ({ grupos: data.grupos, linhas: [] as T[], total: data.total }))
        : axios.get<{ itens: T[]; total: number }>(url, { params: doServidor }).then(({ data }) => ({ grupos: [] as GrupoServidor[], linhas: data.itens, total: data.total }));
    requisicao
      .then((r) => {
        if (consultaAtual.current !== consulta) return;
        mudarNo(k, (no) => ({
          tipo: pedido.tipo,
          grupos: anexar && no ? [...no.grupos, ...r.grupos] : r.grupos,
          linhas: anexar && no ? [...no.linhas, ...r.linhas] : r.linhas,
          total: r.total,
          page: pagina,
          carregando: false,
          erro: null,
        }));
      })
      .catch((err) => {
        if (consultaAtual.current !== consulta) return;
        mudarNo(k, (no) => ({ ...(no ?? { ...NO_VAZIO, tipo: pedido.tipo }), carregando: false, erro: err.response?.data?.error ?? "Falha ao carregar o grupo" }));
      })
      .finally(() => emVoo.current.delete(voo));
  }

  // Busca o que está à vista e ainda não veio: a raiz (na página da lista) e cada grupo aberto.
  useEffect(() => {
    if (!ativo) return;
    for (const caminho of [[], ...Object.values(abertos)]) {
      if (!caminhoValido(agrupar, caminho) || nos[chaveDoCaminho(caminho)]) continue;
      buscar(caminho, caminho.length === 0 ? page : 1, false);
    }
    // `consulta` resume url, params, agrupar, página, resumo e recarga; `nos`/`abertos` mudam junto com o que está à vista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ativo, consulta, nos, abertos]);

  const aberto = (caminho: PassoCaminho[]) => chaveDoCaminho(caminho) in abertos;

  return {
    ativo,
    raiz: ativo ? nos[chaveDoCaminho([])] : undefined,
    no: (caminho: PassoCaminho[]): NoGrupo<T> | undefined => nos[chaveDoCaminho(caminho)],
    aberto,
    /** Abre ou fecha um grupo; fechar fecha também os de dentro. */
    alternar: (caminho: PassoCaminho[]) => {
      const k = chaveDoCaminho(caminho);
      setAbertos((e) => {
        const atuais = e.estrutura === estrutura ? e.abertos : {};
        if (!(k in atuais)) return { estrutura, abertos: { ...atuais, [k]: caminho } };
        const prefixo = k.slice(0, -1);
        return { estrutura, abertos: Object.fromEntries(Object.entries(atuais).filter(([c]) => c !== k && !c.startsWith(`${prefixo},`))) };
      });
    },
    /** Próxima página de um grupo aberto (subgrupos ou linhas). A raiz pagina pela paginação da lista. */
    carregarMais: (caminho: PassoCaminho[]) => {
      const no = nos[chaveDoCaminho(caminho)];
      if (no && !no.carregando) buscar(caminho, no.page + 1, true);
    },
  };
}
