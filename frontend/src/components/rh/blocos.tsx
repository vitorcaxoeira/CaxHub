import { ReactNode, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { cn } from "../../lib/cn";
import { AvisoFechavel } from "../ui/AvisoFechavel";
import { Skeleton } from "../ui/Skeleton";
import { TabelaLocal } from "../colunas/TabelaLocal";
import type { ColunaLocal, LeitorDeValor } from "../colunas/aplicarLocal";
import type { DefColuna } from "../colunas/useColunasConfiguraveis";
import { BarraFiltrosRh } from "./BarraFiltrosRh";
import type { FiltroRhOcultavel } from "./filtroStore";
import { fmtVariacao } from "./formato";
import type { RespostaBase } from "./useRh";

// Peças visuais comuns às telas de RH. A ideia de todas as telas é a mesma:
//   1. cabeçalho com o que a tela responde e a barra de filtros única;
//   2. linha de KPIs, cada um com "como calculamos" e, quando faz sentido, comparação;
//   3. painéis com gráfico + a definição do número ao alcance de um clique.
// Número que a base não sustenta aparece como "—" com o motivo, nunca como zero.

export function PaginaRh({
  titulo,
  pergunta,
  resposta,
  carregando,
  erro,
  children,
  rodape,
  escopoPadrao = "Só empregados (padrão desta tela: terceiros e parceiros não seguem a jornada CLT).",
  filtrosOcultos,
}: {
  titulo: string;
  /** A pergunta de negócio que a tela responde, em uma frase. */
  pergunta: string;
  resposta: RespostaBase | null;
  carregando: boolean;
  erro: string | null;
  children: ReactNode;
  rodape?: ReactNode;
  /** Aviso do recorte de tipo de colaborador, quando ele vem do padrão da tela e não de uma escolha. */
  escopoPadrao?: string;
  /** Filtros da barra que não se aplicam aos dados da tela (somem da barra). */
  filtrosOcultos?: readonly FiltroRhOcultavel[];
}) {
  const escopoImplicito = resposta?.filtro.tipcolImplicito;
  return (
    <div className="space-y-5">
      <header>
        <p className="font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Pessoas</p>
        <h1 className="font-display text-2xl font-bold text-foreground">{titulo}</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">{pergunta}</p>
      </header>

      <BarraFiltrosRh escopoPadrao={escopoImplicito ? escopoPadrao : undefined} ocultar={filtrosOcultos} />

      {resposta && !resposta.acesso.individual && (
        <Aviso tom="info">
          Visão agregada: nomes e valores individuais ficam com o RH, e grupos com menos de 3 pessoas não são detalhados.
        </Aviso>
      )}
      {!!resposta?.categoriasIgnoradas && (
        <Aviso tom="info">
          {resposta.categoriasIgnoradas === 1 ? "1 categoria eSocial ignorada" : `${resposta.categoriasIgnoradas} categorias eSocial ignoradas`}: os
          colaboradores {resposta.categoriasIgnoradas === 1 ? "dela" : "delas"} não entram em nenhum número.{" "}
          <Link to="/rh/configuracao" className="font-medium text-primary underline underline-offset-2">
            Ver configuração
          </Link>
        </Aviso>
      )}
      {erro && <Aviso tom="erro">{erro}</Aviso>}

      <div className={cn("space-y-5 transition-opacity", carregando && resposta && "opacity-60")}>
        {!resposta && carregando ? <EsqueletoTela /> : resposta ? children : null}
      </div>
      {rodape}
    </div>
  );
}

function EsqueletoTela() {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-72" />
      <div className="grid gap-5 lg:grid-cols-2">
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}

export function Aviso({ tom, children }: { tom: "info" | "erro" | "alerta"; children: ReactNode }) {
  const cores = {
    info: "border-border bg-surface-2 text-muted",
    erro: "border-destructive/40 bg-destructive/10 text-destructive",
    alerta: "border-warning/40 bg-warning/10 text-foreground",
  }[tom];
  return <AvisoFechavel className={cn("rounded-md border px-4 py-2 text-sm", cores)}>{children}</AvisoFechavel>;
}

/** "Como calculamos": definição do número, recolhida por padrão. */
export function ComoCalculamos({ children }: { children: ReactNode }) {
  const [aberto, setAberto] = useState(false);
  return (
    <div className="text-[11.5px] text-muted">
      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        className="inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:text-foreground"
        aria-expanded={aberto}
      >
        Como calculamos
        <svg width="9" height="9" viewBox="0 0 10 10" className={cn("transition-transform", aberto && "rotate-180")} aria-hidden="true">
          <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {aberto && <div className="mt-1.5 rounded-md bg-surface-2 px-3 py-2 leading-relaxed text-foreground/80">{children}</div>}
    </div>
  );
}

export function Painel({
  titulo,
  descricao,
  ajuda,
  acao,
  corpoJusto,
  className,
  children,
}: {
  titulo: string;
  descricao?: ReactNode;
  ajuda?: ReactNode;
  acao?: ReactNode;
  /** Corpo com respiro de 6 px nas laterais e embaixo (lista de linhas com contorno), em vez dos 16 px de gráfico e tabela. */
  corpoJusto?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    // min-w-0: o Painel costuma ser item de grid (GradeDePaineis); sem ele, a tabela de colunas configuráveis (largura fixa por coluna)
    // alarga o painel inteiro e estoura a página no celular, em vez de rolar dentro da própria tabela.
    <section className={cn("min-w-0 rounded-lg border border-border bg-surface", corpoJusto ? "px-1.5 pb-2 pt-4" : "p-4", className)}>
      {/* Padrão de card do sistema (Vitor, 17/12/2026): cabeçalho em faixa, de ponta a ponta, separado do corpo por uma linha. */}
      <div className={cn("-mt-4 mb-3 flex items-center justify-between gap-3 rounded-t-lg border-b border-border px-4 py-1.5", corpoJusto ? "-mx-1.5 mb-1.5" : "-mx-4")}>
        <div>
          <h2 className="font-display text-[15px] font-semibold text-foreground">{titulo}</h2>
          {descricao && <p className="mt-0.5 text-[12px] text-muted">{descricao}</p>}
        </div>
        {acao}
      </div>
      {children}
      {ajuda && (
        <div className="mt-3 border-t border-border pt-2">
          <ComoCalculamos>{ajuda}</ComoCalculamos>
        </div>
      )}
    </section>
  );
}

/** Número solto (célula de tabela, frase) que abre os dados de origem. */
export function LinkOrigem({ onClick, titulo = "Ver os dados de origem", discreto, children }: { onClick: () => void; titulo?: string; /** Em matriz de números: sem cor nem sublinhado até o mouse passar. */ discreto?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={titulo}
      className={cn("rounded underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring", discreto ? "hover:text-primary hover:underline" : "text-primary underline hover:no-underline")}
    >
      {children}
    </button>
  );
}

export type TomKpi = "neutro" | "bom" | "atencao" | "ruim";

const tomTexto: Record<TomKpi, string> = {
  neutro: "text-foreground",
  bom: "text-success",
  atencao: "text-warning",
  ruim: "text-destructive",
};

export function Kpi({
  rotulo,
  valor,
  sub,
  tom = "neutro",
  variacao,
  bomQuando = "cair",
  vsRotulo,
  onClick,
  ativo,
  ajuda,
  restrito,
}: {
  rotulo: string;
  valor: string;
  sub?: ReactNode;
  tom?: TomKpi;
  /** Variação percentual já calculada pelo backend (12,3 = +12,3%). */
  variacao?: number | null;
  /** O que é bom: o valor subir (receita, retenção) ou cair (turnover, absenteísmo, custo). */
  bomQuando?: "subir" | "cair";
  vsRotulo?: string;
  onClick?: () => void;
  ativo?: boolean;
  ajuda?: ReactNode;
  /** Valor escondido por privacidade (grupo pequeno / sem o papel rh). */
  restrito?: boolean;
}) {
  const Raiz = onClick ? "button" : "div";
  const bom = variacao == null ? null : bomQuando === "subir" ? variacao > 0 : variacao < 0;
  return (
    <div className={cn("rounded-lg border bg-surface p-4", ativo ? "border-primary" : "border-border", onClick && !ativo && "hover:border-primary/60")}>
      <Raiz
        type={onClick ? "button" : undefined}
        onClick={onClick}
        title={onClick ? "Ver os dados de origem" : undefined}
        className={cn("block w-full rounded text-left", onClick && "cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
      >
        <p className="text-[11.5px] font-medium text-muted">{rotulo}</p>
        <p className={cn("mt-1 font-display text-[26px] font-bold leading-tight", restrito ? "text-muted" : tomTexto[tom])} title={restrito ? "Restrito ao papel RH (grupo pequeno)" : undefined}>
          {restrito ? "—" : valor}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted">
          {variacao != null && !restrito && (
            <span className={cn("font-semibold", variacao === 0 ? "text-muted" : bom ? "text-success" : "text-destructive")}>
              {variacao > 0 ? "▲" : variacao < 0 ? "▼" : "•"} {fmtVariacao(variacao)}
              {vsRotulo ? <span className="font-normal text-muted"> {vsRotulo}</span> : null}
            </span>
          )}
          {sub && <span>{sub}</span>}
        </div>
      </Raiz>
      {ajuda && (
        <div className="mt-2">
          <ComoCalculamos>{ajuda}</ComoCalculamos>
        </div>
      )}
    </div>
  );
}

export function GradeKpis({ children, colunas = 4 }: { children: ReactNode; colunas?: 3 | 4 | 5 | 6 }) {
  const cls = { 3: "lg:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5", 6: "lg:grid-cols-6" }[colunas];
  return <div className={cn("grid grid-cols-2 gap-3", cls)}>{children}</div>;
}

export function VazioRh({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted">{children}</p>;
}

export interface ColunaTabelaRh<T> {
  titulo: string;
  render: (l: T) => ReactNode;
  alinhar?: "esq" | "dir";
  largura?: string;
  /** Com `chave` na tabela: nome técnico da coluna (o mesmo que fica salvo na arrumação do usuário). */
  nome?: string;
  /** Com `chave`: tipo do valor, para o funil (filtro) e o resumo do rodapé. */
  tipo?: "texto" | "inteiro" | "decimal" | "data";
  /** Com `chave` e tipo "decimal": a coluna guarda HORAS e aparece em HH:MM; o funil filtra, ordena e lista em HH:MM. */
  horas?: boolean;
  /** Com `chave`: o valor da coluna na linha (o que filtra, ordena e soma); sem ele, o campo de mesmo nome. */
  valor?: (l: T) => unknown;
  /** Formato do resumo do rodapé (soma, média...) na unidade da coluna. */
  formatarResumo?: (v: number) => string;
}

/**
 * Tabela simples e legível (sem paginação: lista longa rola dentro do card, ver `alturaMax`). Com `chave`, ganha filtro e ordem por coluna,
 * resumo no rodapé (soma, média...) e colunas calculadas por fórmula (29/10/2026): aí cada coluna precisa de `nome` e `tipo` (e `valor`).
 */
export function Tabela<T>({
  colunas,
  linhas,
  vazio = "Sem dados no período.",
  chave,
  alturaMax = "max-h-[34rem]",
}: {
  colunas: ColunaTabelaRh<T>[];
  linhas: T[];
  vazio?: string;
  chave?: string;
  /** Classe de altura máxima (padrão "max-h-[34rem]", regra dos cards de Pessoas): todas as linhas entram e o resto rola, com o
   * cabeçalho (e o resumo, com `chave`) parado. Só um "Top N" declarado no título corta linhas. */
  alturaMax?: string;
}) {
  if (!linhas.length) return <VazioRh>{vazio}</VazioRh>;
  if (chave) return <TabelaRhConfiguravel chave={chave} colunas={colunas} linhas={linhas} alturaMax={alturaMax} />;
  return (
    <div className={cn("overflow-auto", alturaMax)}>
      <table className="w-full border-collapse text-[13px]">
        <thead className="sticky top-0 z-[1] bg-surface">
          <tr className="border-b border-border">
            {colunas.map((c) => (
              <th
                key={c.titulo}
                className={cn("px-2 py-2 font-mono text-[10px] font-medium uppercase tracking-wider text-muted", c.alinhar === "dir" ? "text-right" : "text-left")}
                style={c.largura ? { width: c.largura } : undefined}
              >
                {c.titulo}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l, i) => (
            <tr key={i} className="border-b border-border/60 last:border-0 hover:bg-surface-2/60">
              {colunas.map((c) => (
                <td key={c.titulo} className={cn("px-2 py-1.5 text-foreground", c.alinhar === "dir" && "text-right tabular-nums")}>
                  {c.render(l)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A Tabela com o kit de colunas: as definições vêm das colunas da tela (a assinatura estável evita refazer os hooks a cada render do pai). */
function TabelaRhConfiguravel<T>({ chave, colunas, linhas, alturaMax }: { chave: string; colunas: ColunaTabelaRh<T>[]; linhas: T[]; alturaMax?: string }) {
  const ultimas = useRef(colunas);
  ultimas.current = colunas;
  const assinatura = colunas.map((c) => `${c.nome ?? c.titulo}|${c.titulo}|${c.alinhar ?? ""}|${c.tipo ?? ""}|${c.horas ? "h" : ""}`).join(";");
  const defs = useMemo<DefColuna<T>[]>(
    () =>
      colunas.map((c) => {
        const nome = c.nome ?? c.titulo;
        return {
          nome,
          titulo: c.titulo || nome,
          direita: c.alinhar === "dir",
          fixa: colunas[0] === c,
          largura: 140,
          formatarResumo: c.formatarResumo,
          render: (l: T) => ultimas.current.find((x) => (x.nome ?? x.titulo) === nome)?.render(l),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assinatura],
  );
  const locais = useMemo<ColunaLocal[]>(() => colunas.map((c) => ({ nome: c.nome ?? c.titulo, tipo: c.tipo ?? "texto", horas: c.horas })), [assinatura]); // eslint-disable-line react-hooks/exhaustive-deps
  const ler = useMemo<LeitorDeValor<T>>(
    () => (l, nome) => {
      const c = ultimas.current.find((x) => (x.nome ?? x.titulo) === nome);
      return c?.valor ? c.valor(l) : (l as unknown as Record<string, unknown>)[nome];
    },
    [],
  );
  return <TabelaLocal<T> chave={chave} defs={defs} colunas={locais} linhas={linhas} ler={ler} chaveLinha={(_, i) => String(i)} vazio="" alturaMax={alturaMax} />;
}
