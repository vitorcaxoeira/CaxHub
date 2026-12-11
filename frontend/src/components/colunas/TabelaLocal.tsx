import { type ReactNode, useEffect, useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { Pagination } from "../ui/Pagination";
import { usePorPagina } from "../ui/padroesFiltros/usePorPagina";
import { SkeletonLinhas } from "../ui/Skeleton";
import { agruparLocal, type ColunaLocal, type GrupoLocal, type LeitorDeValor } from "./aplicarLocal";
import { caminhoDoGrupo, chaveDoCaminho, type PassoCaminho } from "./agrupamento";
import { agruparDoFunil, ChipAgrupamento, fundoDoNivel, resumoDoGrupo, RotuloDoGrupo, textoDoGrupo } from "./GrupoVisual";
import { type DefColuna, titulosDe } from "./useColunasConfiguraveis";
import { useTabelaLocalConfiguravel } from "./useTabelaLocalConfiguravel";

/**
 * Tabela que já está inteira na tela (itens de uma nota, movimentos de um produto...) com colunas configuráveis, filtro e ordem por coluna,
 * resumo no rodapé (soma, média...) e colunas calculadas por fórmula (29/10/2026). Só declara as colunas (`defs`) e como filtrá-las
 * (`colunas`); `defs`, `colunas` e `linhas` precisam ser estáveis (constante do módulo ou useMemo). Para uma lista paginada no servidor, ListaServidor.
 */
interface Props<T, C> {
  /** Chave da arrumação das colunas e das calculadas (ex.: "mercado.pedido.itens-produto"). */
  chave: string;
  defs: DefColuna<T, C>[];
  /** Como cada coluna filtra e ordena (tipo do valor). */
  colunas: ColunaLocal[];
  linhas: T[];
  chaveLinha: (linha: T, indice: number) => string;
  vazio: string;
  /** Texto das colunas cujo valor na tela difere do campo (ex.: "código — descrição"). */
  ler?: LeitorDeValor<T>;
  ctx?: C;
  loading?: boolean;
  alturaMax?: string;
  classeLinha?: (linha: T) => string | undefined;
  onLinha?: (linha: T) => void;
  /**
   * Linha de total que NÃO é soma das linhas (24/11/2026, Rentabilidade por CC: razões e percentuais calculados sobre o recorte inteiro): é uma linha
   * `T` como as outras, desenhada no rodapé com as mesmas colunas visíveis e na mesma ordem do usuário, acima do resumo (Σ). Aparece quando há linhas.
   */
  linhaDeTotal?: T;
  /**
   * Paginação NO NAVEGADOR (18/11/2026, Vínculo de Consultores): as linhas que passam nos filtros/ordem são divididas em páginas, com o seletor
   * "Por página" (e a estrela de padrão, chave = `chave`). Sem isto a tabela mostra tudo, como sempre. O resumo do rodapé continua sobre TODAS as
   * linhas filtradas, não só as da página.
   */
  paginacao?: { inicial: number; rotulo?: string };
  /**
   * Agrupamento NO NAVEGADOR (11/12/2026; ligado em todas as tabelas, `false` desliga): "Agrupar por esta coluna" no funil, até 4 níveis, cada grupo
   * com a quantidade e o resumo do rodapé só dele; a coluna agrupada sai da tabela e a escolha fica salva com a arrumação. Com `paginacao`, as
   * páginas contam os grupos do 1º nível.
   */
  agrupavel?: boolean;
}

export function TabelaLocal<T, C = undefined>({
  chave,
  defs,
  colunas,
  linhas,
  chaveLinha,
  vazio,
  ler,
  ctx,
  loading = false,
  alturaMax,
  classeLinha,
  onLinha,
  linhaDeTotal,
  paginacao,
  agrupavel = true,
}: Props<T, C>) {
  const titulos = useMemo(() => titulosDe(defs), [defs]);
  const { t, tc, defs: todasDefs } = useTabelaLocalConfiguravel(chave, defs, linhas, colunas, { ler, titulos, agrupavel });

  // Agrupamento: só colunas que a tabela conhece (as da tela e as calculadas).
  const colunaLocal = (nome: string) => t.colunasLocais.find((c) => c.nome === nome);
  const agrupar = agrupavel ? tc.layout.agrupar.filter((n) => !!colunaLocal(n)) : [];
  const agrupando = agrupar.length > 0;
  const direcaoDe = (nome: string) => (t.estado.ordem.find((o) => o.coluna === nome)?.direcao === "desc" ? "desc" : "asc");
  const gruposDe = (parte: T[], nome: string): GrupoLocal<T>[] => agruparLocal(parte, colunaLocal(nome)!, direcaoDe(nome), t.ler);
  const gruposRaiz = useMemo(
    () => (agrupando ? gruposDe(t.linhas, agrupar[0]) : []),
    // `gruposDe` lê a ordem e as colunas de `t`; a chave abaixo resume o que muda os grupos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [agrupando, t.linhas, agrupar.join(","), t.estado.ordem, t.colunasLocais, t.ler],
  );
  // Grupos abertos (chave do caminho); mudar o agrupamento ou os filtros fecha todos.
  const [abertos, setAbertos] = useState<ReadonlySet<string>>(new Set());
  const chaveEstrutura = JSON.stringify([agrupar, t.estado.filtros]);
  useEffect(() => setAbertos(new Set()), [chaveEstrutura]);
  const alternar = (k: string) =>
    setAbertos((atual) => {
      const novo = new Set(atual);
      if (novo.has(k)) {
        // Fechar fecha também os de dentro (a chave deles começa pela deste grupo).
        const prefixo = `${k.slice(0, -1)},`;
        for (const x of atual) if (x === k || x.startsWith(prefixo)) novo.delete(x);
      } else novo.add(k);
      return novo;
    });
  const defPorNome = useMemo(() => new Map(todasDefs.map((d) => [d.nome, d])), [todasDefs]);
  const tipoDe = (nome: string) => t.colunas.find((c) => c.nome === nome);
  const formatoDe = (nome: string) => defPorNome.get(nome)?.formatarResumo;
  const tituloDe = (nome: string) => tc.titulos[nome] ?? nome;

  const pp = usePorPagina({ tela: chave, inicial: paginacao?.inicial ?? 10, ativo: !!paginacao });
  const [pagina, setPagina] = useState(1);
  // Mudou o filtro, a ordem ou o tamanho da página: volta para a primeira (senão a pessoa fica numa página que já não existe).
  const chaveConsulta = JSON.stringify([t.estado.filtros, t.estado.ordem, pp.porPagina, agrupar]);
  useEffect(() => setPagina(1), [chaveConsulta]);
  // Agrupada, a paginação conta os grupos do 1º nível.
  const total = agrupando ? gruposRaiz.length : t.linhas.length;
  const totalPaginas = Math.max(1, Math.ceil(total / pp.porPagina));
  // Recarregar os dados (ex.: depois de salvar um vínculo) não tira a pessoa da página; só encolhe se a lista encolheu.
  const paginaAtual = Math.min(pagina, totalPaginas);
  const fatia = <X,>(xs: X[]) => (paginacao ? xs.slice((paginaAtual - 1) * pp.porPagina, paginaAtual * pp.porPagina) : xs);
  const linhasDaPagina = fatia(t.linhas);

  const renderLinha = (l: T, i: number, prefixo = "") => (
    <tr
      key={`${prefixo}${chaveLinha(l, i)}`}
      className={cn("border-t border-border/60", (tc.temCongelada || prefixo) && "bg-surface", onLinha && "cursor-pointer hover:bg-surface-2", classeLinha?.(l))}
      onClick={onLinha ? () => onLinha(l) : undefined}
    >
      {tc.celulas(l, ctx as C)}
    </tr>
  );

  /** Os grupos de um nível (cada um com o que tiver aberto dentro): subgrupos até o último nível, depois as linhas. */
  function renderGrupos(grupos: GrupoLocal<T>[], caminho: PassoCaminho[]): ReactNode[] {
    const nivel = caminho.length;
    const coluna = agrupar[nivel];
    const titulo = tituloDe(coluna);
    return grupos.flatMap((g) => {
      const c = caminhoDoGrupo(caminho, coluna, g);
      const k = chaveDoCaminho(c);
      const aberto = abertos.has(k);
      const valor = textoDoGrupo(g.valor, g.chave, defPorNome.get(coluna), tipoDe(coluna));
      const linha = (
        <tr key={k} className={cn("cursor-pointer border-t border-border/60 hover:brightness-95", fundoDoNivel(nivel))} onClick={() => alternar(k)} aria-expanded={aberto}>
          {tc.celulasGrupo(
            <RotuloDoGrupo titulo={titulo} valor={valor} linhas={g.linhas.length} aberto={aberto} vazio={g.chave === null} />,
            resumoDoGrupo(t.resumirDe(g.linhas, tc.pedidosResumo).valores, tc.pedidosResumo, tipoDe, formatoDe),
            nivel,
            `${titulo}: ${valor} (${g.linhas.length})`,
          )}
        </tr>
      );
      if (!aberto) return [linha];
      return [linha, ...(nivel + 1 < agrupar.length ? renderGrupos(gruposDe(g.linhas, agrupar[nivel + 1]), c) : g.linhas.map((l, i) => renderLinha(l, i, `${k}|`)))];
    });
  }

  return (
    <div className="overflow-hidden rounded-md border border-border bg-surface">
      {t.barraCom(
        agrupando ? (
          <ChipAgrupamento
            agrupar={agrupar}
            titulo={tituloDe}
            desc={(n) => direcaoDe(n) === "desc"}
            onInverter={(n) => t.estado.ordenarComo(n, direcaoDe(n) === "desc" ? "asc" : "desc")}
            onAgruparPor={tc.layout.agruparPor}
          />
        ) : null,
      )}
      {/* Sem altura máxima por padrão (04/11/2026): a tabela cresce com a página, como antes do kit de colunas. */}
      <div className={cn(alturaMax ? "overflow-auto" : "overflow-x-auto", alturaMax)}>
        <table className={tc.classeTabela} style={tc.estiloTabela} aria-busy={loading}>
          {tc.colgroup}
          <thead className="sticky top-0 z-10">{tc.cabecalho({
              colunas: t.colunas,
              estado: t.estado,
              valores: t.valores,
              agrupar: (nome) => agruparDoFunil(nome, agrupar, agrupavel && !!colunaLocal(nome), tc.layout.agruparPor),
            })}</thead>
          <tbody>
            {loading && <SkeletonLinhas linhas={4} colunas={tc.nColunas} />}
            {!loading && (agrupando ? renderGrupos(fatia(gruposRaiz), []) : linhasDaPagina.map((l, i) => renderLinha(l, i)))}
            {!loading && t.linhas.length === 0 && (
              <tr>
                <td colSpan={tc.nColunas} className="px-4 py-6 text-center text-sm text-muted">
                  {linhas.length === 0 ? vazio : "Nada encontrado com esses filtros."}
                </td>
              </tr>
            )}
          </tbody>
          <tfoot className="sticky bottom-0 z-10">
            {!loading && linhaDeTotal && t.linhas.length > 0 && <tr className="border-t-2 border-border bg-surface-2 font-semibold text-foreground">{tc.celulas(linhaDeTotal, ctx as C)}</tr>}
            {!loading && tc.rodape({ colunas: t.colunas, resultado: t.resumir(tc.pedidosResumo) })}
          </tfoot>
        </table>
      </div>
      {paginacao && (
        <Pagination
          page={paginaAtual}
          pageSize={pp.porPagina}
          total={total}
          loading={loading}
          onPageChange={setPagina}
          label={agrupando ? `grupos (${t.linhas.length.toLocaleString("pt-BR")} ${paginacao.rotulo ?? "registros"})` : (paginacao.rotulo ?? "registros")}
          onPageSizeChange={pp.mudar}
          acessorioPorPagina={pp.estrela}
        />
      )}
    </div>
  );
}

