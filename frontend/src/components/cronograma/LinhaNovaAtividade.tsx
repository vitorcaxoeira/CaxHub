import { useEffect, useRef, useState } from "react";
import { RECUO_ATE_ICONE_PX, RECUO_BASE_PX, RECUO_NIVEL_PX } from "./LinhaNo";

interface LinhaNovaAtividadeProps {
  pastaNome: string;
  profundidade: number;
  onCriar: (nome: string) => Promise<void>;
  abrirAutomaticamente?: boolean;
  onAbriu?: () => void;
}

export function LinhaNovaAtividade({ pastaNome, profundidade, onCriar, abrirAutomaticamente, onAbriu }: LinhaNovaAtividadeProps) {
  const [editando, setEditando] = useState(false);
  const [valor, setValor] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Mesmo recuo das atividades filhas (profundidade + 1) mais a seta de expandir, de modo que o "＋"
  // fica na vertical do círculo de status das atividades irmãs, e não do chevron.
  const paddingEsquerda = RECUO_BASE_PX + (profundidade + 1) * RECUO_NIVEL_PX + RECUO_ATE_ICONE_PX;

  useEffect(() => {
    if (abrirAutomaticamente) {
      setEditando(true);
      requestAnimationFrame(() => inputRef.current?.focus());
      onAbriu?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abrirAutomaticamente]);

  async function salvar() {
    const nome = valor.trim();
    if (nome === "") {
      setEditando(false);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      await onCriar(nome);
      setValor("");
      // Mantém aberto pra próxima atividade (Enter salva e abre a próxima).
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (err) {
      setErro((err as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  if (!editando) {
    return (
      <button
        onClick={() => setEditando(true)}
        className="flex min-h-7 w-full items-center gap-2 border-b border-border/50 py-1 pr-3 text-left text-[13px] text-muted hover:bg-surface-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        style={{ paddingLeft: paddingEsquerda }}
      >
        {/* Com a árvore rolada na horizontal (abaixo de `lg`), o texto continua à vista. */}
        <span className="max-lg:sticky max-lg:left-3">＋ Nova atividade em {pastaNome}…</span>
      </button>
    );
  }

  return (
    <div className="border-b border-border/50 py-1 pr-3" style={{ paddingLeft: paddingEsquerda }}>
      {/* Abaixo de `lg` a linha é mais larga que a tela: o campo fica preso à esquerda e cabe nela. */}
      <div className="flex items-center gap-2 max-lg:sticky max-lg:left-3 max-lg:w-[min(24rem,calc(100vw-10rem))]">
        <input
          ref={inputRef}
          autoFocus
          type="text"
          value={valor}
          disabled={salvando}
          placeholder="Nome da atividade"
          onChange={(e) => setValor(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") salvar();
            if (e.key === "Escape") {
              setEditando(false);
              setValor("");
              setErro(null);
            }
          }}
          onBlur={() => {
            if (valor.trim() === "") setEditando(false);
          }}
          className="w-full max-w-sm rounded-md border border-primary/40 bg-surface px-2 py-1 text-[13px] text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      {erro && <p className="mt-1 text-[11px] text-destructive">{erro}</p>}
    </div>
  );
}
