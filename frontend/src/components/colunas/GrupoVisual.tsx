import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import type { AgruparDoFunil } from "./FiltroColunaServidor";
import { MAX_NIVEIS_AGRUPAR } from "./layoutColunas";
import { formatarResumo, type PedidoResumo } from "./resumo";
import { type ColunaApi, formatarValorColuna } from "./ThColuna";
import type { DefColuna } from "./useColunasConfiguraveis";

// Peças de tela do agrupamento (11/12/2026), iguais na lista do servidor (ListaServidor) e na tabela do navegador (TabelaLocal): o chip dos
// níveis na barra, a opção do funil, o rótulo e o resumo da linha de grupo.

/** Fundo da linha de grupo por nível (o 1º mais forte). */
export const FUNDO_GRUPO = ["bg-surface-2", "bg-surface-2/70", "bg-surface-2/45", "bg-surface-2/25"];
export const fundoDoNivel = (nivel: number) => FUNDO_GRUPO[nivel] ?? FUNDO_GRUPO[FUNDO_GRUPO.length - 1];

/**
 * "Agrupar por esta coluna" no topo do funil de `nome`: undefined quando a coluna não agrupa. Acrescenta a coluna no fim do agrupamento ou a tira
 * (os níveis abaixo dela sobem).
 */
export function agruparDoFunil(nome: string, agrupar: string[], agrupavel: boolean, agruparPor: (niveis: string[]) => void): AgruparDoFunil | undefined {
  if (!agrupavel) return undefined;
  const i = agrupar.indexOf(nome);
  return {
    nivel: i < 0 ? null : i + 1,
    pode: i >= 0 || agrupar.length < MAX_NIVEIS_AGRUPAR,
    onAlternar: () => agruparPor(i < 0 ? [...agrupar, nome] : agrupar.filter((n) => n !== nome)),
  };
}

/**
 * Chip "Agrupado: Aluno ↑ ✕ › Situação ↑ ✕ · Limpar" da barra da lista. A coluna agrupada sai da tabela (e o cabeçalho com ela), então a ordem dos
 * grupos (A→Z / Z→A) muda aqui, clicando no nome do nível.
 */
export function ChipAgrupamento({
  agrupar,
  titulo,
  desc,
  onInverter,
  onAgruparPor,
}: {
  agrupar: string[];
  titulo: (nome: string) => string;
  /** O nível está em ordem decrescente? */
  desc: (nome: string) => boolean;
  onInverter: (nome: string) => void;
  onAgruparPor: (niveis: string[]) => void;
}) {
  if (agrupar.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11.5px] font-medium text-foreground">
      <span className="text-muted">Agrupado:</span>
      {agrupar.map((n, i) => {
        const d = desc(n);
        return (
          <span key={n} className="inline-flex items-center gap-0.5">
            {i > 0 && <span className="px-0.5 text-muted">›</span>}
            <button
              type="button"
              onClick={() => onInverter(n)}
              title={`Grupos de ${titulo(n)} em ordem ${d ? "decrescente" : "crescente"}: clique para inverter`}
              className="inline-flex items-center gap-0.5 rounded hover:text-primary"
            >
              {titulo(n)}
              <span className="font-mono text-[10.5px] text-muted">{d ? "↓" : "↑"}</span>
            </button>
            <button
              type="button"
              onClick={() => onAgruparPor(agrupar.filter((x) => x !== n))}
              aria-label={`Tirar ${titulo(n)} do agrupamento`}
              title={`Tirar ${titulo(n)} do agrupamento`}
              className="text-muted hover:text-foreground"
            >
              ✕
            </button>
          </span>
        );
      })}
      {agrupar.length > 1 && (
        <button type="button" onClick={() => onAgruparPor([])} className="ml-1 text-muted hover:text-foreground" title="Desfazer o agrupamento">
          Limpar
        </button>
      )}
    </span>
  );
}

/** Valor do grupo como aparece na linha: o formato do funil da coluna (o mesmo da aba "Valores"); null = "(vazio)". */
export function textoDoGrupo(valor: unknown, chave: string | null, def: Pick<DefColuna<never, never>, "formatarValor"> | undefined, api: ColunaApi | undefined): string {
  if (chave === null) return "(vazio)";
  if (def?.formatarValor) return def.formatarValor(valor);
  return api ? formatarValorColuna(valor, api.tipo, api.horas) : String(valor);
}

/** O resumo do rodapé calculado só sobre o grupo, já formatado, em cada coluna que tem função escolhida. */
export function resumoDoGrupo(
  valores: Record<string, number | string | null>,
  pedidos: PedidoResumo[],
  tipoDe: (nome: string) => ColunaApi | undefined,
  formatoDe: (nome: string) => ((v: number) => string) | undefined,
): Record<string, ReactNode> {
  return Object.fromEntries(
    pedidos.map((p) => {
      const api = tipoDe(p.coluna);
      const v = valores[`${p.coluna}:${p.funcao}`] ?? null;
      return [p.coluna, api ? formatarResumo(v, p.funcao, api.tipo, formatoDe(p.coluna)) : String(v ?? "—")];
    }),
  );
}

/** Rótulo da linha de grupo: chevron, "Título: valor (N)". */
export function RotuloDoGrupo({ titulo, valor, linhas, aberto, vazio }: { titulo: string; valor: string; linhas: number; aberto: boolean; vazio: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <ChevronRight size={14} className={cn("shrink-0 text-muted transition-transform", aberto && "rotate-90")} />
      <span className="text-muted">{titulo}:</span>
      <span className={cn("font-medium text-foreground", vazio && "italic text-muted")}>{valor}</span>
      <span className="font-mono text-[11.5px] text-muted">({linhas.toLocaleString("pt-BR")})</span>
    </span>
  );
}
