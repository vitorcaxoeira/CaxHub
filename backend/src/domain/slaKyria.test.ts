import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { abertura, mesesEfetivos, type Chamado, type FiltrosChamados } from "./chamadosKyria";
import { calcularSla, horasUteisEntre, regraVigente, resumirHistorico, type CatalogoStatus, type HistoricoChamado, type RegraSla } from "./slaKyria";

const EXPEDIENTE = [
  { de: "08:00", ate: "12:00" },
  { de: "13:30", ate: "18:00" },
];
const br = (s: string) => new Date(`${s}:00-03:00`);
const SEM_FERIADO = new Set<string>();

const catalogo: CatalogoStatus = new Map([
  ["Novo", { chave: "new", categoria: "triage" }],
  ["Aguardando atendimento", { chave: "aguardando-analise", categoria: "queue" }],
  ["Em atendimento", { chave: "em-analise", categoria: "execution" }],
  ["Aguardando retorno", { chave: "aguardando-validacao", categoria: "awaiting_return" }],
  ["Resolvido", { chave: "fechado", categoria: "done" }],
]);

const regra: RegraSla = {
  vigenciaInicio: "2026-07-01",
  vigenciaFim: null,
  expediente: EXPEDIENTE,
  percentualRisco: 80,
  prazos: { urgent: { solucao: 14, inicio: 8 }, high: { solucao: 16, inicio: 16 }, medium: { solucao: 24, inicio: 24 }, low: { solucao: 32, inicio: 32 } },
  naturezas: { requisicao: "inicio" },
  statusPausa: new Set(["aguardando-validacao"]),
};

function chamado(parcial: Partial<Chamado> = {}): Chamado {
  return {
    id: "1",
    codigo: "ERP-1",
    titulo: "t",
    time: "SUPORTE ERP",
    situacao: "Resolvido",
    categoria: "done",
    prioridade: "urgent",
    cliente: "C",
    responsavel: "R",
    modulo: "Mercado",
    processo: "Vendas",
    servico: "Erro",
    naturezaValor: "erro",
    abertoEm: br("2026-10-05T08:00"), // segunda-feira
    fechadoEm: null,
    abertoDia: "2026-10-05",
    fechadoDia: null,
    cancelado: false,
    emAberto: false,
    ...parcial,
  };
}

const historico = (status: [string, string, string][]): HistoricoChamado => ({ nativo: true, status: status.map(([em, de, para]) => ({ em: br(em), de, para })) });
const horas = (de: string, ate: string, feriados = SEM_FERIADO) => horasUteisEntre(br(de), br(ate), EXPEDIENTE, feriados);

describe("horasUteisEntre", () => {
  it("desconta o almoço", () => assert.equal(horas("2026-10-05T11:00", "2026-10-05T14:30"), 2));
  it("não conta fim de semana (sexta 17h até segunda 9h = 2h)", () => assert.equal(horas("2026-10-09T17:00", "2026-10-12T09:00"), 2));
  it("não conta feriado", () => assert.equal(horas("2026-10-09T17:00", "2026-10-13T09:00", new Set(["2026-10-12"])), 2));
  it("intervalo invertido vale zero", () => assert.equal(horas("2026-10-06T10:00", "2026-10-05T10:00"), 0));
});

