import { test } from "node:test";
import assert from "node:assert/strict";
import { consultaDeAcesso, consultorDesabilitado } from "./acessoConsultor";

test("consultorDesabilitado: quem não é consultor não é afetado", () => {
  assert.equal(consultorDesabilitado([]), false);
});

test("consultorDesabilitado: conhab 0 (ou nulo) em todos os cadastros bloqueia", () => {
  assert.equal(consultorDesabilitado([{ conhab: 0 }]), true);
  assert.equal(consultorDesabilitado([{ conhab: 0 }, { conhab: 0 }]), true);
  assert.equal(consultorDesabilitado([{ conhab: null }]), true);
});

test("consultorDesabilitado: um cadastro habilitado basta", () => {
  assert.equal(consultorDesabilitado([{ conhab: 1 }]), false);
  assert.equal(consultorDesabilitado([{ conhab: 0 }, { conhab: 1 }]), false);
});

test("consultaDeAcesso: e-mail em minúsculas, aspas dobradas e sem ORDER BY", () => {
  const sql = consultaDeAcesso("  Joao.D'Avila@Empresa.com ");
  assert.match(sql, /WHERE LOWER\(email\) = 'joao\.d''avila@empresa\.com'$/);
  assert.doesNotMatch(sql, /ORDER BY/i);
});
