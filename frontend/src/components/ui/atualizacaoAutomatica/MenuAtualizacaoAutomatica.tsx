import { useState } from "react";
import { autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, shift, useClick, useDismiss, useFloating, useInteractions, useRole } from "@floating-ui/react";
import { ChevronDown } from "lucide-react";
import { cn } from "../../../lib/cn";
import { ICONE_CONTROLE } from "../estilos";
import { OPCOES_MINUTOS } from "./atualizacaoAutomatica";
import type { ControleAutomatico } from "./useAtualizacaoAutomatica";

// A setinha colada ao botão "Atualizar" e o painel que ela abre: ligar a atualização automática e escolher o intervalo. O botão ao lado
// precisa tirar o arredondado da direita (`rounded-r-none`); os dois ficam dentro de um `inline-flex items-stretch`.

const horaMinuto = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** "próxima às 15:40"; null com a opção desligada. */
export const rotuloProxima = (proxima: number | null): string | null => (proxima === null ? null : `próxima às ${horaMinuto.format(proxima)}`);

export function PainelAutomatico({ controle, aviso }: { controle: ControleAutomatico; aviso?: string }) {
  return (
    <div className="space-y-2.5">
      <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          checked={controle.ligado}
          disabled={controle.indisponivel}
          onChange={(e) => controle.alterar({ ligado: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-primary"
        />
        Atualizar automaticamente
      </label>
      <label className="flex items-center gap-2 pl-6 text-sm text-foreground">
        A cada
        <select
          value={controle.minutos}
          disabled={controle.indisponivel}
          onChange={(e) => controle.alterar({ minutos: Number(e.target.value) })}
          className="h-8 rounded-md border border-border bg-surface px-1.5 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          {OPCOES_MINUTOS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        minuto(s)
      </label>
      <p className="text-[11px] leading-snug text-muted">Só enquanto esta tela estiver aberta.{aviso ? ` ${aviso}` : ""}</p>
    </div>
  );
}

export function MenuAtualizacaoAutomatica({ controle, aviso }: { controle: ControleAutomatico; aviso?: string }) {
  const [aberto, setAberto] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open: aberto,
    onOpenChange: setAberto,
    placement: "bottom-end",
    whileElementsMounted: autoUpdate,
    middleware: [offset(4), flip(), shift({ padding: 8 })],
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([useClick(context), useDismiss(context), useRole(context)]);
  const titulo = controle.ligado ? `Atualização automática ligada, a cada ${controle.minutos} minutos` : "Atualização automática";

  return (
    <>
      <button
        type="button"
        ref={refs.setReference}
        aria-label={titulo}
        title={titulo}
        className={cn(
          "-ml-px inline-flex w-7 items-center justify-center rounded-r-md border border-border bg-surface transition-colors hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          controle.ligado ? "text-primary" : "text-foreground"
        )}
        {...getReferenceProps()}
      >
        <ChevronDown {...ICONE_CONTROLE} />
      </button>
      {aberto && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={-1}>
            <div ref={refs.setFloating} style={floatingStyles} className="z-popover w-64 rounded-md border border-border bg-surface p-3 shadow-lg outline-none" {...getFloatingProps()}>
              <PainelAutomatico controle={controle} aviso={aviso} />
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
