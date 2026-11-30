import { describe, expect, it } from "vitest";
import { MODAL_ALTURA_MIN, MODAL_LARGURA_MIN, novaPosicaoDoModal, novoTamanhoDoModal } from "./redimensionarModal";

describe("novoTamanhoDoModal", () => {
  it("o modal é centralizado: o tamanho muda 2 × o deslocamento da borda", () => {
    expect(novoTamanhoDoModal(600, 50, 1600, MODAL_LARGURA_MIN)).toBe(700);
    expect(novoTamanhoDoModal(600, -50, 1600, MODAL_LARGURA_MIN)).toBe(500);
  });

  it("não passa de 96% da janela nem fica menor que o mínimo", () => {
    expect(novoTamanhoDoModal(600, 5000, 1000, MODAL_LARGURA_MIN)).toBe(960);
    expect(novoTamanhoDoModal(600, -5000, 1000, MODAL_LARGURA_MIN)).toBe(MODAL_LARGURA_MIN);
    expect(novoTamanhoDoModal(400, -5000, 800, MODAL_ALTURA_MIN)).toBe(MODAL_ALTURA_MIN);
  });

  it("janela menor que o mínimo: vale o mínimo", () => {
    expect(novoTamanhoDoModal(300, 10, 200, MODAL_LARGURA_MIN)).toBe(MODAL_LARGURA_MIN);
  });
});

describe("novaPosicaoDoModal", () => {
  const janela = { w: 1600, h: 1000 };
  const modal = { w: 1000, h: 600 };

  it("move livremente dentro da janela", () => {
    expect(novaPosicaoDoModal({ x: 0, y: 0 }, -300, 120, modal, janela)).toEqual({ x: -300, y: 120 });
    expect(novaPosicaoDoModal({ x: -300, y: 120 }, 50, -20, modal, janela)).toEqual({ x: -250, y: 100 });
  });

  it("o título nunca sai da janela: sobra 80 px na horizontal e o topo fica entre 0 e a altura − 48", () => {
    // modal centralizado: esquerda 300, topo 200. Mais à esquerda: o lado direito fica com 80 px visíveis.
    expect(novaPosicaoDoModal({ x: 0, y: 0 }, -9999, 0, modal, janela).x).toBe(80 - 1000 - 300);
    expect(novaPosicaoDoModal({ x: 0, y: 0 }, 9999, 0, modal, janela).x).toBe(1600 - 80 - 300);
    expect(novaPosicaoDoModal({ x: 0, y: 0 }, 0, -9999, modal, janela).y).toBe(-200);
    expect(novaPosicaoDoModal({ x: 0, y: 0 }, 0, 9999, modal, janela).y).toBe(1000 - 48 - 200);
  });
});
