import assert from "node:assert/strict";
import { test } from "node:test";
import { ContextoViagem, podeAprovarViagem, ViagemPermissao } from "./solicitacoesViagem";

const ctx = (userId: number, role: string, gerenciados: number[]): ContextoViagem => ({
  userId,
  role,
  contexto: { consultor: null, departamentosGerenciados: gerenciados, departamentosTime: [] },
});
const viagem = (solicitanteId: number, depexe: number | null = 4): ViagemPermissao => ({ solicitanteId, aprovacaoCodemp: 1, aprovacaoDepexe: depexe });

test("admin sempre decide, até o próprio pedido", () => {
  assert.equal(podeAprovarViagem(ctx(1, "admin", []), viagem(2)), true);
  assert.equal(podeAprovarViagem(ctx(1, "admin", []), viagem(1)), true);
});

test("gestor do departamento do snapshot decide o pedido de outra pessoa", () => {
  assert.equal(podeAprovarViagem(ctx(5, "user", [4]), viagem(2, 4)), true);
});

test("solicitante que é gestor de alguma área decide o próprio pedido", () => {
  assert.equal(podeAprovarViagem(ctx(2, "user", [4]), viagem(2, 4)), true);
  // gestor de outra área que não a do snapshot: também vale (decisão de 08/12/2026)
  assert.equal(podeAprovarViagem(ctx(2, "user", [9]), viagem(2, 4)), true);
});

test("solicitante sem gestão de área não decide o próprio pedido", () => {
  assert.equal(podeAprovarViagem(ctx(2, "user", []), viagem(2, 4)), false);
});

test("gestor de outra área não decide o pedido de terceiros", () => {
  assert.equal(podeAprovarViagem(ctx(5, "user", [9]), viagem(2, 4)), false);
  assert.equal(podeAprovarViagem(ctx(5, "user", [4]), viagem(2, null)), false);
});
