import { ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { diasEntre, montarEscalaGantt } from "../../lib/gantt";
import { fmtCompacto, fmtInt, fmtPct } from "./formato";
import { VazioRh } from "./blocos";

// Gráficos das telas de RH, em SVG/HTML puro (o projeto não tem biblioteca de gráfico) e com as
// cores do tema, claro e escuro. Todos aceitam dado vazio e mostram "Sem dados" em vez de um eixo
// vazio, e todos têm o valor exato ao alcance do mouse (tooltip) e na legenda.

export const PALETA = [
  "var(--primary)",
  "var(--warning)",
  "var(--destructive)",
  "color-mix(in srgb, var(--primary) 55%, var(--foreground))",
  "color-mix(in srgb, var(--warning) 50%, var(--surface))",
  "color-mix(in srgb, var(--destructive) 50%, var(--surface))",
  "color-mix(in srgb, var(--primary) 40%, var(--surface))",
  "var(--muted)",
];

export type CorSerie = "primary" | "warning" | "destructive" | "muted" | "foreground" | "success";

const COR: Record<CorSerie, string> = {
  primary: "var(--primary)",
  warning: "var(--warning)",
  destructive: "var(--destructive)",
  muted: "color-mix(in srgb, var(--muted) 55%, var(--surface))",
  foreground: "var(--foreground)",
  success: "var(--success)",
};

// ---------------------------------------------------------------------------------------------
// Regra dos cards de Pessoas (Vitor, 04/12/2026): todo card traz TODOS os registros e não cresce; o que passa da altura padrão
// aparece rolando dentro dele. Por isso a rolagem é o padrão destes componentes. Exceção: um indicador "Top N" declarado, com o
// número no próprio título (ex.: "Top 10 maiores salários"), que corta os dados de propósito.
// ---------------------------------------------------------------------------------------------

/** Altura máxima da lista = fim da N-ésima linha, medida no DOM (linhas com detalhe são mais altas; um valor fixo erraria o card).
 * Sem rolagem (até N itens) devolve undefined e a lista fica com a altura natural. */
function useAlturaDeLinhas<E extends HTMLElement>(visiveis: number, total: number) {
  const ref = useRef<E>(null);
  const rola = total > visiveis;
  const [altura, setAltura] = useState<number>();
  useLayoutEffect(() => {
    const ultima = rola ? (ref.current?.children[visiveis - 1] as HTMLElement | undefined) : undefined;
    const nova = ultima ? ultima.offsetTop + ultima.offsetHeight || undefined : undefined;
    setAltura((atual) => (atual === nova ? atual : nova));
  });
  return { ref, rola, estilo: altura ? { maxHeight: altura } : undefined };
}

// ---------------------------------------------------------------------------------------------
// Barras horizontais: ranking, distribuição.
// ---------------------------------------------------------------------------------------------

export interface ItemBarra {
  rotulo: string;
  valor: number | null;
  /** Texto à direita da barra; padrão: o valor formatado. */
  texto?: string;
  /** Linha pequena sob o rótulo (ex.: "12 pessoas"). */
  detalhe?: string;
  cor?: CorSerie;
  /** Valor de comparação (ex.: ano anterior): barra laranja (cor de aviso do tema) com trilho claro, logo sob a principal.
   * Com ao menos um item comparado, a lista vira "modo comparação": linhas zebradas e, no lugar do número anterior, o selo de variação
   * (▲ +346% / ▼ -46% / NOVO). O número anterior fica no tooltip e na legenda (LegendaComparacao) do card. */
  anterior?: number | null;
}

/** Selo (pílula) de variação do valor contra o anterior: ▲ verde, ▼ vermelho, "NOVO" (azul) quando não havia nada antes. */
function SeloVariacao({ valor, anterior }: { valor: number | null; anterior: number }) {
  const v = valor ?? 0;
  const pilula = (cor: string, children: ReactNode) => (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold tabular-nums"
      style={{ color: cor, background: `color-mix(in srgb, ${cor} 14%, transparent)` }}
    >
      {children}
    </span>
  );
  if (anterior === 0) return v === 0 ? null : pilula("var(--info)", <span className="font-bold tracking-wide">NOVO</span>);
  const pct = Math.round(((v - anterior) / Math.abs(anterior)) * 100);
  if (pct === 0) return pilula("var(--muted)", "= 0%");
  const subiu = pct > 0;
  return pilula(
    subiu ? "var(--success)" : "var(--destructive)",
    <>
      <span aria-hidden className="text-[8px]">{subiu ? "▲" : "▼"}</span>
      {subiu ? "+" : ""}
      {pct}%
    </>
  );
}

export function BarrasH({
  itens,
  formato = fmtInt,
  linhasVisiveis = 10,
  vazio = "Sem dados no período.",
  maximo,
  aoClicar,
}: {
  itens: ItemBarra[];
  formato?: (v: number) => string;
  /** Altura do card em linhas (padrão 10): todas as barras entram, e o que passar disso aparece rolando dentro dele. */
  linhasVisiveis?: number;
  vazio?: string;
  maximo?: number;
  /** Barra que abre os dados de origem: devolva a ação do item ou undefined se ele não abre nada. */
  aoClicar?: (item: ItemBarra) => (() => void) | undefined;
}) {
  const lista = itens.filter((i) => i.valor != null || i.texto);
  const { ref, rola, estilo } = useAlturaDeLinhas<HTMLUListElement>(linhasVisiveis, lista.length);
  if (!lista.length) return <VazioRh>{vazio}</VazioRh>;
  const max = maximo ?? Math.max(...lista.map((i) => Math.max(Math.abs(i.valor ?? 0), Math.abs(i.anterior ?? 0))), 1);
  const comparando = lista.some((i) => i.anterior != null);
  return (
    <ul
      ref={ref}
      className={cn(comparando ? "space-y-1.5" : "space-y-2", rola && cn("relative -mx-1 overflow-y-auto px-1", comparando ? "pr-1.5" : "pr-3"))}
      style={estilo}
      tabIndex={rola ? 0 : undefined}
    >
      {lista.map((i, idx) => {
        const pct = Math.min(100, (Math.abs(i.valor ?? 0) / max) * 100);
        const abrir = aoClicar?.(i);
        const Raiz = abrir ? "button" : "div";
        const texto = i.texto ?? (i.valor == null ? "—" : formato(i.valor));
        const comparado = i.anterior == null ? "" : ` (anterior: ${formato(i.anterior)})`;
        return (
          <li
            key={i.rotulo}
            // Cada linha é um "cartão" com contorno; o zebrado é só um tom levemente mais escuro nas linhas pares.
            className={cn(comparando && "rounded-lg border border-border px-3 py-2")}
            style={comparando && idx % 2 === 1 ? { background: "color-mix(in srgb, var(--foreground) 3.5%, var(--surface))" } : undefined}
            title={abrir ? `${i.rotulo}: ${texto}${comparado}. Ver os dados de origem` : `${i.rotulo}: ${texto}${comparado}`}>
            <Raiz
              type={abrir ? "button" : undefined}
              onClick={abrir}
              className={cn(
                "grid w-full items-center text-left text-[12.5px]",
                comparando ? "grid-cols-[minmax(0,12rem)_1fr_4rem_5.5rem] gap-2.5" : "grid-cols-[minmax(0,13rem)_1fr_auto] gap-3",
                abrir && "-mx-1 cursor-pointer rounded px-1 py-0.5 hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              )}
            >
            <div className="min-w-0">
              <p className="truncate text-foreground">{i.rotulo}</p>
              {i.detalhe && <p className="truncate text-[11px] text-muted">{i.detalhe}</p>}
            </div>
            <div className="space-y-1">
              <div className={cn("h-2.5 overflow-hidden rounded-full", !comparando && "bg-surface-2")} style={comparando ? { background: "color-mix(in srgb, var(--foreground) 10%, transparent)" } : undefined}>
                <div className="h-full rounded-full transition-[width]" style={{ width: `${pct}%`, background: COR[i.cor ?? "primary"] }} />
              </div>
              {i.anterior != null && (
                <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "color-mix(in srgb, var(--warning) 18%, transparent)" }}>
                  <div className="h-full rounded-full transition-[width]" style={{ width: `${Math.min(100, (Math.abs(i.anterior) / max) * 100)}%`, background: COR.warning }} />
                </div>
              )}
            </div>
            <span className={cn("min-w-14 text-right font-medium tabular-nums text-foreground", comparando && "min-w-0 leading-tight", abrir && "underline decoration-dotted underline-offset-2")}>
              {texto}
              {i.anterior != null && <span className="mt-0.5 block text-[11px] font-medium" style={{ color: COR.warning }}>{formato(i.anterior)}</span>}
            </span>
            {comparando && <span className="flex justify-center">{i.anterior != null && <SeloVariacao valor={i.valor} anterior={i.anterior} />}</span>}
            </Raiz>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------
// Barras horizontais empilhadas: composição por linha (no prazo x fora, idade x situação).
// ---------------------------------------------------------------------------------------------

export function BarrasHEmpilhadas({
  itens,
  series,
  formato = fmtInt,
  linhasVisiveis = 10,
  vazio = "Sem dados no período.",
}: {
  /** `valores` na ordem de `series`; `texto` substitui o total à direita. */
  itens: { rotulo: string; valores: number[]; texto?: string; detalhe?: string }[];
  series: { nome: string; cor: CorSerie }[];
  formato?: (v: number) => string;
  linhasVisiveis?: number;
  vazio?: string;
}) {
  const soma = (v: number[]) => v.reduce((s, x) => s + x, 0);
  const lista = itens.filter((i) => soma(i.valores) > 0);
  const { ref, rola, estilo } = useAlturaDeLinhas<HTMLUListElement>(linhasVisiveis, lista.length);
  if (!lista.length) return <VazioRh>{vazio}</VazioRh>;
  const max = Math.max(...lista.map((i) => soma(i.valores)), 1);
  return (
    <div>
      <ul ref={ref} className={cn("space-y-2", rola && "relative -mx-1 overflow-y-auto px-1 pr-3")} style={estilo} tabIndex={rola ? 0 : undefined}>
        {lista.map((i) => (
          <li
            key={i.rotulo}
            title={`${i.rotulo}: ${series.map((s, k) => `${s.nome} ${formato(i.valores[k] ?? 0)}`).join(", ")}`}
            className="grid grid-cols-[minmax(0,13rem)_1fr_auto] items-center gap-3 text-[12.5px]"
          >
            <div className="min-w-0">
              <p className="truncate text-foreground">{i.rotulo}</p>
              {i.detalhe && <p className="truncate text-[11px] text-muted">{i.detalhe}</p>}
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-surface-2">
              <div className="flex h-full min-w-1.5 overflow-hidden rounded-full" style={{ width: `${(soma(i.valores) / max) * 100}%` }}>
                {series.map((s, k) => (
                  <div key={s.nome} className="h-full" style={{ width: `${((i.valores[k] ?? 0) / soma(i.valores)) * 100}%`, background: COR[s.cor] }} />
                ))}
              </div>
            </div>
            <span className="min-w-14 text-right font-medium tabular-nums text-foreground">{i.texto ?? formato(soma(i.valores))}</span>
          </li>
        ))}
      </ul>
      <Legenda series={series} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Rosca com legenda.
// ---------------------------------------------------------------------------------------------

export function Rosca({
  itens,
  centro,
  formato = fmtInt,
  vazio = "Sem dados no período.",
  itensVisiveis = 8,
  aoClicar,
}: {
  itens: { rotulo: string; valor: number }[];
  centro?: { valor: string; rotulo: string };
  formato?: (v: number) => string;
  vazio?: string;
  /** Itens da legenda sem rolar (padrão 8): a rosca mostra todas as fatias e a legenda rola dentro do card. */
  itensVisiveis?: number;
  /** Fatia que abre os dados de origem: devolva a ação do item ou undefined se ele não abre nada. */
  aoClicar?: (item: { rotulo: string; valor: number }) => (() => void) | undefined;
}) {
  const lista = itens.filter((i) => i.valor > 0);
  const total = lista.reduce((s, i) => s + i.valor, 0);
  const [destaque, setDestaque] = useState<number | null>(null);
  const legenda = useAlturaDeLinhas<HTMLUListElement>(itensVisiveis, lista.length);
  if (!lista.length) return <VazioRh>{vazio}</VazioRh>;

  const R = 15.9155; // circunferência 100
  let acumulado = 0;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className="relative h-40 w-40 flex-none">
        <svg viewBox="0 0 42 42" className="h-full w-full -rotate-90" role="img" aria-label="Distribuição">
          <circle cx="21" cy="21" r={R} fill="none" stroke="var(--surface-2)" strokeWidth="6" />
          {lista.map((i, idx) => {
            const frac = (i.valor / total) * 100;
            const dash = `${Math.max(frac - (lista.length > 1 ? 0.6 : 0), 0.01)} ${100 - Math.max(frac - (lista.length > 1 ? 0.6 : 0), 0.01)}`;
            const offset = -acumulado;
            acumulado += frac;
            return (
              <circle
                key={i.rotulo}
                cx="21"
                cy="21"
                r={R}
                fill="none"
                strokeWidth={destaque === idx ? 7 : 6}
                strokeDasharray={dash}
                strokeDashoffset={offset}
                style={{ stroke: PALETA[idx % PALETA.length], transition: "stroke-width .15s", cursor: aoClicar?.(i) ? "pointer" : undefined }}
                onClick={aoClicar?.(i)}
                onMouseEnter={() => setDestaque(idx)}
                onMouseLeave={() => setDestaque(null)}
              >
                <title>{`${i.rotulo}: ${formato(i.valor)} (${fmtPct((i.valor / total) * 100)})`}</title>
              </circle>
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="font-display text-xl font-bold text-foreground">{destaque != null ? fmtPct((lista[destaque].valor / total) * 100) : (centro?.valor ?? formato(total))}</span>
          <span className="max-w-[6rem] text-[10.5px] leading-tight text-muted">{destaque != null ? lista[destaque].rotulo : (centro?.rotulo ?? "total")}</span>
        </div>
      </div>
      <ul
        ref={legenda.ref}
        className={cn("min-w-[10rem] flex-1 space-y-1.5 text-[12.5px]", legenda.rola && "relative overflow-y-auto pr-2")}
        style={legenda.estilo}
        tabIndex={legenda.rola ? 0 : undefined}
      >
        {lista.map((i, idx) => {
          const abrir = aoClicar?.(i);
          const Raiz = abrir ? "button" : "div";
          return (
            <li key={i.rotulo} onMouseEnter={() => setDestaque(idx)} onMouseLeave={() => setDestaque(null)}>
              <Raiz
                type={abrir ? "button" : undefined}
                onClick={abrir}
                title={abrir ? `${i.rotulo}: ver os dados de origem` : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded px-1 text-left",
                  destaque === idx && "bg-surface-2",
                  abrir && "cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                )}
              >
                <span className="h-2.5 w-2.5 flex-none rounded-sm" style={{ background: PALETA[idx % PALETA.length] }} />
                <span className="min-w-0 flex-1 truncate text-foreground" title={i.rotulo}>
                  {i.rotulo}
                </span>
                <span className={cn("tabular-nums text-muted", abrir && "underline decoration-dotted underline-offset-2")}>{formato(i.valor)}</span>
                <span className="w-12 text-right font-medium tabular-nums text-foreground">{fmtPct((i.valor / total) * 100)}</span>
              </Raiz>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Colunas mensais (agrupadas ou empilhadas) com linhas opcionais em eixo próprio.
// ---------------------------------------------------------------------------------------------

export interface SerieColuna {
  nome: string;
  cor: CorSerie;
  /** "coluna" (padrão) ou "linha". */
  tipo?: "coluna" | "linha";
  /** Linhas usam eixo próprio à direita (ex.: percentual sobre colunas de quantidade). */
  eixoDireito?: boolean;
  formato?: (v: number) => string;
}

export interface PontoColuna {
  rotulo: string;
  valores: (number | null)[];
}

const L = 820;
const A = 250;
const M = { t: 18, r: 70, b: 30, l: 52 };

function escalaBonita(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  const f = max / p;
  const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return n * p;
}

const FATORES_DO_PASSO = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];

/** Topo do eixo para CONTAGENS (só inteiros): o eixo tem 4 faixas (marcas em 0, 25, 50, 75 e 100% do topo), então o topo é
 * 4 × um passo inteiro e "redondo". Com a escala comum, máximo 5 virava topo 5 e marcas em 1,25 / 2,5 / 3,75, que a tela arredondava
 * (0, 1, 3, 4, 5) e faziam uma barra de 2 parecer 1,6 (Recrutamento, 10/12/2026). Agora: máximo 5 → 0, 2, 4, 6, 8. */
export function escalaInteira(max: number): number {
  const minimo = Math.max(Math.ceil(max / 4), 1);
  for (let p = 1; ; p *= 10) {
    const passo = FATORES_DO_PASSO.map((f) => f * p).find((v) => Number.isInteger(v) && v >= minimo);
    if (passo) return passo * 4;
  }
}

export function Colunas({
  pontos,
  series,
  empilhado = false,
  formato = fmtInt,
  formatoDireito = (v) => fmtPct(v),
  formatoEsquerdo = (v) => fmtCompacto(v),
  vazio = "Sem dados no período.",
  mostrarValores = true,
  aoClicar,
}: {
  pontos: PontoColuna[];
  series: SerieColuna[];
  empilhado?: boolean;
  formato?: (v: number) => string;
  formatoDireito?: (v: number) => string;
  /** Rótulos do eixo esquerdo (padrão: compacto, "1,2 mil"); nos gráficos de horas, fmtHoras. */
  formatoEsquerdo?: (v: number) => string;
  vazio?: string;
  mostrarValores?: boolean;
  /** Mês (ponto) que abre os dados de origem: devolva a ação do ponto ou undefined se ele não abre nada. */
  aoClicar?: (indice: number) => (() => void) | undefined;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const colunas = series.map((s, i) => ({ s, i })).filter(({ s }) => (s.tipo ?? "coluna") === "coluna");
  const linhas = series.map((s, i) => ({ s, i })).filter(({ s }) => s.tipo === "linha");
  const temDado = pontos.some((p) => p.valores.some((v) => v != null && v !== 0));
  if (!pontos.length || !temDado) return <VazioRh>{vazio}</VazioRh>;

  const larg = L - M.l - M.r;
  const alt = A - M.t - M.b;
  const passo = larg / pontos.length;

  const somaPorPonto = (p: PontoColuna) => colunas.reduce((s, { i }) => s + Math.max(p.valores[i] ?? 0, 0), 0);
  const maiorEsq = Math.max(...pontos.map((p) => (empilhado ? somaPorPonto(p) : Math.max(...colunas.map(({ i }) => p.valores[i] ?? 0), 0))), 0.0001);
  // Colunas só com inteiros (contagens) usam um topo em que as 4 marcas do eixo também são inteiras.
  const soInteiros = pontos.every((p) => colunas.every(({ i }) => p.valores[i] == null || Number.isInteger(p.valores[i])));
  const maxEsq = soInteiros ? escalaInteira(maiorEsq) : escalaBonita(maiorEsq);
  const valoresDir = linhas.filter(({ s }) => s.eixoDireito).flatMap(({ i }) => pontos.map((p) => p.valores[i]).filter((v): v is number => v != null));
  // O eixo direito aceita valores negativos (variação % pode ser negativa): vai de -N a +M, e a linha de
  // zero dele é desenhada à parte quando fica acima da base do gráfico.
  const topoDir = valoresDir.length ? escalaBonita(Math.max(...valoresDir, 0.0001)) : 1;
  const minNeg = valoresDir.length ? Math.min(...valoresDir, 0) : 0;
  const baseDir = minNeg < 0 ? -escalaBonita(-minNeg) : 0;
  const maxDir = topoDir;
  const linhasNoDireito = linhas.some(({ s }) => s.eixoDireito);

  const yEsq = (v: number) => M.t + alt - (Math.max(v, 0) / maxEsq) * alt;
  const yDir = (v: number) => M.t + alt - ((v - baseDir) / (maxDir - baseDir)) * alt;
  const yLinha = (s: SerieColuna, v: number) => (s.eixoDireito ? yDir(v) : yEsq(v));

  const larguraGrupo = Math.min(passo * 0.7, 56);
  const larguraBarra = empilhado ? larguraGrupo : larguraGrupo / Math.max(colunas.length, 1);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  // Valor sobre a barra só quando cabe sem encavalar: 1 série, ou 2 séries com colunas largas.
  const cabeValor = mostrarValores && (colunas.length <= 1 ? passo >= 36 : colunas.length === 2 ? passo >= 92 : false);
  const pulaRotulo = Math.ceil(pontos.length / Math.max(Math.floor(larg / 52), 1));

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${L} ${A}`} className="h-auto w-full" role="img" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={L - M.r} y1={M.t + alt - t * alt} y2={M.t + alt - t * alt} stroke="var(--border)" strokeDasharray={t === 0 ? undefined : "3 4"} />
            <text x={M.l - 6} y={M.t + alt - t * alt + 3.5} textAnchor="end" fontSize="10.5" fill="var(--muted)">
              {formatoEsquerdo(maxEsq * t)}
            </text>
            {linhasNoDireito && (
              <text x={L - M.r + 6} y={M.t + alt - t * alt + 3.5} textAnchor="start" fontSize="10.5" fill="var(--muted)">
                {formatoDireito(baseDir + (maxDir - baseDir) * t)}
              </text>
            )}
          </g>
        ))}

        {linhasNoDireito && baseDir < 0 && (
          <line x1={M.l} x2={L - M.r} y1={yDir(0)} y2={yDir(0)} stroke="var(--warning)" strokeOpacity="0.5" strokeDasharray="5 4" />
        )}

        {pontos.map((p, idx) => {
          const x0 = M.l + idx * passo + (passo - larguraGrupo) / 2;
          let acum = 0;
          const abrir = aoClicar?.(idx);
          return (
            <g
              key={p.rotulo + idx}
              onMouseEnter={() => setHover(idx)}
              onClick={abrir}
              onKeyDown={abrir ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), abrir()) : undefined}
              role={abrir ? "button" : undefined}
              tabIndex={abrir ? 0 : undefined}
              aria-label={abrir ? `${p.rotulo}: ver os dados de origem` : undefined}
              className={abrir ? "cursor-pointer focus:outline-none [&:focus-visible>rect:first-child]:fill-[var(--surface-2)]" : undefined}
            >
              <rect x={M.l + idx * passo} y={M.t} width={passo} height={alt} fill={hover === idx ? "var(--surface-2)" : "transparent"} opacity={0.6} />
              {colunas.map(({ s, i }, k) => {
                const v = Math.max(p.valores[i] ?? 0, 0);
                if (v <= 0) return null;
                const topo = empilhado ? yEsq(acum + v) : yEsq(v);
                const h = empilhado ? yEsq(acum) - yEsq(acum + v) : yEsq(0) - yEsq(v);
                const x = empilhado ? x0 : x0 + k * larguraBarra;
                acum += v;
                return (
                  <g key={s.nome}>
                    <rect x={x + 0.5} y={topo} width={Math.max(larguraBarra - 1, 1)} height={Math.max(h, 0.5)} rx="2" style={{ fill: COR[s.cor] }} />
                    {cabeValor && !empilhado && colunas.length <= 2 && (
                      <text x={x + larguraBarra / 2} y={topo - 4} textAnchor="middle" fontSize="10" fill="var(--foreground)">
                        {(s.formato ?? formato)(v)}
                      </text>
                    )}
                  </g>
                );
              })}
              {cabeValor && empilhado && somaPorPonto(p) > 0 && (
                <text x={x0 + larguraGrupo / 2} y={yEsq(somaPorPonto(p)) - 4} textAnchor="middle" fontSize="10" fill="var(--foreground)">
                  {formato(somaPorPonto(p))}
                </text>
              )}
              {idx % pulaRotulo === 0 && (
                <text x={M.l + idx * passo + passo / 2} y={A - 10} textAnchor="middle" fontSize="10.5" fill="var(--muted)">
                  {p.rotulo}
                </text>
              )}
            </g>
          );
        })}

        {linhas.map(({ s, i }) => {
          const pts = pontos.map((p, idx) => ({ v: p.valores[i], x: M.l + idx * passo + passo / 2 })).filter((q): q is { v: number; x: number } => q.v != null);
          if (!pts.length) return null;
          return (
            <g key={s.nome}>
              <polyline points={pts.map((q) => `${q.x},${yLinha(s, q.v)}`).join(" ")} fill="none" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" style={{ stroke: COR[s.cor] }} />
              {pts.map((q) => (
                <circle key={q.x} cx={q.x} cy={yLinha(s, q.v)} r="3" style={{ fill: COR[s.cor] }} stroke="var(--surface)" strokeWidth="1.2" />
              ))}
            </g>
          );
        })}
      </svg>

      {hover != null && (
        <div
          className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-md border border-border bg-surface px-3 py-2 text-[12px] shadow-lg"
          style={{ left: `clamp(0px, calc(${((M.l + hover * passo + passo / 2) / L) * 100}% - 4.5rem), calc(100% - 9.5rem))` }}
        >
          <p className="mb-1 font-semibold text-foreground">{pontos[hover].rotulo}</p>
          {aoClicar?.(hover) && <p className="mb-1 text-[11px] text-muted">Clique para ver os dados de origem</p>}
          {series.map((s, i) => {
            const v = pontos[hover].valores[i];
            const f = s.formato ?? (s.tipo === "linha" && s.eixoDireito ? formatoDireito : formato);
            return (
              <p key={s.nome} className="flex items-center justify-between gap-3 text-muted">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm" style={{ background: COR[s.cor] }} />
                  {s.nome}
                </span>
                <span className="font-medium tabular-nums text-foreground">{v == null ? "—" : f(v)}</span>
              </p>
            );
          })}
        </div>
      )}

      <Legenda series={series} />
    </div>
  );
}

export function Legenda({ series }: { series: { nome: string; cor: CorSerie; tipo?: "coluna" | "linha" }[] }) {
  return (
    <div className="mt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
      {series.map((s) => (
        <span key={s.nome} className="flex items-center gap-1.5">
          {s.tipo === "linha" ? <span className="h-0.5 w-3.5 rounded" style={{ background: COR[s.cor] }} /> : <span className="h-2.5 w-2.5 rounded-sm" style={{ background: COR[s.cor] }} />}
          {s.nome}
        </span>
      ))}
    </div>
  );
}

/** Legenda de duas séries comparadas (ano atual x anterior), para o canto do título do Painel (prop acao) de um BarrasH com `anterior`. */
export function LegendaComparacao({ atual = "Atual", anterior = "Anterior" }: { atual?: string; anterior?: string }) {
  return (
    <div className="flex items-center gap-3 text-[11.5px] text-muted">
      <span className="flex items-center gap-1.5">
        <span className="h-2 w-3.5 rounded-full" style={{ background: COR.primary }} />
        {atual}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2 w-3.5 rounded-full" style={{ background: COR.warning }} />
        {anterior}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Matriz com cor por intensidade (turnover por local e mês, calor por dia).
// ---------------------------------------------------------------------------------------------

export function MatrizCalor({
  colunas,
  linhas,
  formato = (v) => fmtPct(v, 0),
  /** Valor que vira a cor cheia (padrão 100, para percentuais). */
  maximo = 100,
  /** true: valor alto é ruim (vermelho); false: valor alto é bom (verde). */
  altoEhRuim = false,
  vazio = "Sem dados no período.",
  /** Tooltip da célula sem valor (—). */
  tituloVazio = "Sem dados",
  /** Índices de colunas que ficam sem cor (ex.: total do período, fora da escala das demais). */
  colunasNeutras = [],
  alturaMax = "max-h-[34rem]",
  aoClicar,
}: {
  colunas: string[];
  /** `dicas`: complemento do tooltip, na mesma ordem das células. */
  linhas: { rotulo: string; detalhe?: string; celulas: (number | null)[]; dicas?: string[] }[];
  formato?: (v: number) => string;
  maximo?: number;
  altoEhRuim?: boolean;
  vazio?: string;
  tituloVazio?: string;
  colunasNeutras?: number[];
  /** Classe de altura máxima: todas as linhas entram e o resto rola, com os títulos das colunas parados. */
  alturaMax?: string;
  /** Célula que abre detalhe: devolva a ação da célula (linha, coluna) ou undefined se ela não abre nada. */
  aoClicar?: (linha: number, coluna: number) => (() => void) | undefined;
}) {
  if (!linhas.length) return <VazioRh>{vazio}</VazioRh>;
  const cor = altoEhRuim ? "var(--destructive)" : "var(--primary)";
  return (
    <div className={cn("overflow-auto", alturaMax)}>
      <table className="w-full border-separate border-spacing-1 text-[12px]">
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-[2] bg-surface" />
            {colunas.map((c) => (
              <th key={c} className="sticky top-0 z-[1] bg-surface px-1 pb-1 text-center font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l, iLinha) => (
            <tr key={l.rotulo}>
              <td className="sticky left-0 z-[1] whitespace-nowrap bg-surface pr-2 text-left text-foreground">
                {l.rotulo}
                {l.detalhe && <span className="ml-1.5 text-[11px] text-muted">{l.detalhe}</span>}
              </td>
              {l.celulas.map((v, i) => {
                const abrir = aoClicar?.(iLinha, i);
                const texto = v == null ? "—" : formato(v);
                const dica = [v == null ? tituloVazio : formato(v), l.dicas?.[i]].filter(Boolean).join(" · ");
                return (
                  <td
                    key={i}
                    className={`min-w-14 rounded text-center font-medium tabular-nums ${abrir ? "p-0" : "px-2 py-1.5"}`}
                    style={
                      v == null || colunasNeutras.includes(i)
                        ? { background: "var(--surface-2)", color: v == null ? "var(--muted)" : "var(--foreground)" }
                        : { background: `color-mix(in srgb, ${cor} ${Math.round(Math.min(v / maximo, 1) * 80 + 8)}%, var(--surface))`, color: "var(--foreground)" }
                    }
                    title={dica}
                  >
                    {abrir ? (
                      <button
                        type="button"
                        className="block w-full cursor-pointer rounded px-2 py-1.5 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={`${l.rotulo}, ${colunas[i]}: ${dica}. Ver o cálculo`}
                        onClick={abrir}
                      >
                        {texto}
                      </button>
                    ) : (
                      texto
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Ponte (cascata) entre dois valores.
// ---------------------------------------------------------------------------------------------

export function Ponte({
  inicio,
  passos,
  fim,
  formato,
  aoClicar,
}: {
  inicio: { rotulo: string; valor: number };
  passos: { rotulo: string; valor: number }[];
  fim: { rotulo: string; valor: number };
  formato: (v: number) => string;
  /** Degrau que abre os dados de origem (0 = início, depois os passos, por último o fim). */
  aoClicar?: (indice: number) => (() => void) | undefined;
}) {
  const etapas: { rotulo: string; de: number; ate: number; tipo: "total" | "sobe" | "desce"; valor: number }[] = [{ rotulo: inicio.rotulo, de: 0, ate: inicio.valor, tipo: "total", valor: inicio.valor }];
  let corrente = inicio.valor;
  for (const p of passos) {
    etapas.push({ rotulo: p.rotulo, de: corrente, ate: corrente + p.valor, tipo: p.valor >= 0 ? "sobe" : "desce", valor: p.valor });
    corrente += p.valor;
  }
  etapas.push({ rotulo: fim.rotulo, de: 0, ate: fim.valor, tipo: "total", valor: fim.valor });

  const minV = Math.min(0, ...etapas.flatMap((e) => [e.de, e.ate]));
  const maxV = Math.max(...etapas.flatMap((e) => [e.de, e.ate]), 1);
  // Eixo começando perto do menor total deixa as variações visíveis (a variação é ~3% do total).
  const base = Math.max(minV, Math.min(inicio.valor, fim.valor, corrente) * 0.9);
  const faixa = Math.max(maxV - base, 1);
  const H = 190;
  const W = 560;
  const margem = 24;
  const passo = (W - margem * 2) / etapas.length;
  const y = (v: number) => H - 28 - ((Math.max(v, base) - base) / faixa) * (H - 56);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img">
      {etapas.map((e, i) => {
        const x = margem + i * passo + passo * 0.15;
        const w = passo * 0.7;
        const topo = Math.min(y(e.de), y(e.ate));
        const h = Math.max(Math.abs(y(e.de) - y(e.ate)), 2);
        const cor = e.tipo === "total" ? "var(--primary)" : e.tipo === "sobe" ? "var(--warning)" : "var(--success)";
        const abrir = aoClicar?.(i);
        return (
          <g
            key={e.rotulo + i}
            onClick={abrir}
            onKeyDown={abrir ? (ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), abrir()) : undefined}
            role={abrir ? "button" : undefined}
            tabIndex={abrir ? 0 : undefined}
            aria-label={abrir ? `${e.rotulo}: ver os dados de origem` : undefined}
            className={abrir ? "group cursor-pointer focus:outline-none" : undefined}
          >
            {abrir && <rect x={margem + i * passo} y={4} width={passo} height={H - 8} rx="3" className="fill-transparent group-hover:fill-[var(--surface-2)] group-focus-visible:fill-[var(--surface-2)]" />}
            <rect x={x} y={topo} width={w} height={h} rx="2" style={{ fill: cor }}>
              <title>{`${e.rotulo}: ${formato(e.valor)}`}</title>
            </rect>
            <text x={x + w / 2} y={topo - 5} textAnchor="middle" fontSize="10.5" fill="var(--foreground)">
              {e.tipo === "total" ? formato(e.valor) : `${e.valor > 0 ? "+" : ""}${formato(e.valor)}`}
            </text>
            <text x={x + w / 2} y={H - 10} textAnchor="middle" fontSize="10.5" fill="var(--muted)">
              {e.rotulo}
            </text>
            {i < etapas.length - 1 && <line x1={x + w} x2={x + passo} y1={y(e.ate)} y2={y(e.ate)} stroke="var(--border)" strokeDasharray="2 3" />}
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------------------------------------
// Linha do tempo: uma linha por pessoa e uma barra por gozo (férias), sobre os dias do período.
// ---------------------------------------------------------------------------------------------

export interface FaixaTempo {
  /** AAAA-MM-DD, ambos inclusive. */
  inicio: string;
  fim: string;
  /** Tooltip da barra. */
  titulo: string;
  cor?: CorSerie;
}

export interface ItemTempo {
  /** Chave da linha quando o rótulo pode se repetir (dois colaboradores com o mesmo nome). */
  id?: string;
  rotulo: string;
  detalhe?: string;
  faixas: FaixaTempo[];
}

export function LinhaDoTempo({
  de,
  ate,
  itens,
  hoje,
  linhasVisiveis = 10,
  vazio = "Sem dados no período.",
}: {
  de: string;
  ate: string;
  itens: ItemTempo[];
  /** AAAA-MM-DD: desenha a marca de hoje quando cai no período. */
  hoje?: string;
  /** Altura do card em linhas (padrão 10): todas as pessoas entram, e o que passar disso rola dentro dele. */
  linhasVisiveis?: number;
  vazio?: string;
}) {
  // +1: o cabeçalho do eixo é o primeiro filho da lista e fica parado enquanto as linhas rolam.
  const { ref, rola, estilo } = useAlturaDeLinhas<HTMLUListElement>(linhasVisiveis + 1, itens.length + 1);
  const escala = montarEscalaGantt(de, ate);
  if (!itens.length || !escala) return <VazioRh>{vazio}</VazioRh>;
  const dia = 100 / escala.totalDias;
  const foraEsq = Math.max(0, escala.posicao(de));
  const foraDir = Math.max(0, 100 - escala.posicao(ate) - dia);
  const marcaHoje = hoje && hoje >= de && hoje <= ate ? escala.posicao(hoje) + dia / 2 : null;
  const coluna = "grid grid-cols-[minmax(0,10rem)_1fr] items-center gap-3 sm:grid-cols-[minmax(0,13rem)_1fr]";

  return (
    <ul ref={ref} className={cn("space-y-1.5", rola && "relative -mx-1 overflow-y-auto px-1")} style={estilo} tabIndex={rola ? 0 : undefined}>
      <li className={cn(coluna, "sticky top-0 z-[2] bg-surface pb-1")} aria-hidden="true">
        <span />
        <div className="relative h-4 text-[10px] text-muted">
          {escala.marcas.map((m) => (
            <span key={m.inicio} className="absolute top-0 truncate border-l border-border pl-1 leading-4" style={{ left: `${m.esquerda}%`, width: `${m.largura}%` }}>
              {m.rotulo}
            </span>
          ))}
        </div>
      </li>
      {itens.map((item) => (
        <li key={item.id ?? item.rotulo} className={cn(coluna, "text-[12.5px]")}>
          <div className="min-w-0" title={item.rotulo}>
            <p className="truncate text-foreground">{item.rotulo}</p>
            {item.detalhe && <p className="truncate text-[11px] text-muted">{item.detalhe}</p>}
          </div>
          <div className="relative h-5 overflow-hidden rounded bg-surface-2">
            {foraEsq > 0 && <div className="absolute inset-y-0 left-0 bg-border/50" style={{ width: `${foraEsq}%` }} />}
            {foraDir > 0 && <div className="absolute inset-y-0 right-0 bg-border/50" style={{ width: `${foraDir}%` }} />}
            {marcaHoje != null && <div className="absolute inset-y-0 w-px bg-destructive/70" style={{ left: `${marcaHoje}%` }} title="Hoje" />}
            {item.faixas.map((f, i) => {
              const ini = f.inicio < de ? de : f.inicio;
              const fim = f.fim > ate ? ate : f.fim;
              if (diasEntre(ini, fim) < 0) return null;
              const b = escala.barra(ini, fim);
              return (
                <div
                  key={`${f.inicio}-${i}`}
                  data-faixa=""
                  title={f.titulo}
                  className={cn("absolute inset-y-1 border-x border-surface", f.inicio >= de && "rounded-l-full", f.fim <= ate && "rounded-r-full")}
                  style={{ left: `${b.esquerda}%`, width: `${b.largura}%`, background: COR[f.cor ?? "primary"] }}
                />
              );
            })}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function GradeDePaineis({ children, colunas = 2 }: { children: ReactNode; colunas?: 1 | 2 | 3 }) {
  return <div className={cn("grid gap-3", colunas === 2 && "lg:grid-cols-2", colunas === 3 && "lg:grid-cols-3")}>{children}</div>;
}
