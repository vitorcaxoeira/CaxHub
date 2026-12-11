import axios from "axios";

// "Atualizar automaticamente" das telas: a tela ABERTA repete sozinha o lote do cabeçalho. Trazido do CaxHub_Dash em 11/12/2026 (primeiro uso:
// PDIs da equipe). Aqui ficam as regras sem React: as opções, a preferência gravada, quando é a próxima rodada e o envio. Quem protege a
// origem é o servidor (o disparo vai com `automatico: true` e volta "recente" antes do intervalo mínimo; backend/src/routes/guardaAutomatico.ts).

/** Mesmo valor de INTERVALO_MINIMO_AUTOMATICO_MS no servidor. */
export const MINIMO_MS = 10 * 60_000;
export const OPCOES_MINUTOS = [10, 15, 30, 60] as const;
export const MINUTOS_PADRAO = 10;
/** De quanto em quanto o agendador olha o relógio. Aba oculta atrasa timers, por isso a conta é pelo horário e não por voltas. */
export const PASSO_MS = 5_000;

/** Campo em `preferencias_filtros` (por usuário e tela). */
export const CAMPO_PREFERENCIA = "atualizacaoAutomatica";

export interface Preferencia {
  ligado: boolean;
  minutos: number;
}

/** O gravado é uma lista de um objeto (formato que a rota dos padrões aceita). Qualquer outra coisa = desligado. */
export function lerPreferencia(valor: unknown): Preferencia {
  const p = Array.isArray(valor) ? (valor[0] as Partial<Preferencia> | undefined) : undefined;
  const minutos = OPCOES_MINUTOS.find((m) => m === p?.minutos) ?? MINUTOS_PADRAO;
  return { ligado: p?.ligado === true, minutos };
}

export const gravarPreferencia = (p: Preferencia) => [{ ligado: p.ligado, minutos: p.minutos }];

export type ResultadoRodada =
  /** O servidor começou a atualizar. */
  | { tipo: "iniciada" }
  /** Já havia uma atualização (ou recálculo) em curso: rodada perdida, sem aviso. */
  | { tipo: "ocupada" }
  /** A tela não tinha o que pedir (ex.: nenhum depósito escolhido). */
  | { tipo: "pulada" }
  | { tipo: "falhou" }
  /** A tela foi atualizada há pouco (por qualquer pessoa ou pela carga). `dadosNovos`: depois do que está desenhado aqui. */
  | { tipo: "recente"; esperaMs: number; dadosNovos?: boolean };

/** A próxima rodada, contada da última atualização: com "recente", o intervalo escolhido corre de quando a OUTRA terminou. */
export function proximaDepoisDe(resultado: ResultadoRodada, intervaloMs: number, agora: number): number {
  if (resultado.tipo === "recente") return agora + Math.max(0, resultado.esperaMs + intervaloMs - MINIMO_MS);
  return agora + intervaloMs;
}

interface OpcoesAgendador {
  intervaloMs: number;
  rodar: () => Promise<ResultadoRodada>;
  aoAgendar: (quando: number) => void;
}

/** Conta a partir de agora (abrir a tela ou ligar a opção) e vive até `parar()` (sair da tela ou desligar). */
export function criarAgendador({ intervaloMs, rodar, aoAgendar }: OpcoesAgendador) {
  let proxima = 0;
  let emCurso = false;
  let parado = false;
  const agendar = (quando: number) => {
    proxima = quando;
    aoAgendar(quando);
  };
  agendar(Date.now() + intervaloMs);
  const id = setInterval(() => {
    if (emCurso || Date.now() < proxima) return;
    emCurso = true;
    rodar()
      .catch((): ResultadoRodada => ({ tipo: "falhou" }))
      .then((resultado) => {
        emCurso = false;
        if (!parado) agendar(proximaDepoisDe(resultado, intervaloMs, Date.now()));
      });
  }, PASSO_MS);
  return {
    /** Uma atualização terminou: a contagem recomeça daqui. */
    reiniciar: () => agendar(Date.now() + intervaloMs),
    parar: () => {
      parado = true;
      clearInterval(id);
    },
  };
}

export type Envio = { tipo: "iniciada" } | { tipo: "ocupada" } | { tipo: "pulada" } | { tipo: "recente"; esperaMs: number } | { tipo: "falhou"; mensagem: string };

/** O POST do lote marcado como automático, traduzido para o resultado da rodada. */
export async function enviarRodada(url: string, corpo?: object): Promise<Envio> {
  try {
    const { data } = await axios.post(url, { ...corpo, automatico: true });
    if (data?.status === "recente") return { tipo: "recente", esperaMs: Number(data.esperaMs) || MINIMO_MS };
    // O servidor não achou o que atualizar com os filtros da tela (ex.: nenhum cliente em Listar Pedidos).
    if (data?.status === "pulada") return { tipo: "pulada" };
    return { tipo: "iniciada" };
  } catch (err) {
    const resposta = axios.isAxiosError(err) ? err.response : undefined;
    if (resposta?.status === 409) return { tipo: "ocupada" };
    return { tipo: "falhou", mensagem: `A atualização automática não iniciou: ${resposta?.data?.error ?? "sem resposta do servidor"}` };
  }
}
