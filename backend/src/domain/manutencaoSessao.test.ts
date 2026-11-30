import { test } from "node:test";
import assert from "node:assert/strict";
import {
  camposQueMudaram,
  dividirNaMeiaNoite,
  horariosDoSenior,
  motivoBloqueioManutencao,
  motivoBloqueioManutencaoPendente,
  preservarSegundos,
} from "./manutencaoSessao";

// 2026-11-05 em Brasília (UTC-3): 09:00 = 12:00Z
const em = (hhmmZ: string) => new Date(`2026-11-05T${hhmmZ}:00Z`);

test("horariosDoSenior: converte para minutos de parede brasileira", () => {
  const r = horariosDoSenior(em("12:00"), em("15:30"));
  assert.deepEqual(r, { ok: true, horini: 9 * 60, horfim: 12 * 60 + 30 });
});

test("horariosDoSenior: segundos de diferença no mesmo minuto são duração zero", () => {
  const r = horariosDoSenior(new Date("2026-11-05T12:00:05Z"), new Date("2026-11-05T12:00:50Z"));
  assert.equal(r.ok, false);
});

test("horariosDoSenior: fim antes do início é recusado", () => {
  assert.equal(horariosDoSenior(em("15:00"), em("12:00")).ok, false);
});

const base = { datati: new Date("2026-11-05T00:00:00Z"), horini: 540, horfim: 720, desati: "Teste" };

test("camposQueMudaram: nada mudou", () => {
  assert.deepEqual(camposQueMudaram(base, { ...base }), []);
});

test("camposQueMudaram: espaços nas pontas da descrição não contam", () => {
  assert.deepEqual(camposQueMudaram(base, { ...base, desati: "  Teste " }), []);
  assert.deepEqual(camposQueMudaram({ ...base, desati: null }, { ...base, desati: "" }), []);
});

test("camposQueMudaram: lista cada campo alterado", () => {
  const depois = { datati: new Date("2026-11-06T00:00:00Z"), horini: 550, horfim: 730, desati: "Outro" };
  assert.deepEqual(camposQueMudaram(base, depois), ["datati", "horini", "horfim", "desati"]);
});

test("camposQueMudaram: só descrição", () => {
  assert.deepEqual(camposQueMudaram(base, { ...base, desati: "Novo" }), ["desati"]);
});

const ok = { souAdmin: true, temRatItem: true, removidaNoSenior: false, sitrat: 9 };

test("motivoBloqueioManutencao: admin com RAT Digitada pode", () => {
  assert.equal(motivoBloqueioManutencao(ok), null);
});

test("motivoBloqueioManutencao: quem não é admin só lê, mesmo com a RAT Digitada", () => {
  assert.match(motivoBloqueioManutencao({ ...ok, souAdmin: false })!, /Somente o administrador/);
});

test("motivoBloqueioManutencao: RAT fora de Digitado, excluída ou sessão sem RAT bloqueiam", () => {
  for (const sitrat of [8, 6, 5, 4, 2, 1, null]) {
    assert.match(motivoBloqueioManutencao({ ...ok, sitrat })!, /Digitado/, String(sitrat));
  }
  assert.match(motivoBloqueioManutencao({ ...ok, removidaNoSenior: true })!, /excluída no Senior/);
  assert.match(motivoBloqueioManutencao({ ...ok, temRatItem: false })!, /ainda não foi confirmada/);
});

const pendente = { souAdmin: false, souDono: false, consultorNoMeuTime: true };

test("motivoBloqueioManutencaoPendente: gestor mantém a sessão do time", () => {
  assert.equal(motivoBloqueioManutencaoPendente(pendente), null);
});

test("motivoBloqueioManutencaoPendente: admin mantém qualquer uma, inclusive a própria", () => {
  assert.equal(motivoBloqueioManutencaoPendente({ souAdmin: true, souDono: true, consultorNoMeuTime: false }), null);
});

test("motivoBloqueioManutencaoPendente: gestor na própria sessão e consultor de fora do time não podem", () => {
  assert.match(motivoBloqueioManutencaoPendente({ ...pendente, souDono: true })!, /Pedir ajuste/);
  assert.match(motivoBloqueioManutencaoPendente({ ...pendente, consultorNoMeuTime: false })!, /gestor do consultor/);
});

// Brasília = UTC-3: os instantes abaixo são escritos já com o offset.
const brt = (s: string) => new Date(`${s}-03:00`);
const iso = (trechos: { inicio: Date; fim: Date }[]) => trechos.map((t) => [t.inicio.toISOString(), t.fim.toISOString()]);
const par = (a: string, b: string) => [brt(a).toISOString(), brt(b).toISOString()];

test("dividirNaMeiaNoite: 22:00 → 02:00 vira 22:00–23:59 e 00:00–02:00", () => {
  assert.deepEqual(iso(dividirNaMeiaNoite(brt("2026-11-30T22:00:00"), brt("2026-12-01T02:00:00"))), [
    par("2026-11-30T22:00:00", "2026-11-30T23:59:00"),
    par("2026-12-01T00:00:00", "2026-12-01T02:00:00"),
  ]);
});

test("dividirNaMeiaNoite: 3 dias viram 3 trechos e os segundos das pontas ficam", () => {
  assert.deepEqual(iso(dividirNaMeiaNoite(brt("2026-11-29T23:00:15"), brt("2026-12-01T01:00:40"))), [
    par("2026-11-29T23:00:15", "2026-11-29T23:59:00"),
    par("2026-11-30T00:00:00", "2026-11-30T23:59:00"),
    par("2026-12-01T00:00:00", "2026-12-01T01:00:40"),
  ]);
});

test("dividirNaMeiaNoite: trecho sem 1 minuto cheio é descartado (nas duas pontas)", () => {
  assert.deepEqual(iso(dividirNaMeiaNoite(brt("2026-11-30T22:00:00"), brt("2026-12-01T00:00:20"))), [
    par("2026-11-30T22:00:00", "2026-11-30T23:59:00"),
  ]);
  assert.deepEqual(iso(dividirNaMeiaNoite(brt("2026-11-30T23:59:30"), brt("2026-12-01T01:00:00"))), [
    par("2026-12-01T00:00:00", "2026-12-01T01:00:00"),
  ]);
});

test("dividirNaMeiaNoite: mesmo dia de Brasília (mesmo virando o dia UTC) não divide; fim antes do início é vazio", () => {
  assert.deepEqual(iso(dividirNaMeiaNoite(brt("2026-11-30T20:00:00"), brt("2026-11-30T23:00:00"))), [
    par("2026-11-30T20:00:00", "2026-11-30T23:00:00"),
  ]);
  assert.deepEqual(dividirNaMeiaNoite(brt("2026-11-30T23:00:00"), brt("2026-11-30T20:00:00")), []);
});

test("preservarSegundos: mesmo minuto mantém o instante gravado; minuto diferente vale o novo", () => {
  const atual = brt("2026-11-30T10:00:45");
  assert.equal(preservarSegundos(brt("2026-11-30T10:00:00"), atual), atual);
  const novo = brt("2026-11-30T10:01:00");
  assert.equal(preservarSegundos(novo, atual), novo);
});
