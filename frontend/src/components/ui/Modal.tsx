import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../lib/cn";
import { MODAL_ALTURA_MIN, MODAL_LARGURA_MIN, novaPosicaoDoModal, novoTamanhoDoModal, type PosicaoModal, type TamanhoPx } from "./redimensionarModal";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitulo?: string;
  children: ReactNode;
  className?: string;
  // Desliga os fechamentos ACIDENTAIS — clique no backdrop e Esc. Pro modal que pede uma
  // decisão (um texto, um sim/não), onde sair sem querer perde o que a pessoa escreveu.
  // O ✕ do cabeçalho continua fechando: um <dialog> sem nenhuma saída pelo teclado seria
  // uma armadilha de foco.
  fecharPorFora?: boolean;
  // O conteúdo cuida da própria rolagem (ex.: uma tabela com cabeçalho fixo): o modal não rola, fica limitado a 90% da tela e o corpo vira
  // uma coluna flexível em que o filho com `min-h-0 flex-1 overflow-auto` ocupa o resto. Sem isso, modal com tabela rolável tinha 3 barras
  // (a do <dialog>, a do corpo e a da tabela).
  corpoFixo?: boolean;
}

// Abre (e fecha) o <dialog> em que está. Precisa ser o PRIMEIRO filho dele, e não um efeito do próprio Modal: o React aplica o
// `autoFocus` (chamando `focus()`, sem gerar atributo no HTML) enquanto monta o conteúdo, ANTES de qualquer efeito do pai. Com o
// dialog ainda fechado o foco se perdia, o showModal() posterior focava o ✕, e o primeiro espaço digitado fechava a janela
// (27/11/2026). Como os irmãos são processados em ordem, o efeito daqui roda antes do `autoFocus` dos campos que vêm depois.
// Vale para o conteúdo montado junto com a abertura (ou depois dela); o que já estava montado com a janela fechada não é refocado.
function AberturaDoDialog({ aberto }: { aberto: boolean }) {
  const marcador = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const dialog = marcador.current?.closest("dialog");
    if (!dialog) return;
    if (aberto && !dialog.open) dialog.showModal();
    if (!aberto && dialog.open) dialog.close();
  }, [aberto]);

  return <span ref={marcador} hidden />;
}

type Alca = "x" | "y" | "xy";

// Alças nas bordas direita e inferior e no canto (trazido do CaxHub_Dash, 30/11/2026): arrastar aumenta ou diminui o modal na horizontal, na vertical ou nas
// duas. Só com mouse/toque (sem parada de Tab, para não mexer no foco dos formulários); duplo clique volta ao tamanho padrão. O tamanho NÃO é lembrado:
// fechou e abriu de novo, volta ao padrão. No celular o modal já ocupa a largura toda, então as alças só aparecem de `sm` para cima.
const ALCAS: { alca: Alca; classe: string; cursor: string }[] = [
  { alca: "x", classe: "right-0 top-0 h-full w-[5px]", cursor: "col-resize" },
  { alca: "y", classe: "bottom-0 left-0 h-[5px] w-full", cursor: "row-resize" },
  { alca: "xy", classe: "bottom-0 right-0 h-3 w-3", cursor: "nwse-resize" },
];

// Mover o modal: segurar o título e arrastar leva o modal para outro lugar, para ver os dados da tela de baixo. Movido, o fundo escurecido clareia; ele segue
// modal (foco preso, Esc, tela de baixo sem clique). Duplo clique no título volta ao centro. A posição também NÃO é lembrada. Só de `sm` para cima.
// A posição vai por left/right/top/bottom, e NÃO por `transform`: com transform o <dialog> viraria a referência dos filhos `position: fixed` (funil de coluna,
// painel de colunas, menus) e cortaria na borda os que hoje passam dela.
const MEDIA_SM = "(min-width: 640px)";

const tamanhoDaJanela = (): TamanhoPx => ({ w: window.innerWidth, h: window.innerHeight });

function travarSelecao(cursor: string) {
  document.body.style.userSelect = "none";
  document.body.style.cursor = cursor;
}