describe("calcularSla", () => {
  const agora = br("2026-10-20T18:00");

  it("desconta o tempo aguardando o cliente", () => {
    const c = chamado({ fechadoEm: br("2026-10-06T17:00"), fechadoDia: "2026-10-06" });
    const h = historico([
      ["2026-10-05T09:00", "Novo", "Em atendimento"],
      ["2026-10-05T10:00", "Em atendimento", "Aguardando retorno"],
      ["2026-10-06T10:00", "Aguardando retorno", "Em atendimento"],
      ["2026-10-06T17:00", "Em atendimento", "Resolvido"],
    ]);
    // brutas: 8,5 (seg) + 7,5 (ter) = 16; pausa de seg 10h a ter 10h = 8,5
    const s = calcularSla(c, h, regra, catalogo, SEM_FERIADO, agora);
    assert.deepEqual(
      [s.tipo, s.prazoHoras, s.horasUteis, s.pausaHoras, s.status, s.concluido, s.posicionamentoNoPrazo],
      ["Solução", 14, 7.5, 8.5, "No prazo", true, true]
    );
  });

  it("Requisição mede o início do atendimento", () => {
    const c = chamado({ naturezaValor: "requisicao", situacao: "Em atendimento", categoria: "execution", emAberto: true });
    const s = calcularSla(c, historico([["2026-10-06T09:00", "Novo", "Em atendimento"]]), regra, catalogo, SEM_FERIADO, agora);
    assert.deepEqual([s.tipo, s.prazoHoras, s.horasUteis, s.status, s.posicionamentoNoPrazo], ["Início do atendimento", 8, 9.5, "Fora do prazo", false]);
  });

  it("em aberto: no prazo, em risco aos 80% e estourado", () => {
    const c = chamado({ situacao: "Aguardando atendimento", categoria: "queue", emAberto: true });
    const status = (ate: string) => calcularSla(c, historico([]), regra, catalogo, SEM_FERIADO, br(ate)).status;
    assert.equal(status("2026-10-05T12:00"), "Em aberto — no prazo");
    assert.equal(status("2026-10-06T12:00"), "Em aberto — em risco"); // 12,5h de 14h
    assert.equal(status("2026-10-07T12:00"), "Em aberto — estourado");
  });

  it("posicionamento só é avaliado depois do atendimento, mesmo com o prazo vencido", () => {
    const c = chamado({ situacao: "Aguardando atendimento", categoria: "queue", emAberto: true });
    assert.equal(calcularSla(c, historico([]), regra, catalogo, SEM_FERIADO, agora).posicionamentoNoPrazo, null);
  });

  it("cancelado não é julgado", () => {
    const c = chamado({ cancelado: true, fechadoEm: br("2026-10-05T09:00") });
    assert.equal(calcularSla(c, historico([]), regra, catalogo, SEM_FERIADO, agora).status, "Cancelado");
  });
});

describe("histórico e regra", () => {
  it("reaberto e horas corridas até o atendimento", () => {
    const h = historico([
      ["2026-10-05T10:00", "Novo", "Em atendimento"],
      ["2026-10-05T11:00", "Em atendimento", "Resolvido"],
      ["2026-10-07T11:00", "Resolvido", "Em atendimento"],
    ]);
    assert.deepEqual(resumirHistorico(br("2026-10-05T08:00"), h, catalogo), { horasAteAtendimento: 2, reaberto: true });
  });

  it("vale a regra vigente na abertura", () => {
    const nova = { ...regra, vigenciaInicio: "2026-11-01" };
    const antiga = { ...regra, vigenciaFim: "2026-10-31" };
    assert.equal(regraVigente([antiga, nova], "2026-10-05"), antiga);
    assert.equal(regraVigente([antiga, nova], "2026-11-05"), nova);
    assert.equal(regraVigente([antiga], "2026-06-01"), null);
  });
});

describe("abertura (BI)", () => {
  const filtros: FiltrosChamados = { ano: 2026, meses: [], situacao: [], time: [], modulo: [], processo: [], servico: [], cliente: [], responsavel: [], prioridade: [] };

  it("ano corrente sem meses escolhidos vai até o mês de hoje", () => {
    assert.deepEqual(mesesEfetivos(filtros, "2026-03-10"), [1, 2, 3]);
    assert.equal(mesesEfetivos({ ano: 2025, meses: [] }, "2026-03-10").length, 12);
  });

  it("compara os mesmos meses do ano anterior e acumula", () => {
    const em = (id: string, abertoDia: string) => chamado({ id, abertoDia });
    const r = abertura([em("a", "2026-01-10"), em("b", "2026-02-10"), em("c", "2025-01-10"), em("d", "2025-07-10")], filtros, "2026-03-10");
    assert.deepEqual([r.kpis.atual, r.kpis.anterior, r.kpis.variacao], [2, 1, 100]);
    assert.deepEqual(
      r.porMes.map((m) => [m.atual, m.anterior, m.acumAtual, m.acumAnterior]),
      [
        [1, 1, 1, 1],
        [1, 0, 2, 1],
        [0, 0, 2, 1],
      ]
    );
  });
});
