import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

// Relógio flutuante do estudo do PDI (Treinamento › Meu PDI), montado no AppShell como o VigiaFimDeJornada das atividades:
//  - consulta GET /api/treinamento/pdi/minha-sessao a cada 30 s e quando a aba volta; consultar CANCELA um aviso de fechamento pendente;
//  - no `pagehide` avisa o servidor (POST .../agendar-parada, fetch keepalive com o token): se o app não voltar em 90 s, a varredura do backend
//    (sync/pararSessoesPdi.ts) fecha a sessão no instante do aviso. F5, Voltar e outra aba aberta não param o estudo;
//  - a tela Meu PDI dispara o evento EVENTO_SESSAO_PDI depois de Start/Stop, para o relógio aparecer/sumir na hora.

export const EVENTO_SESSAO_PDI = "caxhub:sessao-pdi";
const INTERVALO_MS = 30_000;

export interface SessaoPdiAberta {
  id: number;
  acaoId: string;
  acao: string;
  objetivo: string;
  inicio: string;
  limite: string;
}

export function duracaoHhMmSs(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

export function VigiaPdi() {
  const [sessao, setSessao] = useState<SessaoPdiAberta | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const [parando, setParando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const sessaoRef = useRef<SessaoPdiAberta | null>(null);
  sessaoRef.current = sessao;

  const consultar = useCallback(async () => {
    try {
      const { data } = await axios.get<{ sessao: SessaoPdiAberta | null }>("/api/treinamento/pdi/minha-sessao");
      setSessao(data.sessao);
    } catch {
      // Vigia de fundo: falha de rede não vira erro na cara de quem está fazendo outra coisa.
    }
  }, []);

  useEffect(() => {
    consultar();
    const intervalo = setInterval(consultar, INTERVALO_MS);
    function aoVoltar(e: Event) {
      if (e.type === "pageshow" && !(e as PageTransitionEvent).persisted) return;
      if (e.type === "visibilitychange" && document.visibilityState !== "visible") return;
      consultar();
    }
    window.addEventListener("pageshow", aoVoltar);
    document.addEventListener("visibilitychange", aoVoltar);
    window.addEventListener(EVENTO_SESSAO_PDI, consultar);
    return () => {
      clearInterval(intervalo);
      window.removeEventListener("pageshow", aoVoltar);
      document.removeEventListener("visibilitychange", aoVoltar);
      window.removeEventListener(EVENTO_SESSAO_PDI, consultar);
    };
  }, [consultar]);

  useEffect(() => {
    function aoFechar() {
      const atual = sessaoRef.current;
      const token = localStorage.getItem("token");
      if (!atual || !token) return;
      fetch(`/api/treinamento/pdi/sessoes/${atual.id}/agendar-parada`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, keepalive: true }).catch(() => {});
    }
    window.addEventListener("pagehide", aoFechar);
    return () => window.removeEventListener("pagehide", aoFechar);
  }, []);

  useEffect(() => {
    if (!sessao) return;
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sessao]);

  async function parar() {
    if (!sessao) return;
    setParando(true);
    setErro(null);
    try {
      await axios.post(`/api/treinamento/pdi/sessoes/${sessao.id}/stop`, {});
      setSessao(null);
      window.dispatchEvent(new Event(EVENTO_SESSAO_PDI));
    } catch (e) {
      setErro(axios.isAxiosError(e) ? (e.response?.data as { error?: string })?.error ?? "Não foi possível parar" : "Não foi possível parar");
      consultar();
    } finally {
      setParando(false);
    }
  }

  if (!sessao) return null;
  return (
    <div role="status" aria-live="polite" className="fixed bottom-4 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-primary/40 bg-surface p-3 shadow-lg">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-[10px] font-medium uppercase tracking-widest text-primary">Estudando o PDI</p>
          <Link to="/treinamento/meu-pdi" className="block truncate text-sm font-medium text-foreground hover:underline" title={`${sessao.objetivo} › ${sessao.acao}`}>
            {sessao.acao}
          </Link>
          <p className="truncate text-[11px] text-muted">{sessao.objetivo}</p>
        </div>
        <span className="font-mono text-lg font-semibold tabular-nums text-foreground">{duracaoHhMmSs(agora - new Date(sessao.inicio).getTime())}</span>
      </div>
      {erro && <p className="mt-1 text-[12px] text-destructive">{erro}</p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted">Para sozinho às 23:59</span>
        <button
          type="button"
          onClick={parar}
          disabled={parando}
          className="rounded-md bg-primary px-3 py-1 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
        >
          {parando ? "Parando…" : "Parar"}
        </button>
      </div>
    </div>
  );
}
