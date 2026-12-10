import { test } from "node:test";
import assert from "node:assert/strict";
import { fimDoDiaDaSessao, horasEntre, lerAjusteDeSessao, motivoParaNaoIniciar, paradaAutomatica, SessaoPdiInvalida, situacaoDoPrazo } from "./pdiSessoes";

const acaoOk = { situacao: "IN_PROGRESS", removidoEmSenior: null, objetivoRemovido: false, objetivoSituacao: "IN_PROGRESS", doColaborador: true };

test("motivoParaNaoIniciar: ação obrigatória, do próprio PDI, aberta; sem outra sessão de PDI nem atividade aberta", () => {
  const base = { acao: acaoOk, temSessaoPdiAberta: false, temAtividadeAberta: false };
  assert.equal(motivoParaNaoIniciar(base), null);
  assert.equal(motivoParaNaoIniciar({ ...base, acao: { ...acaoOk, situacao: "NOT_STARTED" } }), null);
  assert.equal(motivoParaNaoIniciar({ ...base, acao: null })?.status, 404);
  assert.equal(motivoParaNaoIniciar({ ...base, acao: { ...acaoOk, doColaborador: false } })?.status, 403);
  assert.equal(motivoParaNaoIniciar({ ...base, acao: { ...acaoOk, situacao: "DONE" } })?.status, 409);
  assert.equal(motivoParaNaoIniciar({ ...base, acao: { ...acaoOk, objetivoSituacao: "CANCELLED" } })?.status, 409);
  assert.equal(motivoParaNaoIniciar({ ...base, acao: { ...acaoOk, removidoEmSenior: new Date() } })?.status, 409);
  assert.match(motivoParaNaoIniciar({ ...base, temSessaoPdiAberta: true })!.mensagem, /já tem um estudo/);
  assert.match(motivoParaNaoIniciar({ ...base, temAtividadeAberta: true })!.mensagem, /atividade em andamento/);
});

test("fimDoDiaDaSessao: 23:59:59 de Brasília do dia do início, inclusive começando depois das 21h (dia UTC seguinte)", () => {
  // 10/12/2026 14:00 BRT = 17:00Z
  assert.equal(fimDoDiaDaSessao(new Date("2026-12-10T17:00:00Z")).toISOString(), "2026-12-11T02:59:59.000Z");
  // 10/12/2026 22:30 BRT = 11/12 01:30Z: ainda é o dia 10 em Brasília
  assert.equal(fimDoDiaDaSessao(new Date("2026-12-11T01:30:00Z")).toISOString(), "2026-12-11T02:59:59.000Z");
});

test("paradaAutomatica: página fechada há 90 s fecha no instante do pedido; virada do dia fecha às 23:59:59", () => {
  const inicio = new Date("2026-12-10T17:00:00Z");
  const pedido = new Date("2026-12-10T18:00:00Z");
  assert.equal(paradaAutomatica({ inicio, fechamentoSolicitadoEm: pedido }, new Date(pedido.getTime() + 60_000)), null);
  assert.deepEqual(paradaAutomatica({ inicio, fechamentoSolicitadoEm: pedido }, new Date(pedido.getTime() + 90_000)), { fim: pedido, motivo: "pagina_fechada" });
  assert.equal(paradaAutomatica({ inicio, fechamentoSolicitadoEm: null }, new Date("2026-12-11T02:59:00Z")), null);
  assert.deepEqual(paradaAutomatica({ inicio, fechamentoSolicitadoEm: null }, new Date("2026-12-11T03:05:00Z")), {
    fim: new Date("2026-12-11T02:59:59Z"),
    motivo: "fim_do_dia",
  });
});

test("horasEntre e lerAjusteDeSessao", () => {
  assert.equal(horasEntre(new Date("2026-12-10T17:00:00Z"), new Date("2026-12-10T18:30:00Z")), 1.5);
  const agora = new Date("2026-12-11T12:00:00Z");
  const ok = lerAjusteDeSessao({ inicio: "2026-12-10T17:00:00Z", fim: "2026-12-10T19:00:00Z", observacao: " corrigido " }, agora);
  assert.equal(ok.observacao, "corrigido");
  assert.throws(() => lerAjusteDeSessao({ inicio: "2026-12-10T19:00:00Z", fim: "2026-12-10T17:00:00Z" }, agora), SessaoPdiInvalida);
  assert.throws(() => lerAjusteDeSessao({ inicio: "2026-12-10T17:00:00Z", fim: "2026-12-11T13:00:00Z" }, agora), /futuro/);
  assert.throws(() => lerAjusteDeSessao({ inicio: "2026-12-10T20:00:00Z", fim: "2026-12-11T04:00:00Z" }, agora), /mesmo dia/);
  assert.throws(() => lerAjusteDeSessao({ inicio: "x", fim: "2026-12-10T19:00:00Z" }, agora), /Início inválido/);
});

test("situacaoDoPrazo", () => {
  const hoje = new Date("2026-12-10T15:00:00Z");
  assert.equal(situacaoDoPrazo({ situacao: "DONE", prazo: null }, hoje), "concluida");
  assert.equal(situacaoDoPrazo({ situacao: "IN_PROGRESS", prazo: new Date("2026-12-09T00:00:00Z") }, hoje), "atrasada");
  assert.equal(situacaoDoPrazo({ situacao: "NOT_STARTED", prazo: new Date("2026-12-10T00:00:00Z") }, hoje), "no_prazo");
  assert.equal(situacaoDoPrazo({ situacao: "IN_PROGRESS", prazo: null }, hoje), "sem_prazo");
});
