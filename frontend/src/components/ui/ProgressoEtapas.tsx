import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { formatarDuracao } from "../../utils/duracao";

// Painel de progresso de uma atualização por etapas: título e situação, Parar/Fechar e uma coluna por fluxo, cada uma com o seu andamento e
// a lista de etapas (ícone, rótulo, selo, duração e detalhe). Trazido do CaxHub_Dash (o mesmo painel do "Atualizar do ERP" de lá) em
// 11/12/2026, primeiro uso no "Atualizar da Senior X" do Meu PDI (components/treinamento/AtualizacaoPdi.tsx). O servidor do lado de cá é
// backend/src/sync/atualizacaoEtapas.ts.

export type StatusEtapa = "pendente" | "rodando" | "ok" | "erro" | "pulada";

export interface EtapaProgresso {
  jobName: string;
  rotulo: string;
  status: StatusEtapa;
  detalhe: string | null;
  ms: number | null;
}

export interface ColunaProgresso<E> {
  chave: string;
  titulo: string;
  /** Dica do título: de onde vêm os dados. */
  origem: string;
  etapas: E[];
}

function IconeStatus({ status }: { status: StatusEtapa }) {
  if (status === "rodando") return <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-label="rodando" />;
  const mapa: Record<Exclude<StatusEtapa, "rodando">, [string, string, string]> = {
    pendente: ["○", "text-muted", "pendente"],
    ok: ["✓", "text-success", "ok"],
    erro: ["✕", "text-destructive", "erro"],
    pulada: ["–", "text-muted", "pulada"],
  };
  const [simbolo, cor, rotulo] = mapa[status];
  return (
    <span className={cn("inline-flex h-3.5 w-3.5 items-center justify-center font-mono text-[13px] font-bold leading-none", cor)} aria-label={rotulo}>
      {simbolo}
    </span>
  );
}

function LinhaEtapa({ e, selo, extra }: { e: EtapaProgresso; selo?: ReactNode; extra?: ReactNode }) {
  return (
    <li>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5">
          <IconeStatus status={e.status} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium text-foreground">{e.rotulo}</span>
            {selo}
            {e.ms !== null && e.status !== "rodando" && <span className="font-mono text-[11px] tabular-nums text-muted">{formatarDuracao(e.ms)}</span>}
          </div>
          {e.detalhe && <p className={cn("mt-0.5 break-words text-[12px]", e.status === "erro" ? "text-destructive" : "text-muted")}>{e.detalhe}</p>}
          {extra}
        </div>
      </div>
    </li>
  );
}

/** Andamento de um fluxo em uma frase: "3 de 5 etapas", com falhas e puladas. */
function resumoDoFluxo(etapas: EtapaProgresso[]): { texto: string; tom: string } {
  const ok = etapas.filter((e) => e.status === "ok").length;
  const erro = etapas.filter((e) => e.status === "erro").length;
  const puladas = etapas.filter((e) => e.status === "pulada").length;
  const rodando = etapas.some((e) => e.status === "rodando");
  const partes = [`${ok} de ${etapas.length} etapa(s)`];
  if (erro) partes.push(`${erro} com falha`);
  if (puladas) partes.push(`${puladas} pulada(s)`);
  return { texto: partes.join(" · "), tom: erro ? "text-destructive" : rodando ? "text-primary" : "text-muted" };
}

interface ProgressoEtapasProps<E extends EtapaProgresso> {
  titulo: ReactNode;
  situacao: ReactNode;
  colunas: ColunaProgresso<E>[];
  rodando: boolean;
  onFechar: () => void;
  /** Sem `onParar` a execução não pode ser interrompida. */
  onParar?: () => void;
  parando?: boolean;
  /** Selo ao lado do rótulo da etapa (ex.: a tabela do ERP). */
  selo?: (e: E) => ReactNode;
  /** Conteúdo abaixo do detalhe da etapa. */
  extra?: (e: E) => ReactNode;
}

const BOTAO = "rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function ProgressoEtapas<E extends EtapaProgresso>({ titulo, situacao, colunas, rodando, onFechar, onParar, parando = false, selo, extra }: ProgressoEtapasProps<E>) {
  return (
    <section className="mb-6 rounded-lg border border-border bg-surface p-4 sm:p-5" aria-live="polite">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-widest text-muted">{titulo}</p>
          <p className="mt-1 text-sm text-foreground">{situacao}</p>
        </div>
        <div className="flex gap-2">
          {rodando && onParar && (
            <button type="button" onClick={onParar} disabled={parando} className={cn(BOTAO, "disabled:cursor-not-allowed disabled:opacity-50")}>
              {parando ? "Parando…" : "Parar"}
            </button>
          )}
          {!rodando && (
            <button type="button" onClick={onFechar} className={BOTAO}>
              Fechar
            </button>
          )}
        </div>
      </div>

      {/* Fluxos lado a lado em tela larga: cada um com o seu andamento, sem esperar o outro. */}
      <div className={cn("grid gap-4", colunas.length > 1 && "lg:grid-cols-2")}>
        {colunas.map((c) => {
          if (c.etapas.length === 0) return null;
          const resumo = resumoDoFluxo(c.etapas);
          return (
            <div key={c.chave} className="rounded-md border border-border/70 p-3">
              <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-border/60 pb-2">
                <p className="text-sm font-semibold text-foreground" title={c.origem}>
                  {c.titulo}
                </p>
                <p className={cn("font-mono text-[11px] tabular-nums", resumo.tom)}>{resumo.texto}</p>
              </div>
              <ol className="space-y-2.5">
                {c.etapas.map((e, i) => (
                  <LinhaEtapa key={`${e.jobName}#${i}`} e={e} selo={selo?.(e)} extra={extra?.(e)} />
                ))}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}
