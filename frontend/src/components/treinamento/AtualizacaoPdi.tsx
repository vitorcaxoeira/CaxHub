import { formatarDuracao } from "../../utils/duracao";
import { ProgressoEtapas } from "../ui/ProgressoEtapas";
import { rotuloAtualizado, type PainelAtualizacaoPdiDados } from "./useAtualizacaoPdi";

// "Atualizar da Senior X" do Meu PDI: o botão (com o "atualizado às", no lugar e no visual do SincronizacaoStatus) e o painel de etapas.
// O acompanhamento é o useAtualizacaoPdi.

export function BotaoAtualizarPdi({ ultimaAtualizacao, ocupado, onClick }: { ultimaAtualizacao: string | null | undefined; ocupado: boolean; onClick: () => void }) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-[11px] text-muted">{ultimaAtualizacao === undefined ? "carregando..." : rotuloAtualizado(ultimaAtualizacao)}</span>
      <button
        type="button"
        onClick={onClick}
        disabled={ocupado}
        title="Busca agora na Senior X os seus objetivos e ações (só o seu PDI)"
        className="flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-[11.5px] font-medium text-foreground transition hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60"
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
    </div>
  );
}

function situacaoDe(e: PainelAtualizacaoPdiDados["estado"]): string {
  if (e.rodando) return e.parando ? "Parando: termina a etapa em curso…" : "Buscando na Senior X…";
  if (e.erro) return "Terminou com falha";
  return e.parando ? "Interrompida; o que já veio foi gravado" : "Concluída";
}

export function PainelAtualizacaoPdi({ estado, onParar, onFechar }: PainelAtualizacaoPdiDados) {
  const total = estado.terminouEm ? Date.parse(estado.terminouEm) - Date.parse(estado.iniciadoEm) : null;
  return (
    <ProgressoEtapas
      titulo="Atualizando seu PDI da Senior X"
      situacao={
        <>
          {situacaoDe(estado)}
          {total !== null && <span className="text-muted"> · em {formatarDuracao(total)}</span>}
        </>
      }
      colunas={[{ chave: "senior-x", titulo: "Senior X (HCM)", origem: "só leitura, só o seu PDI", etapas: estado.etapas }]}
      rodando={estado.rodando}
      parando={estado.parando}
      onParar={onParar}
      onFechar={onFechar}
      selo={(e) => (e.rota ? <span className="rounded border border-border px-1.5 py-px font-mono text-[10px] text-muted">{e.rota}</span> : null)}
    />
  );
}
