// Motor das atualizações com PAINEL DE ETAPAS (Parar/Fechar), trazido do CaxHub_Dash (sync/atualizacaoParcial.ts) em 11/12/2026, a pedido do
// Vitor, para o "Atualizar da Senior X" do Meu PDI. No Dash cada etapa é um job que grava no SyncLog; aqui a etapa é uma função que devolve o
// próprio resultado (detalhe e linhas), então não há leitura de log. A tela acompanha por polling o estado em memória (processo único) e desenha
// com components/ui/ProgressoEtapas. Regras: Parar vale ENTRE etapas (a etapa em curso termina); falha numa etapa pula as seguintes; parar não é
// falha (encerra sem erro, "Interrompida a pedido").

export type StatusEtapa = "pendente" | "rodando" | "ok" | "erro" | "pulada";

export interface EtapaAtualizacao {
  jobName: string;
  rotulo: string;
  status: StatusEtapa;
  detalhe: string | null;
  /** O que a etapa lê na origem (o selo do painel), ou null. */
  rota: string | null;
  /** Duração; null enquanto não terminou ou quando foi pulada. */
  ms: number | null;
  /** Linhas lidas/gravadas pela etapa, quando ela conta. */
  linhas: number | null;
}

export interface EstadoAtualizacaoBase {
  rodando: boolean;
  iniciadoEm: string;
  terminouEm: string | null;
  etapas: EtapaAtualizacao[];
  /** Primeira falha, em uma frase; null = tudo certo (ou ainda rodando). */
  erro: string | null;
  /** Pedido de parar recebido: a etapa em curso termina e as seguintes são puladas. */
  parando: boolean;
}

export const MOTIVO_INTERROMPIDA = "Interrompida a pedido";

export const novaEtapa = (jobName: string, rotulo: string, rota: string | null = null): EtapaAtualizacao => ({
  jobName,
  rotulo,
  status: "pendente",
  detalhe: null,
  rota,
  ms: null,
  linhas: null,
});

export function novoEstado<E extends EstadoAtualizacaoBase>(etapas: EtapaAtualizacao[], extra: Omit<E, keyof EstadoAtualizacaoBase>, agora: Date = new Date()): E {
  return { rodando: true, iniciadoEm: agora.toISOString(), terminouEm: null, etapas, erro: null, parando: false, ...extra } as E;
}

export function pularEtapa(e: EtapaAtualizacao, motivo: string): void {
  e.status = "pulada";
  e.detalhe = motivo;
}

/**
 * Roda uma etapa: com o Parar já pedido ela nem começa (pulada). `rodar` devolve o detalhe (e as linhas) do que fez; exceção vira etapa com erro.
 * Devolve true se terminou bem.
 */
export async function rodarEtapa(
  estado: EstadoAtualizacaoBase,
  e: EtapaAtualizacao,
  rodar: () => Promise<{ detalhe: string; linhas?: number | null }>,
  relogio: () => number = Date.now
): Promise<boolean> {
  if (estado.parando) {
    pularEtapa(e, MOTIVO_INTERROMPIDA);
    return false;
  }
  e.status = "rodando";
  const inicio = relogio();
  try {
    const r = await rodar();
    e.status = "ok";
    e.detalhe = r.detalhe.slice(0, 300);
    e.linhas = r.linhas ?? null;
    return true;
  } catch (erro) {
    e.status = "erro";
    e.detalhe = (erro instanceof Error ? erro.message : String(erro)).slice(0, 300);
    return false;
  } finally {
    e.ms = relogio() - inicio;
  }
}

/** O "Parar": só vale enquanto roda. Devolve se havia o que parar. */
export function pararAtualizacao(estado: EstadoAtualizacaoBase | null | undefined): boolean {
  if (!estado?.rodando) return false;
  estado.parando = true;
  return true;
}

/** Marca o erro do estado e pula o resto. Pulada porque a pessoa mandou parar não é falha: encerra sem erro. */
export function falharEtapa(estado: EstadoAtualizacaoBase, e: EtapaAtualizacao): void {
  const interrompida = estado.parando && e.status === "pulada";
  if (!interrompida) estado.erro = `${e.rotulo}: ${e.detalhe ?? "falhou"}`;
  const motivo = interrompida ? MOTIVO_INTERROMPIDA : "Não executada: uma etapa anterior falhou.";
  for (const outra of estado.etapas) if (outra.status === "pendente") pularEtapa(outra, motivo);
}

/** Roda as etapas em ordem; a primeira que não termina bem (falha ou Parar) encerra as demais. */
export async function rodarEtapas(estado: EstadoAtualizacaoBase, passos: { etapa: EtapaAtualizacao; rodar: () => Promise<{ detalhe: string; linhas?: number | null }> }[]): Promise<void> {
  for (const p of passos) {
    if (!(await rodarEtapa(estado, p.etapa, p.rodar))) {
      falharEtapa(estado, p.etapa);
      return;
    }
  }
}

// --- "Atualizar automaticamente" (trazido do Dash com o painel, 11/12/2026): a tela aberta repete o lote; o servidor protege a origem ---

/** Mesmo valor de MINIMO_MS na tela (components/ui/atualizacaoAutomatica). */
export const INTERVALO_MINIMO_AUTOMATICO_MS = 10 * 60 * 1000;

/** Fim do último lote de cada chave neste processo, com ou sem sucesso: com a origem fora, cada tela aberta não vira uma nova tentativa. */
const fimDoUltimoLote = new Map<string, number>();

export function registrarFimDoLote(chaveLote: string, estado: EstadoAtualizacaoBase): void {
  fimDoUltimoLote.set(chaveLote, estado.terminouEm ? Date.parse(estado.terminouEm) : Date.now());
}

/** Quanto falta (ms) para a chave aceitar outra rodada automática; 0 = liberada. Vale o que terminou por último. */
export async function esperaDoAutomatico(chaveLote: string, ultimaAtualizacao: () => Promise<string | null>, agora: () => number = Date.now): Promise<number> {
  const gravada = await ultimaAtualizacao();
  const ultima = Math.max(gravada ? Date.parse(gravada) : 0, fimDoUltimoLote.get(chaveLote) ?? 0);
  return Math.max(0, ultima + INTERVALO_MINIMO_AUTOMATICO_MS - agora());
}

/** Dispara `executar` em segundo plano. Falha inesperada vira `estado.erro`; ao fim fecha o estado e chama `aoTerminar`. */
export function executarEmSegundoPlano(estado: EstadoAtualizacaoBase, rotulo: string, executar: () => Promise<void>, aoTerminar: () => void = () => {}): void {
  executar()
    .catch((erro) => {
      estado.erro = erro instanceof Error ? erro.message : String(erro);
      console.error(`[${rotulo}] falhou:`, estado.erro);
    })
    .finally(() => {
      estado.rodando = false;
      estado.terminouEm = new Date().toISOString();
      aoTerminar();
    });
}
