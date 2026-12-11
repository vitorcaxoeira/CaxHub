import { cn } from "../../lib/cn";
import { formatarDuracao } from "../../utils/duracao";
import { MenuAtualizacaoAutomatica, rotuloProxima } from "../ui/atualizacaoAutomatica/MenuAtualizacaoAutomatica";
import type { ControleAutomatico } from "../ui/atualizacaoAutomatica/useAtualizacaoAutomatica";
import { ProgressoEtapas } from "../ui/ProgressoEtapas";
import { rotuloAtualizado, type PainelAtualizacaoPdiDados } from "./useAtualizacaoPdi";

// "Atualizar da Senior X" do PDI (Meu PDI, PDIs da equipe e o modal da pessoa): o botão (com o "atualizado às", no lugar e no visual do
// SincronizacaoStatus; no lote, a setinha do "Atualizar automaticamente") e o painel de etapas. O acompanhamento é o useAtualizacaoPdi.

interface BotaoAtualizarPdiProps {
  ultimaAtualizacao: string | null | undefined;
  ocupado: boolean;
  onClick: () => void;
  /** Tooltip: o que o botão busca. */
  titulo?: string;
  /** Só no lote: a setinha do "Atualizar automaticamente". */
  automatico?: ControleAutomatico;
}

export function BotaoAtualizarPdi({
  ultimaAtualizacao,
  ocupado,
  onClick,
  titulo = "Busca agora na Senior X os seus objetivos e ações (só o seu PDI)",
  automatico,
}: BotaoAtualizarPdiProps) {
  const proxima = ocupado ? null : rotuloProxima(automatico?.proxima ?? null);
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      <span className="text-[11px] text-muted">
        {ultimaAtualizacao === undefined ? "carregando..." : rotuloAtualizado(ultimaAtualizacao)}
        {proxima && ` · ${proxima}`}
      </span>
      <div className="inline-flex items-stretch">
        <button
          type="button"
          onClick={onClick}
          disabled={ocupado}
          title={titulo}
          className={cn(
            "flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60",
            automatico && "rounded-r-none"
          )}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={ocupado ? "animate-spin" : ""}
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
          {ocupado ? "Atualizando..." : "Atualizar da Senior X"}
        </button>
        {automatico && <MenuAtualizacaoAutomatica controle={automatico} />}
      </div>
    </div>
  );
}

function situacaoDe(e: PainelAtualizacaoPdiDados["estado"]): string {
  if (e.rodando) return e.parando ? "Parando: termina a etapa em curso…" : "Buscando na Senior X…";
  if (e.erro) return "Terminou com falha";
  return e.parando ? "Interrompida; o que já veio foi gravado" : "Concluída";
}

interface PainelAtualizacaoPdiProps extends PainelAtualizacaoPdiDados {
  titulo?: string;
  /** Dica do título da coluna: de onde vêm os dados. */
  origem?: string;
}

export function PainelAtualizacaoPdi({
  estado,
  onParar,
  onFechar,
  titulo = "Atualizando seu PDI da Senior X",
  origem = "só leitura, só o seu PDI",
}: PainelAtualizacaoPdiProps) {
  const total = estado.terminouEm ? Date.parse(estado.terminouEm) - Date.parse(estado.iniciadoEm) : null;
  return (
    <ProgressoEtapas
      titulo={titulo}
      situacao={
        <>
          {situacaoDe(estado)}
          {total !== null && <span className="text-muted"> · em {formatarDuracao(total)}</span>}
        </>
      }
      colunas={[
        {
          chave: "senior-x",
          titulo: "Senior X (HCM)",
          origem,
          etapas: estado.etapas,
        },
      ]}
      rodando={estado.rodando}
      parando={estado.parando}
      onParar={onParar}
      onFechar={onFechar}
      selo={(e) => (e.rota ? <span className="rounded border border-border px-1.5 py-px font-mono text-[10px] text-muted">{e.rota}</span> : null)}
    />
  );
}
