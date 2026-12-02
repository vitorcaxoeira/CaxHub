import assert from "node:assert/strict";
import { test } from "node:test";
import { TIPCOL_CLT, tipoDeVinculo } from "./analiseTempos";

test("tipoDeVinculo: só o tipcol 1 do HCM é CLT; qualquer outro valor, ou sem vínculo HCM, é PJ", () => {
  assert.equal(TIPCOL_CLT, 1);
  assert.equal(tipoDeVinculo(1), "CLT");
  assert.equal(tipoDeVinculo(2), "PJ");
  assert.equal(tipoDeVinculo(3), "PJ");
  assert.equal(tipoDeVinculo(null), "PJ");
  assert.equal(tipoDeVinculo(undefined), "PJ");
});
