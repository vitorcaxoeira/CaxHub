import axios from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { criarAgendador, enviarRodada, gravarPreferencia, lerPreferencia, MINIMO_MS, OPCOES_MINUTOS, proximaDepoisDe, type ResultadoRodada } from "./atualizacaoAutomatica";

const MINUTO = 60_000;

describe("preferência do atualizar automaticamente", () => {
  it("sem nada gravado (ou lixo) fica desligado, com 10 minutos", () => {
    for (const v of [undefined, null, 5, "10", [], [{ minutos: 1 }]]) expect(lerPreferencia(v)).toEqual({ ligado: false, minutos: 10 });
  });

  it("lê o que gravou", () => {
    expect(lerPreferencia(gravarPreferencia({ ligado: true, minutos: 30 }))).toEqual({ ligado: true, minutos: 30 });
  });

  it("nenhuma opção fica abaixo do mínimo, e intervalo menor gravado à mão volta para o padrão", () => {
    expect(Math.min(...OPCOES_MINUTOS) * MINUTO).toBe(MINIMO_MS);
    expect(lerPreferencia([{ ligado: true, minutos: 1 }]).minutos).toBe(10);
  });
});

describe("próxima rodada", () => {
  it("conta o intervalo a partir de agora", () => {
    for (const tipo of ["iniciada", "ocupada", "pulada", "falhou"] as const) expect(proximaDepoisDe({ tipo }, 15 * MINUTO, 1000)).toBe(1000 + 15 * MINUTO);
  });

  it("com 'recente', o intervalo corre de quando a outra atualização terminou", () => {
    // A outra terminou há 3 min: faltam 7 para o servidor liberar.
    const recente: ResultadoRodada = { tipo: "recente", esperaMs: 7 * MINUTO };
    expect(proximaDepoisDe(recente, 10 * MINUTO, 0)).toBe(7 * MINUTO);
    expect(proximaDepoisDe(recente, 30 * MINUTO, 0)).toBe(27 * MINUTO);
  });
});

describe("agendador (relógio de mentira)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  const montar = (resultado: () => Promise<ResultadoRodada> = async () => ({ tipo: "iniciada" })) => {
    const rodar = vi.fn(resultado);
    const agendadas: number[] = [];
    const agendador = criarAgendador({ intervaloMs: 10 * MINUTO, rodar, aoAgendar: (q) => agendadas.push(q) });
    return { rodar, agendadas, agendador };
  };

  it("não dispara ao abrir a tela nem antes do intervalo; depois dispara uma vez por intervalo", async () => {
    const { rodar, agendadas } = montar();
    expect(agendadas).toEqual([10 * MINUTO]);
    await vi.advanceTimersByTimeAsync(10 * MINUTO - 1000);
    expect(rodar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rodar).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30 * MINUTO);
    expect(rodar).toHaveBeenCalledTimes(4);
  });

  it("relógio que salta (aba oculta com timers atrasados) gera uma rodada só, sem acumular", async () => {
    const { rodar } = montar();
    vi.setSystemTime(95 * MINUTO);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(MINUTO);
    expect(rodar).toHaveBeenCalledTimes(1);
  });

  it("depois de parar (sair da tela ou desligar) não dispara mais", async () => {
    const { rodar, agendador } = montar();
    agendador.parar();
    await vi.advanceTimersByTimeAsync(60 * MINUTO);
    expect(rodar).not.toHaveBeenCalled();
  });

  it("não sobrepõe rodadas e, parado no meio de uma, não agenda a seguinte", async () => {
    let concluir: (r: ResultadoRodada) => void = () => {};
    const { rodar, agendadas, agendador } = montar(() => new Promise<ResultadoRodada>((r) => (concluir = r)));
    await vi.advanceTimersByTimeAsync(45 * MINUTO);
    expect(rodar).toHaveBeenCalledTimes(1);
    agendador.parar();
    concluir({ tipo: "iniciada" });
    await vi.advanceTimersByTimeAsync(0);
    expect(agendadas).toHaveLength(1);
  });

  it("uma atualização que termina reinicia a contagem", async () => {
    const { rodar, agendador, agendadas } = montar();
    await vi.advanceTimersByTimeAsync(8 * MINUTO);
    agendador.reiniciar();
    expect(agendadas[agendadas.length - 1]).toBe(18 * MINUTO);
    await vi.advanceTimersByTimeAsync(9 * MINUTO);
    expect(rodar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MINUTO);
    expect(rodar).toHaveBeenCalledTimes(1);
  });

  it("rodada que estoura não mata o agendamento", async () => {
    const { rodar } = montar(async () => {
      throw new Error("falha inesperada");
    });
    await vi.advanceTimersByTimeAsync(20 * MINUTO);
    expect(rodar).toHaveBeenCalledTimes(2);
  });
});

describe("envio da rodada", () => {
  afterEach(() => vi.restoreAllMocks());

  const erroHttp = (status: number, error: string) => Object.assign(new Error(error), { isAxiosError: true, response: { status, data: { error } } });

  it("vai marcado como automático, junto dos filtros da tela", async () => {
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { iniciada: true } });
    expect(await enviarRodada("/api/x/atualizar", { de: "2026-12-01" })).toEqual({ tipo: "iniciada" });
    expect(post).toHaveBeenCalledWith("/api/x/atualizar", { de: "2026-12-01", automatico: true });
  });

  it("'recente' do servidor traz o que falta", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({ data: { status: "recente", esperaMs: 4 * MINUTO } });
    expect(await enviarRodada("/api/x/atualizar")).toEqual({ tipo: "recente", esperaMs: 4 * MINUTO });
  });

  it("'pulada' (o servidor não achou o que atualizar nos filtros) não é disparo nem falha", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({ data: { status: "pulada" } });
    expect(await enviarRodada("/api/pedidos/atualizar")).toEqual({ tipo: "pulada" });
  });
  it("409 (já está atualizando) é rodada perdida, sem mensagem", async () => {
    vi.spyOn(axios, "post").mockRejectedValue(erroHttp(409, "Já existe uma sincronização em andamento"));
    expect(await enviarRodada("/api/x/atualizar")).toEqual({ tipo: "ocupada" });
  });

  it("outra falha traz a mensagem do servidor", async () => {
    vi.spyOn(axios, "post").mockRejectedValue(erroHttp(400, "Período grande demais"));
    expect(await enviarRodada("/api/x/atualizar")).toEqual({ tipo: "falhou", mensagem: "A atualização automática não iniciou: Período grande demais" });
  });
});
