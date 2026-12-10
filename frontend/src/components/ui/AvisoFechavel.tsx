import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../lib/cn";

// Faixa de alerta no meio da tela (erro, atenção, informação) com um X para fechar (10/12/2026, pedido do Vitor: todo alerta em meio à tela
// pode ser dispensado). Cada tela mantém a aparência dela: o componente recebe as MESMAS classes da faixa e só acrescenta o espaço e o
// botão do X no canto. Fechar vale enquanto a tela está aberta: saiu e voltou (ou o alerta sumiu e reapareceu, como um erro novo), ele volta.
// O conteúdo vai dentro de um <div> (não <p>) para aceitar qualquer filho, inclusive listas e botões.
export function AvisoFechavel({
  className,
  children,
  role,
  rotuloFechar = "Fechar aviso",
}: {
  className?: string;
  children: ReactNode;
  role?: "alert" | "status";
  rotuloFechar?: string;
}) {
  const [fechado, setFechado] = useState(false);
  if (fechado) return null;
  return (
    <div className={cn(className, "relative pr-9")} role={role}>
      {children}
      <button
        type="button"
        onClick={() => setFechado(true)}
        aria-label={rotuloFechar}
        title={rotuloFechar}
        className="absolute right-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded opacity-70 transition hover:bg-black/5 hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/10 print:hidden"
      >
        <X size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
