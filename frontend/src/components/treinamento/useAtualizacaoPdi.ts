import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EtapaProgresso } from "../ui/ProgressoEtapas";

// Acompanhamento do "Atualizar da Senior X" do Meu PDI (o próprio PDI da pessoa logada): dispara em segundo plano no servidor
// (backend/src/seniorx/pdiSyncColaborador.ts) e acompanha por polling, no molde do useAtualizacaoDoErp do CaxHub_Dash, sem o "Atualizar
// automaticamente" (botão de um registro só). O painel abre quando esta aba dispara ou quando já há uma execução em curso (F5 no meio) e fica
// até a pessoa fechar. `onConcluida` é chamado UMA vez quando a execução acompanhada termina (sucesso, falha ou interrompida).

const API = "/api/treinamento/pdi/meu/atualizar";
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
export function useAtualizacaoPdi(ativo: boolean, onConcluida: (estado: EstadoAtualizacaoPdi) => void, onErro: (mensagem: string) => void) {
  const [estado, setEstado] = useState<EstadoAtualizacaoPdi | null>(null);
  /** undefined = ainda não consultou; null = nunca atualizado. */
  const [ultimaAtualizacao, setUltimaAtualizacao] = useState<string | null | undefined>(undefined);
  const [iniciando, setIniciando] = useState(false);
  const [painelAberto, setPainelAberto] = useState(false);
  const aguardandoFim = useRef(false);
  const aoConcluir = useRef(onConcluida);
  const aoFalhar = useRef(onErro);
  aoConcluir.current = onConcluida;
  aoFalhar.current = onErro;

  const consultar = useCallback(async () => {
    try {
      const { data } = await axios.get<{ estado: EstadoAtualizacaoPdi | null; ultimaAtualizacao: string | null }>(`${API}/status`);
      setEstado(data.estado);
      setUltimaAtualizacao(data.ultimaAtualizacao);
      if (data.estado?.rodando) {
        // Já em curso (outra aba, ou F5 no meio): passa a acompanhar e abre o painel, uma vez só.
        if (!aguardandoFim.current) {
          aguardandoFim.current = true;
          setPainelAberto(true);
        }
      } else if (aguardandoFim.current && data.estado) {
        aguardandoFim.current = false;
        aoConcluir.current(data.estado);
      }
    } catch {
      // falha de rede momentânea: a próxima consulta do polling tenta de novo
    }
  }, []);

  useEffect(() => {
    if (ativo) void consultar();
  }, [ativo, consultar]);

  const rodando = estado?.rodando ?? false;
  useEffect(() => {
    if (!rodando && !iniciando) return;
    const id = setInterval(() => {
      if (!document.hidden) void consultar();
    }, INTERVALO_MS);
    return () => clearInterval(id);
  }, [rodando, iniciando, consultar]);

  const disparar = useCallback(async () => {
    setIniciando(true);
    try {
      await axios.post(API);
      aguardandoFim.current = true;
      setEstado(null); // o painel não mostra, nem por um instante, a execução anterior
      setPainelAberto(true);
      await consultar();
    } catch (err) {
      aoFalhar.current(mensagem(err, "Falha ao iniciar a atualização"));
      void consultar(); // 409: passa a mostrar a que já está rodando
    } finally {
      setIniciando(false);
    }
  }, [consultar]);

  const parar = useCallback(async () => {
    try {
      await axios.post(`${API}/parar`);
    } catch (err) {
      aoFalhar.current(mensagem(err, "Não foi possível parar a atualização"));
    } finally {
      void consultar();
    }
  }, [consultar]);

  const fechar = useCallback(() => setPainelAberto(false), []);

  const painel: PainelAtualizacaoPdiDados | null = painelAberto && estado ? { estado, onParar: () => void parar(), onFechar: fechar } : null;
  return { ultimaAtualizacao, ocupado: rodando || iniciando, painel, disparar };
}
