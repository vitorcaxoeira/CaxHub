// Tamanho de um modal arrastado pelas bordas direita e inferior (24/11/2026, pedido do Vitor). O modal fica centralizado na tela, então ele cresce
// dos dois lados: para a borda arrastada ficar sob o ponteiro, o tamanho muda 2 × o deslocamento. Limites: mínimo fixo e 96% da janela.

export const MODAL_LARGURA_MIN = 320;
export const MODAL_ALTURA_MIN = 200;
export const MODAL_FRACAO_MAX = 0.96;

/** Inteiro dentro de [min, max]. */
function limitarTamanho(valor: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(valor)));
}

/** Novo tamanho (px) num eixo: `inicial` + 2 × `deslocamento`, entre `min` e 96% da janela (`janela`). */
export function novoTamanhoDoModal(inicial: number, deslocamento: number, janela: number, min: number): number {
  const max = Math.max(min, Math.floor(janela * MODAL_FRACAO_MAX));
  return limitarTamanho(inicial + 2 * deslocamento, min, max);
}

// Posição do modal arrastado pelo título (24/11/2026): deslocamento (x, y) em px a partir do centro da janela, onde ele nasce. O cabeçalho nunca sai da
// janela: sobram pelo menos MODAL_VISIVEL_X px na horizontal e o topo fica entre 0 e a altura da janela menos MODAL_VISIVEL_Y.
export const MODAL_VISIVEL_X = 80;
export const MODAL_VISIVEL_Y = 48;

export interface PosicaoModal { x: number; y: number }
export interface TamanhoPx { w: number; h: number }

/** Nova posição: `inicial` + o deslocamento do ponteiro (`dx`, `dy`), mantida dentro da janela. */
export function novaPosicaoDoModal(inicial: PosicaoModal, dx: number, dy: number, modal: TamanhoPx, janela: TamanhoPx): PosicaoModal {
  const folgaX = (janela.w - modal.w) / 2; // esquerda do modal centralizado
  const folgaY = (janela.h - modal.h) / 2; // topo do modal centralizado
  const limite = (v: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, v)));
  return {
    x: limite(inicial.x + dx, MODAL_VISIVEL_X - modal.w - folgaX, janela.w - MODAL_VISIVEL_X - folgaX),
    y: limite(inicial.y + dy, -folgaY, janela.h - MODAL_VISIVEL_Y - folgaY),
  };
}
