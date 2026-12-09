import assert from "node:assert/strict";
import { test } from "node:test";
import { diasDaVaga } from "./recrutamento";

test("vaga concluída conta da abertura até a conclusão", () => {
  assert.equal(diasDaVaga(new Date("2026-01-01T00:00:00Z"), new Date("2026-01-31T12:00:00Z"), new Date("2026-12-09T00:00:00Z")), 30);
});

test("vaga aberta conta da abertura até agora", () => {
  assert.equal(diasDaVaga(new Date("2026-12-01T00:00:00Z"), null, new Date("2026-12-09T10:00:00Z")), 8);
});

test("sem data de abertura não inventa prazo, e data futura não dá negativo", () => {
  assert.equal(diasDaVaga(null, null, new Date()), null);
  assert.equal(diasDaVaga(new Date("2026-12-20T00:00:00Z"), null, new Date("2026-12-09T00:00:00Z")), 0);
});
