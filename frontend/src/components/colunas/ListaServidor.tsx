import axios from "axios";
import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { usePorPagina } from "../ui/padroesFiltros/usePorPagina";
import { baixarPdfDoServidor } from "../relatorio/relatorioComum";
import { DropdownMenu } from "../ui/DropdownMenu";
import { Pagination } from "../ui/Pagination";
import { SkeletonLinhas } from "../ui/Skeleton";
import { caminhoDoGrupo, chaveDoCaminho, type GrupoServidor, type PassoCaminho } from "./agrupamento";
import { ChipOrdem, ChipsFiltros } from "./ChipsFiltros";
import { MAX_NIVEIS_AGRUPAR } from "./layoutColunas";
import { formatarResumo } from "./resumo";
import type { AgruparDoFunil } from "./FiltroColunaServidor";
import { formatarValorColuna, valoresDoServidor, type ColunaApi } from "./ThColuna";
import { type DefColuna, titulosDe, useColunasConfiguraveis } from "./useColunasConfiguraveis";
import { useCalculadasServidor } from "./useCalculadasServidor";
import { useCamposRelacionados } from "./useCamposRelacionados";
import { useFiltroOrdemLocal } from "./useFiltroOrdemLocal";
import { useFiltroOrdemNaUrl } from "./useFiltroOrdemNaUrl";
import { useGruposServidor } from "./useGruposServidor";
import { useResumoServidor } from "./useResumoServidor";

/** Fundo da linha de grupo por nível (o 1º mais forte). */
const FUNDO_GRUPO = ["bg-surface-2", "bg-surface-2/70", "bg-surface-2/45", "bg-surface-2/25"];

/**
 * Lista paginada do SERVIDOR com colunas configuráveis, filtro e ordem por coluna, resumo no rodapé e colunas calculadas por fórmula
 * (29/10/2026). É o par de `registrarListaConsultavel` (backend/src/routes/listaConsultavel.ts): a rota atende `url`, `url/resumo` e
 * `url/valores`. A tela passa só os filtros do topo em `params`; página, filtro e ordem por coluna ficam aqui (estado local, a tela pode
 * ter vários na mesma página). `defs` precisa ser estável (constante do módulo ou useMemo).
 */
export interface Resposta<T> {
  colunas: ColunaApi[];
  calculadasComProblema?: Record<string, string>;
  itens: T[];
  total: number;
  totais?: Record<string, number>;
  page: number;
  pageSize: number;
}

/** Uma linha de detalhe alinhada às colunas visíveis: `valores` traz o conteúdo de cada coluna pelo nome (as que faltam ficam vazias). */
export interface LinhaDetalhe {
  chave: string;
  valores: Record<string, ReactNode>;
}

