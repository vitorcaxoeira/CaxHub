import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { enviarRodada, type ResultadoRodada } from "../ui/atualizacaoAutomatica/atualizacaoAutomatica";
import type { EtapaProgresso } from "../ui/ProgressoEtapas";

// Acompanhamento do "Atualizar da Senior X" do PDI: dispara em segundo plano no servidor e acompanha por polling, no molde do
// useAtualizacaoDoErp do CaxHub_Dash. `api` é a base: o Meu PDI (".../meu/atualizar", backend seniorx/pdiSyncColaborador.ts), uma pessoa da
// equipe (".../equipe/<chave>/atualizar") ou o lote da equipe (".../equipe/atualizar", seniorx/pdiSyncEquipe.ts). O painel abre quando esta
// aba dispara ou quando já há uma execução em curso (F5 no meio) e fica até a pessoa fechar. `onConcluida` é chamado UMA vez quando a
// execução acompanhada termina (sucesso, falha ou interrompida). `dispararAutomatico` é a rodada do "Atualizar automaticamente" (só no lote):
// não abre o painel, segue acompanhando com a aba oculta e só avisa falha.

const INTERVALO_MS = 1200;

export interface EtapaPdi extends EtapaProgresso {
  /** O que a etapa lê na Senior X (o selo), ou null. */
  rota: string | null;
  linhas: number | null;
}

export interface EstadoAtualizacaoPdi {
  rodando: boolean;
  iniciadoEm: string;
  terminouEm: string | null;
  etapas: EtapaPdi[];
  erro: string | null;
  parando: boolean;
}

export interface PainelAtualizacaoPdiDados {
  estado: EstadoAtualizacaoPdi;
  onParar: () => void;
  onFechar: () => void;
}

const fmtDia = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const fmtHora = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** "atualizado às 09:12" (hoje) ou "atualizado em 10/12 às 06:55", como o SincronizacaoStatus. */
export function rotuloAtualizado(iso: string | null): string {
  if (!iso) return "ainda não atualizado";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? `atualizado às ${fmtHora.format(d)}` : `atualizado em ${fmtDia.format(d)} às ${fmtHora.format(d)}`;
}

const mensagem = (err: unknown, padrao: string) => (axios.isAxiosError(err) ? (err.response?.data?.error ?? padrao) : padrao);

/** `ativo`: só consulta quando a pessoa tem vínculo com o HCM (sem ele o servidor recusa). */
export function useAtualizacaoPdi(
  api: string,
  ativo: boolean,
  onConcluida: (estado: EstadoAtualizacaoPdi, info: { automatico: boolean }) => void,
  onErro: (mensagem: string) => void
) {
  const [estado, setEstado] = useState<EstadoAtualizacaoPdi | null>(null);
  /** undefined = ainda não consultou; null = nunca atualizado. */
  const [ultimaAtualizacao, setUltimaAtualizacao] = useState<string | null | undefined>(undefined);
  const [iniciando, setIniciando] = useState(false);
  const [painelAberto, setPainelAberto] = useState(false);
  const aguardandoFim = useRef(false);
  const disparando = useRef(false);
  /** A execução acompanhada é de uma rodada automática: sem painel, e o polling segue com a aba oculta. */
  const emSilencio = useRef(false);
  /** O "atualizado às" que corresponde ao que a tela tem desenhado; undefined até a primeira consulta. */
  const naTela = useRef<string | null | undefined>(undefined);
  const aoConcluir = useRef(onConcluida);
  const aoFalhar = useRef(onErro);
  aoConcluir.current = onConcluida;
  aoFalhar.current = onErro;

  const consultar = useCallback(
    async (silenciosa = false) => {
      try {
        const { data } = await axios.get<{ estado: EstadoAtualizacaoPdi | null; ultimaAtualizacao: string | null }>(`${api}/status`);
        setEstado(data.estado);
        setUltimaAtualizacao(data.ultimaAtualizacao);
        if (naTela.current === undefined) naTela.current = data.ultimaAtualizacao;
        if (data.estado?.rodando) {
          // Já em curso (outra aba, ou F5 no meio): passa a acompanhar e abre o painel, uma vez só.
          if (!aguardandoFim.current && !disparando.current) {
            aguardandoFim.current = true;
            if (silenciosa) emSilencio.current = true;
            else setPainelAberto(true);
          }
        } else if (aguardandoFim.current && data.estado) {
          const automatico = emSilencio.current;
          aguardandoFim.current = false;
          emSilencio.current = false;
          naTela.current = data.ultimaAtualizacao; // quem conclui recarrega a tela
          aoConcluir.current(data.estado, { automatico });
        }
        return data;
      } catch {
        return null; // falha de rede momentânea: a próxima consulta do polling tenta de novo
      }
    },
    [api]
  );

  useEffect(() => {
    if (ativo) void consultar();
  }, [ativo, consultar]);

  const rodando = estado?.rodando ?? false;
  useEffect(() => {
    if (!rodando && !iniciando) return;
    const id = setInterval(() => {
      // Aba oculta não consulta, salvo na rodada automática: sem isto ela nunca veria o fim.
      if (!document.hidden || emSilencio.current) void consultar();
    }, INTERVALO_MS);
    return () => clearInterval(id);
  }, [rodando, iniciando, consultar]);

  const disparar = useCallback(async () => {
    setIniciando(true);
    disparando.current = true;
    try {
      await axios.post(api);
      aguardandoFim.current = true;
      emSilencio.current = false;
      disparando.current = false;
      setEstado(null); // o painel não mostra, nem por um instante, a execução anterior
      setPainelAberto(true);
      await consultar();
    } catch (err) {
      disparando.current = false;
      aoFalhar.current(mensagem(err, "Falha ao iniciar a atualização"));
      void consultar(); // 409: passa a mostrar a que já está rodando
    } finally {
      setIniciando(false);
    }
  }, [api, consultar]);

  const dispararAutomatico = useCallback(async (): Promise<ResultadoRodada> => {
    if (disparando.current) return { tipo: "ocupada" };
    // Antes de pedir, põe o estado em dia (a aba pode ter ficado oculta) e vê se alguém já está atualizando.
    const antes = await consultar(true);
    if (antes?.estado?.rodando) return { tipo: "ocupada" };
    disparando.current = true;
    const envio = await enviarRodada(api);
    disparando.current = false;
    if (envio.tipo === "falhou") {
      aoFalhar.current(envio.mensagem);
      return { tipo: "falhou" };
    }
    if (envio.tipo === "iniciada") {
      aguardandoFim.current = true;
      emSilencio.current = true;
      await consultar(true);
    }
    if (envio.tipo === "recente") {
      const gravada = antes?.ultimaAtualizacao ?? null;
      const dadosNovos = gravada !== null && gravada !== naTela.current;
      if (dadosNovos) naTela.current = gravada;
      return { ...envio, dadosNovos };
    }
    return envio;
  }, [api, consultar]);

  const parar = useCallback(async () => {
    try {
      await axios.post(`${api}/parar`);
    } catch (err) {
      aoFalhar.current(mensagem(err, "Não foi possível parar a atualização"));
    } finally {
      void consultar();
    }
  }, [api, consultar]);

  const fechar = useCallback(() => setPainelAberto(false), []);

  const painel: PainelAtualizacaoPdiDados | null = painelAberto && estado ? { estado, onParar: () => void parar(), onFechar: fechar } : null;
  return { ultimaAtualizacao, rodando, ocupado: rodando || iniciando, painel, disparar, dispararAutomatico };
}
