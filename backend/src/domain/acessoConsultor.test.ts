import { test } from "node:test";
import assert from "node:assert/strict";
import { consultaDeAcesso, consultorDesabilitado, resumoDoConsultor } from "./acessoConsultor";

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

test("resumoDoConsultor: sem cadastro não há o que mostrar", () => {
  assert.equal(resumoDoConsultor([]), null);
});

test("resumoDoConsultor: mostra a mesma decisão do login (nulo conta como desabilitado)", () => {
  assert.deepEqual(resumoDoConsultor([{ codusu: 63, conhab: 1 }]), { codusu: 63, conhab: 1, codusus: [63] });
  assert.deepEqual(resumoDoConsultor([{ codusu: 146, conhab: null }]), { codusu: 146, conhab: 0, codusus: [146] });
});

test("resumoDoConsultor: com dois cadastros, vale o habilitado; sem nenhum, o de menor código", () => {
  assert.deepEqual(resumoDoConsultor([{ codusu: 90, conhab: 1 }, { codusu: 12, conhab: 0 }]), { codusu: 90, conhab: 1, codusus: [12, 90] });
  assert.deepEqual(resumoDoConsultor([{ codusu: 90, conhab: 0 }, { codusu: 12, conhab: 0 }]), { codusu: 12, conhab: 0, codusus: [12, 90] });
});