interface Props<T, C> {
  /** Chave da arrumação das colunas e das calculadas (ex.: "financeiro.recebimentos"). */
  chave: string;
  url: string;
  /** Filtros do topo da tela (mudou, volta à página 1). */
  params: Record<string, unknown>;
  defs: DefColuna<T, C>[];
  /** Contexto que as colunas recebem em `render` (ex.: ação por linha, estado da tela). */
  ctx?: C;
  chaveLinha: (linha: T, indice: number) => string;
  /** Pagination.label e o texto de "nada encontrado" (ex.: "recebimentos"). */
  rotulo: string;
  vazio: string;
  pageSize?: number;
  /** Filtro e ordem por coluna na URL (`?f=`/`?o=`), para F5 e "voltar" de um detalhe manterem o recorte. Padrão: só em memória. */
  filtroNaUrl?: boolean;
  /** Muda para buscar de novo sem mudar os filtros (ex.: depois de uma ação). */
  recarga?: unknown;
  onLinha?: (linha: T) => void;
  /** Linha que abre ao clicar (uma por vez), com este conteúdo logo abaixo dela. Vale em lugar de `onLinha`. */
  detalhe?: (linha: T) => ReactNode;
  /**
   * Como `detalhe` (a linha abre ao clicar), mas o conteúdo são LINHAS na própria tabela, alinhadas às colunas visíveis (25/11/2026, Horas Kyria x
   * Trabalhadas: o time sob o atendente, as horas sob "Horas Kyria"). Vale em lugar de `detalhe`; combina com `abertas` para abrir todas de saída.
   */
  linhasDetalhe?: (linha: T) => LinhaDetalhe[];
  /**
   * Linhas abertas controladas pela tela (04/11/2026, RATs de Meus Apontamentos): várias ao mesmo tempo, e a tela pode abrir uma sozinha
   * (ex.: depois de confirmar um apontamento). Com isto, o clique chama `onAlternarAberta` em vez de abrir uma por vez, e trocar filtro
   * ou página não fecha nada (quem decide é a tela).
   */
  abertas?: ReadonlySet<string>;
  onAlternarAberta?: (linha: T, chave: string) => void;
  /** Ajuste da linha feito pela tela sem recarregar a lista (ex.: número da RAT que o Senior acabou de devolver). */
  ajustarLinha?: (linha: T) => T;
  /** Avisa a tela quando os filtros de coluna (ou as calculadas) mudam, no formato dos parâmetros da API (ex.: ação em lote que respeita o filtro). */
  aoMudarConsulta?: (consulta: { filtros?: string; calculadas?: string }) => void;
  classeLinha?: (linha: T) => string | undefined;
  /**
   * Classes a mais em TODA célula do corpo (tailwind-merge: vence a padrão, ex.: `py-[4.5px]` troca os 9px verticais). Opcional: sem ela a lista fica
   * como sempre foi. Criada na tela Gestão Propostas (09/11/2026), que pediu linhas mais compactas.
   */
  classeCelula?: string;
  /** Avisa a tela quando a pessoa troca o "Por página". Com esta prop ou `acessorioPorPagina` a TELA controla o padrão salvo (ex.: Gestão Propostas) e a lista não aplica o dela. */
  aoMudarPorPagina?: (pageSize: number) => void;
  /** Estrela de padrão do "Por página" entregue pela tela (ver `aoMudarPorPagina`). Sem ela a lista tem a própria (usePorPagina, chave = `chave`). */
  acessorioPorPagina?: ReactNode;
  /** Mostrado acima da tabela, ao lado dos chips (ex.: totais da lista). */
  topo?: (dados: Resposta<T> | null) => ReactNode;
  /** Mostrado entre a tabela e a paginação (ex.: totais do filtro, que vêm em `dados.totais`). */
  rodape?: (dados: Resposta<T> | null) => ReactNode;
  /** Avisa a tela quando a resposta chega (ex.: total de registros em outro lugar). */
  aoCarregar?: (dados: Resposta<T>) => void;
  /** Avisa a tela quando a lista falha (ex.: 403 vira a mensagem de "sem acesso" da própria tela). */
  aoErro?: (status: number | undefined, mensagem: string) => void;
  /** Altura máxima da área rolável (com rolagem vertical própria). Sem ela, a tabela cresce com a página, como antes do kit de colunas. */
  alturaMax?: string;
  /**
   * Mostra o botão "Exportar", com as opções "Excel (.xlsx)" e "CSV" (27/11/2026): baixa TODAS as linhas do filtro atual (não só a página), na
   * ordem escolhida e só com as colunas visíveis, pelos GETs `<url>/xlsx` e `<url>/csv` que o kit registra. O valor é o nome base do arquivo
   * (ex.: "descontos-parcelas").
   */
  exportavel?: string;
  /**
   * Mostra "Imprimir" (06/11/2026): abre em aba nova o relatório impresso (/relatorio/lista) com TODAS as linhas do filtro atual, na ordem
   * escolhida e só com as colunas visíveis, pelo GET `<url>/impressao` que `registrarListaConsultavel` registra.
   */
  imprimir?: { titulo: string };
  /**
   * Parâmetros a mais, calculados NA HORA de imprimir/exportar PDF (25/11/2026): somam-se aos da lista (filtros, ordem, colunas visíveis). Serve
   * para o relatório saber do estado da tela que não vai na consulta (ex.: quais linhas estavam abertas, para imprimir o detalhe delas).
   */
  paramsRelatorio?: () => Record<string, unknown>;
  /**
   * Mostra "Exportar PDF" (06/11/2026): o mesmo relatório do "Imprimir", gerado no servidor, com TODAS as linhas do filtro (sem o corte de 5.000 do
   * relatório de tela) e texto inteiro nas células. `arquivo` é o nome base do PDF.
   */
  pdf?: { titulo: string; arquivo: string };
  /**
   * Oferece "Mais campos" no painel de colunas (12/11/2026): a pessoa liga como coluna qualquer campo da tabela da lista e das relacionadas. A rota
   * precisa declarar `fontes` (ListaConsultavel) e somar as colunas pedidas em `campos` (consultas/camposRelacionados.ts). Ver useCamposRelacionados.
   */
  camposRelacionados?: boolean;
  /**
   * Oferece "Agrupar" (11/12/2026, Certificações): a pessoa agrupa as linhas por até 4 colunas (ex.: Aluno › Situação), cada grupo com a quantidade e
   * o resumo do rodapé só dele; a escolha fica salva com a arrumação das colunas. Usa o GET `<url>/grupos` que `registrarListaConsultavel` registra.
   * Exportar, imprimir e PDF continuam saindo como lista simples.
   */
  agrupavel?: boolean;
}