function liberarSelecao() {
  document.body.style.removeProperty("user-select");
  document.body.style.removeProperty("cursor");
}

// Dialog nativo — foco preso e Esc de graça, sem precisar de lib. `onClose` cobre Esc
// (evento `close` do <dialog>) e clique no backdrop (clique cujo alvo é o próprio
// elemento, não um filho — <dialog> ocupa a tela toda quando aberto via showModal()).
export function Modal({ open, onClose, title, subtitulo, children, className, fecharPorFora = true, corpoFixo = false }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tam, setTam] = useState<TamanhoPx | null>(null);
  const [pos, setPos] = useState<PosicaoModal | null>(null);
  const movendo = useRef<{ x: number; y: number; pos: PosicaoModal; modal: TamanhoPx } | null>(null);
  const arraste = useRef<{ x: number; y: number; w: number; h: number; alca: Alca } | null>(null);
  // Só fecha por fora o clique que COMEÇOU no fundo. Quem arrasta de dentro (alça, título, seleção de texto) e solta fora pode gerar um `click` no
  // <dialog>, por exemplo ao encolher o modal; a regra não depende de a alça ter recebido o soltar do mouse.
  const apertouNoFundo = useRef(false);

  useEffect(() => {
    if (!open) {
      // Nem o tamanho nem a posição são lembrados: ao fechar, volta ao padrão (centro).
      setTam(null);
      setPos(null);
      return;
    }
    // Fechou (ou saiu da tela) no meio de um arraste: o cursor e a seleção de texto do <body> não podem ficar travados.
    return () => {
      if (!movendo.current && !arraste.current) return;
      movendo.current = null;
      arraste.current = null;
      liberarSelecao();
    };
  }, [open]);

  // Com o modal aberto a roda do mouse não pode rolar a tela de trás. O <dialog> fica no DOM dentro da página: quando o conteúdo dele não
  // tem o que rolar (ou chega ao fim), a rolagem passava para o documento (10/12/2026, modal de origem do Recrutamento). Trava o <html>, e
  // não o <body>, que o AppShell já usa para o menu do celular. `scrollbar-gutter` guarda o espaço da barra para a tela não pular de lado.
  // Modal dentro de modal: cada um guarda o estado que encontrou e devolve ao fechar (o último a fechar devolve o original).
  useEffect(() => {
    if (!open) return;
    const html = document.documentElement;
    const antes = { overflow: html.style.overflow, gutter: html.style.scrollbarGutter };
    html.style.overflow = "hidden";
    html.style.scrollbarGutter = "stable";
    return () => {
      html.style.overflow = antes.overflow;
      html.style.scrollbarGutter = antes.gutter;
    };
  }, [open]);

  function iniciarMovimento(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !ref.current || (e.target as Element).closest("button") || !window.matchMedia(MEDIA_SM).matches) return;
    e.preventDefault();
    const r = ref.current.getBoundingClientRect();
    movendo.current = { x: e.clientX, y: e.clientY, pos: pos ?? { x: 0, y: 0 }, modal: { w: r.width, h: r.height } };
    e.currentTarget.setPointerCapture(e.pointerId);
    travarSelecao("move");
  }

  function moverModal(e: PointerEvent<HTMLDivElement>) {
    const m = movendo.current;
    if (!m) return;
    setPos(novaPosicaoDoModal(m.pos, e.clientX - m.x, e.clientY - m.y, m.modal, tamanhoDaJanela()));
  }

  function iniciarAjuste(e: PointerEvent<HTMLDivElement>, alca: Alca, cursor: string) {
    if (e.button !== 0 || !ref.current) return;
    e.preventDefault();
    e.stopPropagation();
    const r = ref.current.getBoundingClientRect();
    arraste.current = { x: e.clientX, y: e.clientY, w: r.width, h: r.height, alca };
    e.currentTarget.setPointerCapture(e.pointerId);
    travarSelecao(cursor);
  }

  function ajustar(e: PointerEvent<HTMLDivElement>) {
    const a = arraste.current;
    if (!a) return;
    const novo = {
      w: a.alca === "y" ? a.w : novoTamanhoDoModal(a.w, e.clientX - a.x, window.innerWidth, MODAL_LARGURA_MIN),
      h: a.alca === "x" ? a.h : novoTamanhoDoModal(a.h, e.clientY - a.y, window.innerHeight, MODAL_ALTURA_MIN),
    };
    setTam(novo);
    // Modal já movido cresce dos dois lados do seu centro: sem reconferir, o título (e o ✕) podia sair por cima da janela.
    setPos((atual) => atual && novaPosicaoDoModal(atual, 0, 0, novo, tamanhoDaJanela()));
  }

  function soltar(e: PointerEvent<HTMLDivElement>) {
    if (!movendo.current && !arraste.current) return;
    movendo.current = null;
    arraste.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    liberarSelecao();
  }

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      // Esc dispara `cancel` antes de `close`; barrar ali é o único jeito de impedir o
      // fechamento nativo do <dialog>.
      onCancel={(e) => {
        if (!fecharPorFora) e.preventDefault();
      }}
      // Fase de captura: as alças param a propagação do pointerdown.
      onPointerDownCapture={(e) => {
        apertouNoFundo.current = e.target === ref.current;
      }}
      onClick={(e) => fecharPorFora && apertouNoFundo.current && e.target === ref.current && onClose()}
      // Ajustado pela pessoa: largura e altura valem no lugar de `max-w-*`/`max-h-*`, e o corpo ocupa o resto (coluna flexível).
      style={{
        ...(tam ? { width: tam.w, height: tam.h, maxWidth: "none", maxHeight: "none" } : {}),
        ...(pos ? { left: pos.x, right: -pos.x, top: pos.y, bottom: -pos.y } : {}),
      }}
      className={cn(
        // O Preflight do Tailwind zera `margin` de todo elemento (inclusive <dialog>) —
        // sem `m-auto` o <dialog nativo> perde a centralização automática que o
        // navegador dá de graça em showModal() (via margin:auto no modo modal).
        "fixed inset-0 m-auto h-fit w-full max-w-lg rounded-lg border border-border bg-surface p-0 text-foreground shadow-lg",
        // Movido: o fundo clareia para dar para ler os dados da tela de baixo.
        pos ? "backdrop:bg-black/10" : "backdrop:bg-black/50",
        // `open:flex` e não `flex`: display fixo deixaria o <dialog> fechado visível (o navegador o esconde com display: none).
        (corpoFixo || tam) && "overflow-hidden open:flex open:flex-col",
        corpoFixo && !tam && "max-h-[90vh]",
        className
      )}
    >
      <AberturaDoDialog aberto={open} />
      <div
        title="Arraste para mover · duplo clique volta ao centro"
        onPointerDown={iniciarMovimento}
        onPointerMove={moverModal}
        onPointerUp={soltar}
        onPointerCancel={soltar}
        onDoubleClick={(e) => {
          if ((e.target as Element).closest("button")) return;
          setPos(null);
          window.getSelection()?.removeAllRanges();
        }}
        className="flex flex-none touch-none items-start justify-between gap-3 border-b border-border p-4 sm:cursor-move"
      >
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          {subtitulo && <p className="mt-0.5 truncate text-[12.5px] text-muted">{subtitulo}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar"
          className="flex-none rounded-md p-1 text-muted hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className={corpoFixo ? "flex min-h-0 flex-1 flex-col p-4" : tam ? "min-h-0 flex-1 overflow-y-auto p-4" : "max-h-[75vh] overflow-y-auto overscroll-contain p-4"}>
        {children}
      </div>
      {ALCAS.map(({ alca, classe, cursor }) => (
        <div
          key={alca}
          aria-hidden="true"
          title="Arraste para ajustar o tamanho · duplo clique volta ao padrão"
          onPointerDown={(e) => iniciarAjuste(e, alca, cursor)}
          onPointerMove={ajustar}
          onPointerUp={soltar}
          onPointerCancel={soltar}
          onDoubleClick={() => setTam(null)}
          className={cn("absolute z-10 hidden touch-none transition-colors hover:bg-primary/30 sm:block", classe)}
          style={{ cursor }}
        />
      ))}
    </dialog>
  );
}