export function ListaServidor<T extends object, C = undefined>({
  chave,
  url,
  params,
  defs: base,
  ctx,
  chaveLinha,
  rotulo,
  vazio,
  pageSize: pageSizeInicial = 50,
  filtroNaUrl = false,
  recarga,
  onLinha,
  detalhe,
  linhasDetalhe,
  abertas,
  onAlternarAberta,
  ajustarLinha,
  aoMudarConsulta,
  classeLinha,
  classeCelula,
  aoMudarPorPagina,
  acessorioPorPagina,
  topo,
  rodape,
  aoCarregar,
  aoErro,
  alturaMax,
  exportavel,
  imprimir,
  paramsRelatorio,
  pdf,
  camposRelacionados = false,
  agrupavel = false,
}: Props<T, C>) {
  // Os dois hooks têm a mesma forma (ver useFiltroOrdemLocal); a tela escolhe qual vale.
  const estadoLocal = useFiltroOrdemLocal();
  const estadoUrl = useFiltroOrdemNaUrl();
  const estado = filtroNaUrl ? estadoUrl : estadoLocal;
  const [page, setPage] = useState(1);
  // "Por página" com a estrela de padrão (12/11/2026): a lista cuida sozinha, salvo se a tela assumir (`acessorioPorPagina`/`aoMudarPorPagina`).
  const porPaginaDaTela = acessorioPorPagina !== undefined || aoMudarPorPagina !== undefined;
  const pp = usePorPagina({ tela: chave, inicial: pageSizeInicial, ativo: !porPaginaDaTela });
  const [pageSizeDaTela, setPageSizeDaTela] = useState(pageSizeInicial);
  const pageSize = porPaginaDaTela ? pageSizeDaTela : pp.porPagina;
  const [dados, setDados] = useState<Resposta<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [exportando, setExportando] = useState(false);
  const [gerandoPdf, setGerandoPdf] = useState(false);

  const rel = useCamposRelacionados<T>({ chave, url, params, ativo: camposRelacionados, colunas: dados?.colunas, aoRemover: estado.tirarColuna });
  const titulosBase = useMemo(() => titulosDe([...base, ...(rel.defs as DefColuna<T, C>[])]), [base, rel.defs]);
  const calc = useCalculadasServidor(chave, titulosBase, dados?.colunas, dados?.itens, dados?.calculadasComProblema);
  // Os campos extras entram antes da coluna final "acoes" (botão de ações da linha), se a tela tiver uma: ela continua sendo a última.
  const defs = useMemo(() => {
    const ultima = base[base.length - 1];
    const corte = ultima?.nome === "acoes" ? base.length - 1 : base.length;
    return [...base.slice(0, corte), ...rel.defs, ...base.slice(corte), ...calc.defs] as DefColuna<T, C>[];
  }, [base, rel.defs, calc.defs]);
  const tc = useColunasConfiguraveis(chave, defs, { calculadas: calc.painel, extras: rel.painel, td: classeCelula, esconderAgrupadas: agrupavel });

  const paramsFixos = { ...params, calculadas: calc.param, campos: rel.param };
  const chaveParams = JSON.stringify(paramsFixos);
  const valores = (coluna: string) => valoresDoServidor(`${url}/valores`, paramsFixos, estado.filtrosParam, coluna);
  const resumo = useResumoServidor(`${url}/resumo`, { ...paramsFixos, filtros: estado.filtrosParam }, tc.pedidosResumo, recarga);
  // Agrupamento: só as colunas que o servidor conhece e agrupa (não agregadas, não JSON).
  const agrupaveis = useMemo(() => new Set((dados?.colunas ?? []).filter((c) => !c.agregada && c.tipo !== "json").map((c) => c.nome)), [dados?.colunas]);
  // Antes da 1ª resposta vale o salvo (o servidor recusa coluna que não agrupa); depois, só as que a resposta diz que agrupam.
  const agrupar = agrupavel ? tc.layout.agrupar.filter((n) => !dados || agrupaveis.has(n)) : [];
  const agrupando = agrupar.length > 0;
  const grupos = useGruposServidor<T>({
    url,
    params: { ...paramsFixos, filtros: estado.filtrosParam, ordem: estado.ordemParam },
    agrupar,
    pedidos: tc.pedidosResumo,
    page,
    pageSize,
    recarga,
    pronto: rel.pronto && pp.pronto,
  });
  const agruparChave = agrupar.join(",");

  useEffect(() => {
    setPage(1);
    setAberta(null);
  }, [chaveParams, estado.chave]);

  // Trocar o agrupamento volta à página 1 (a paginação passa a contar grupos, ou volta a contar linhas).
  useEffect(() => {
    setPage(1);
  }, [agruparChave]);

  useEffect(() => {
    aoMudarConsulta?.({ filtros: estado.filtrosParam, calculadas: calc.param });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estado.filtrosParam, calc.param]);

  const controladas = abertas != null;
  const estaAberta = (chaveL: string) => (controladas ? abertas.has(chaveL) : aberta === chaveL);

  useEffect(() => {
    // Com campos extras, espera os salvos chegarem: a primeira busca já leva `campos` (sem isso a lista carregaria duas vezes).
    // (e o "por página" salvo, pelo mesmo motivo)
    if (!rel.pronto || !pp.pronto) return;
    let cancelado = false;
    setLoading(true);
    axios
      // Agrupada, a lista só precisa das colunas e do total (as linhas vêm por grupo): uma linha basta.
      .get<Resposta<T>>(url, { params: { ...paramsFixos, filtros: estado.filtrosParam, ordem: estado.ordemParam, page: agrupando ? 1 : page, pageSize: agrupando ? 1 : pageSize } })
      .then(({ data }) => {
        if (cancelado) return;
        setDados(data);
        setErro(null);
        aoCarregar?.(data);
      })
      .catch((err) => {
        if (cancelado) return;
        const mensagem = err.response?.data?.error ?? "Falha ao carregar a lista";
        setErro(mensagem);
        aoErro?.(err.response?.status, mensagem);
      })
      .finally(() => !cancelado && setLoading(false));
    return () => {
      cancelado = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chaveParams, estado.chave, agrupando ? 1 : page, agrupando ? 1 : pageSize, agrupando, recarga, rel.pronto, pp.pronto]);

  // Parâmetros de exportação/impressão: os da lista + filtros e ordem por coluna + colunas visíveis (na ordem da tela) com os títulos da tela.
  function parametrosDeExportacao() {
    const cabecalhos = Object.fromEntries(tc.layout.visiveis.map((n) => [n, tc.titulos[n] ?? n]));
    return { ...paramsFixos, filtros: estado.filtrosParam, ordem: estado.ordemParam, colunasCsv: tc.layout.visiveis.join(","), cabecalhos: JSON.stringify(cabecalhos), ...(paramsRelatorio?.() ?? {}) };
  }

  async function exportarPdf() {
    if (!pdf) return;
    setGerandoPdf(true);
    try {
      await baixarPdfDoServidor(`${url}/pdf`, { titulo: pdf.titulo, params: parametrosDeExportacao(), orientacao: "paisagem", tema: "claro" }, `${pdf.arquivo}_${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível gerar o PDF");
    } finally {
      setGerandoPdf(false);
    }
  }

  function abrirImpressao() {
    if (!imprimir) return;
    // A aba nova lê a especificação do relatório no localStorage (mesma origem); a chave vai na URL.
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    try {
      localStorage.setItem(`caxhub-relatorio-lista:${id}`, JSON.stringify({ titulo: imprimir.titulo, url, params: parametrosDeExportacao(), criadoEm: Date.now() }));
    } catch {
      setErro("Não foi possível preparar a impressão neste navegador");
      return;
    }
    window.open(`/relatorio/lista/${id}`, "_blank");
  }

  async function exportar(formato: "xlsx" | "csv") {
    if (!exportavel) return;
    setExportando(true);
    try {
      const { data } = await axios.get<Blob>(`${url}/${formato}`, { params: parametrosDeExportacao(), responseType: "blob" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(data);
      link.download = `${exportavel}_${new Date().toISOString().slice(0, 10)}.${formato}`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch {
      setErro("Não foi possível exportar");
    } finally {
      setExportando(false);
    }
  }

  const filtrando = estado.filtros.length > 0;
  const cabecalhoExtra = topo?.(dados);
  const defPorNome = new Map(defs.map((d) => [d.nome, d]));
  const tipoDe = (nome: string) => dados?.colunas.find((c) => c.nome === nome);
  const tituloDe = (nome: string) => tc.titulos[nome] ?? nome;
  // "Agrupar por esta coluna" no funil (11/12/2026: o Vitor não quis um botão na barra, quase sempre sem uso). Só colunas que agrupam.
  const agruparDoFunil = (nome: string): AgruparDoFunil | undefined => {
    if (!agrupavel || !agrupaveis.has(nome)) return undefined;
    const i = agrupar.indexOf(nome);
    return {
      nivel: i < 0 ? null : i + 1,
      pode: i >= 0 || agrupar.length < MAX_NIVEIS_AGRUPAR,
      onAlternar: () => tc.layout.agruparPor(i < 0 ? [...agrupar, nome] : agrupar.filter((n) => n !== nome)),
    };
  };

  /** Valor do grupo como aparece na linha: o formato do funil da coluna (o mesmo da aba "Valores"). */
  function textoDoGrupo(coluna: string, g: GrupoServidor): string {
    if (g.chave === null) return "(vazio)";
    const def = defPorNome.get(coluna);
    const api = tipoDe(coluna);
    if (def?.formatarValor) return def.formatarValor(g.valor);
    return api ? formatarValorColuna(g.valor, api.tipo, api.horas) : String(g.valor);
  }

  /** O resumo do rodapé, calculado só sobre o grupo, em cada coluna que tem função escolhida. */
  function resumoDoGrupo(g: GrupoServidor): Record<string, ReactNode> {
    return Object.fromEntries(
      tc.pedidosResumo.map((p) => {
        const api = tipoDe(p.coluna);
        const v = g.valores[`${p.coluna}:${p.funcao}`] ?? null;
        return [p.coluna, api ? formatarResumo(v, p.funcao, api.tipo, defPorNome.get(p.coluna)?.formatarResumo) : String(v ?? "—")];
      }),
    );
  }

  /** Uma linha da lista (com o clique e o detalhe de sempre). Serve à lista simples e às linhas de um grupo do último nível. */
  function renderLinha(original: T, i: number, prefixo = "") {
    const l = ajustarLinha ? ajustarLinha(original) : original;
    const chaveL = chaveLinha(l, i);
    const temDetalhe = detalhe != null || linhasDetalhe != null;
    const clicavel = !!(onLinha || temDetalhe);
    const aoClicar = temDetalhe
      ? controladas
        ? () => onAlternarAberta?.(l, chaveL)
        : () => setAberta((a) => (a === chaveL ? null : chaveL))
      : onLinha
        ? () => onLinha(l)
        : undefined;
    const abertaAqui = temDetalhe && estaAberta(chaveL);
    return (
      <Fragment key={`${prefixo}${chaveL}`}>
        <tr
          className={cn("border-t border-border/60", (tc.temCongelada || prefixo) && "bg-surface", clicavel && "cursor-pointer hover:bg-surface-2", abertaAqui && "bg-surface-2", classeLinha?.(l))}
          onClick={aoClicar}
        >
          {tc.celulas(l, ctx as C)}
        </tr>
        {linhasDetalhe &&
          abertaAqui &&
          linhasDetalhe(l).map((sub) => (
            <tr key={`${chaveL}-${sub.chave}`} className="border-t border-border/40 bg-success/10">
              {tc.celulasDetalhe(sub.valores)}
            </tr>
          ))}
        {detalhe && abertaAqui && (
          <tr className="border-t border-border/60 bg-surface-2/40">
            <td colSpan={tc.nColunas} className="px-5 py-3">
              {detalhe(l)}
            </td>
          </tr>
        )}
      </Fragment>
    );
  }

  /** Linha de aviso dentro de um grupo (carregando, erro, carregar mais), recuada pelo nível. */
  function linhaDoGrupo(chave: string, nivel: number, conteudo: ReactNode) {
    return (
      <tr key={chave} className="border-t border-border/40">
        <td colSpan={tc.nColunas} className="py-1.5 text-[12px] text-muted" style={{ paddingLeft: 35 + nivel * 18 }}>
          {conteudo}
        </td>
      </tr>
    );
  }

  /** O conteúdo de um nó aberto da árvore: os subgrupos (cada um com o que tiver aberto dentro) ou as linhas do grupo. */
  function renderNo(caminho: PassoCaminho[]): ReactNode[] {
    const no = grupos.no(caminho);
    const nivel = caminho.length;
    const k = chaveDoCaminho(caminho);
    if (!no) return [];
    const saida: ReactNode[] = [];
    if (no.tipo === "grupos") {
      const coluna = agrupar[nivel];
      for (const g of no.grupos) {
        const c = caminhoDoGrupo(caminho, coluna, g);
        const aberto = grupos.aberto(c);
        const valor = textoDoGrupo(coluna, g);
        const titulo = tituloDe(coluna);
        saida.push(
          <tr
            key={chaveDoCaminho(c)}
            className={cn("cursor-pointer border-t border-border/60 hover:brightness-95", FUNDO_GRUPO[nivel] ?? FUNDO_GRUPO[FUNDO_GRUPO.length - 1])}
            onClick={() => grupos.alternar(c)}
            aria-expanded={aberto}
          >
            {tc.celulasGrupo(
              <span className="inline-flex items-center gap-1.5">
                <ChevronRight size={14} className={cn("shrink-0 text-muted transition-transform", aberto && "rotate-90")} />
                <span className="text-muted">{titulo}:</span>
                <span className={cn("font-medium text-foreground", g.chave === null && "italic text-muted")}>{valor}</span>
                <span className="font-mono text-[11.5px] text-muted">({g.linhas.toLocaleString("pt-BR")})</span>
              </span>,
              resumoDoGrupo(g),
              nivel,
              `${titulo}: ${valor} (${g.linhas})`,
            )}
          </tr>,
        );
        if (aberto) saida.push(...renderNo(c));
      }
    } else {
      no.linhas.forEach((l, i) => saida.push(renderLinha(l, i, `${k}|`)));
    }
    if (no.erro) saida.push(linhaDoGrupo(`${k}|erro`, nivel, <span className="text-destructive">{no.erro}</span>));
    else if (no.carregando) saida.push(linhaDoGrupo(`${k}|carregando`, nivel, "Carregando…"));
    else if (nivel > 0) {
      const carregados = no.tipo === "grupos" ? no.grupos.length : no.linhas.length;
      if (carregados < no.total)
        saida.push(
          linhaDoGrupo(
            `${k}|mais`,
            nivel,
            <button type="button" onClick={() => grupos.carregarMais(caminho)} className="text-primary hover:underline">
              Carregar mais ({(no.total - carregados).toLocaleString("pt-BR")} restantes)
            </button>,
          ),
        );
    }
    return saida;
  }

  const raiz = grupos.raiz;
  const carregandoCorpo = agrupando ? loading || !raiz || (raiz.carregando && raiz.grupos.length === 0) : loading;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface">
      {(filtrando || estado.ordem.length > 0 || cabecalhoExtra || exportavel || imprimir || pdf || agrupando) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <ChipsFiltros
            filtros={estado.filtros}
            coluna={(n) => {
              const c = dados?.colunas.find((x) => x.nome === n);
              return c ? { tipo: c.tipo, dominio: c.dominio, titulo: tc.titulos[n] } : undefined;
            }}
            onRemover={(n) => estado.aplicarFiltro(n, null)}
            onLimpar={estado.limparFiltros}
          />
          <ChipOrdem ordem={estado.ordem} titulos={tc.titulos} onLimpar={estado.limparOrdem} />
          {agrupando && (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11.5px] font-medium text-foreground">
              <span className="text-muted">Agrupado:</span>
              {agrupar.map((n, i) => {
                // A coluna agrupada sai da tabela (e o cabeçalho com ela): a ordem dos grupos (A→Z / Z→A) muda aqui, no nome do nível.
                const desc = estado.ordem.find((o) => o.coluna === n)?.direcao === "desc";
                return (
                  <span key={n} className="inline-flex items-center gap-0.5">
                    {i > 0 && <span className="px-0.5 text-muted">›</span>}
                    <button
                      type="button"
                      onClick={() => estado.ordenarComo(n, desc ? "asc" : "desc")}
                      title={`Grupos de ${tituloDe(n)} em ordem ${desc ? "decrescente" : "crescente"}: clique para inverter`}
                      className="inline-flex items-center gap-0.5 rounded hover:text-primary"
                    >
                      {tituloDe(n)}
                      <span className="font-mono text-[10.5px] text-muted">{desc ? "↓" : "↑"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => tc.layout.agruparPor(agrupar.slice(0, i).concat(agrupar.slice(i + 1)))}
                      aria-label={`Tirar ${tituloDe(n)} do agrupamento`}
                      title={`Tirar ${tituloDe(n)} do agrupamento`}
                      className="text-muted hover:text-foreground"
                    >
                      ✕
                    </button>
                  </span>
                );
              })}
              {agrupar.length > 1 && (
                <button type="button" onClick={() => tc.layout.agruparPor([])} className="ml-1 text-muted hover:text-foreground" title="Desfazer o agrupamento">
                  Limpar
                </button>
              )}
            </span>
          )}
          {cabecalhoExtra}
          {(exportavel || imprimir || pdf) && (
            <div className="ml-auto flex items-center gap-2">
              {exportavel && (
                <DropdownMenu>
                  <DropdownMenu.Trigger>
                    <button
                      type="button"
                      disabled={exportando || loading || (dados?.total ?? 0) === 0}
                      title="Baixa todas as linhas do filtro atual, com as colunas visíveis"
                      className="rounded-md border border-border px-2.5 py-1 text-[12.5px] text-muted transition hover:bg-surface-2 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {exportando ? "Exportando…" : "Exportar ▾"}
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content className="w-44">
                    <DropdownMenu.Item onSelect={() => void exportar("xlsx")}>Excel (.xlsx)</DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={() => void exportar("csv")}>CSV</DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu>
              )}
              {pdf && (
                <button
                  type="button"
                  onClick={exportarPdf}
                  disabled={gerandoPdf || loading || (dados?.total ?? 0) === 0}
                  title="Gera um PDF com todas as linhas do filtro atual e as colunas visíveis, sem cortar nada (listas grandes podem levar alguns segundos)"
                  className="rounded-md border border-border px-2.5 py-1 text-[12.5px] text-muted transition hover:bg-surface-2 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {gerandoPdf ? "Gerando PDF…" : "Exportar PDF"}
                </button>
              )}
              {imprimir && (
                <button
                  type="button"
                  onClick={abrirImpressao}
                  disabled={loading || (dados?.total ?? 0) === 0}
                  title="Abre o relatório para imprimir (ou salvar em PDF) com todas as linhas do filtro atual e as colunas visíveis"
                  className="rounded-md border border-border px-2.5 py-1 text-[12.5px] text-muted transition hover:bg-surface-2 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Imprimir
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {erro && <p className="px-3 py-2 text-sm text-destructive">{erro}</p>}
      <div className={cn(alturaMax ? "overflow-auto" : "overflow-x-auto", alturaMax)}>
        <table className={tc.classeTabela} style={tc.estiloTabela} aria-busy={loading}>
          {tc.colgroup}
          <thead className="sticky top-0 z-10">{tc.cabecalho({ colunas: dados?.colunas, estado, valores, agrupar: agruparDoFunil })}</thead>
          <tbody>
            {carregandoCorpo && <SkeletonLinhas linhas={6} colunas={tc.nColunas} />}
            {!carregandoCorpo && (agrupando ? renderNo([]) : dados?.itens.map((original, i) => renderLinha(original, i)))}
            {!carregandoCorpo && dados?.itens.length === 0 && (
              <tr>
                <td colSpan={tc.nColunas} className="px-5 py-8 text-center text-sm text-muted">
                  {filtrando ? "Nada encontrado com esses filtros." : vazio}
                </td>
              </tr>
            )}
          </tbody>
          <tfoot className="sticky bottom-0 z-10">{tc.rodape({ colunas: dados?.colunas, ...resumo })}</tfoot>
        </table>
      </div>
      {rodape?.(dados)}
      <Pagination
        page={page}
        pageSize={pageSize}
        total={agrupando ? (raiz?.total ?? 0) : (dados?.total ?? 0)}
        loading={carregandoCorpo}
        onPageChange={setPage}
        label={agrupando ? `grupos (${(dados?.total ?? 0).toLocaleString("pt-BR")} ${rotulo})` : rotulo}
        onPageSizeChange={(n) => {
          if (porPaginaDaTela) setPageSizeDaTela(n);
          else pp.mudar(n);
          setPage(1);
          aoMudarPorPagina?.(n);
        }}
        acessorioPorPagina={porPaginaDaTela ? acessorioPorPagina : pp.estrela}
      />
    </div>
  );
}
