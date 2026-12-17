import axios from "axios";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { Aviso } from "../rh/blocos";
import { Skeleton } from "../ui/Skeleton";

// Peças comuns às telas de Análises Kyria › Indicadores de Chamados (16/12/2026): cabeçalho, busca e estado de carregamento.
// Backend: /analises-kyria/chamados/… (routes/analisesKyriaChamados.ts).

export const API_CHAMADOS = "/api/analises-kyria/chamados";

export function mensagemDoErro(e: unknown, padrao: string): string {
  return axios.isAxiosError(e) ? ((e.response?.data as { error?: string } | undefined)?.error ?? padrao) : padrao;
}

export function CabecalhoChamados({ titulo, children }: { titulo: string; children?: ReactNode }) {
  return (
    <header>
      <p className="mb-1 font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Análises Kyria</p>
      <h1 className="font-display text-2xl font-bold text-foreground">{titulo}</h1>
      {children && <p className="mt-1 max-w-3xl text-sm text-muted">{children}</p>}
    </header>
  );
}

/** Busca `rota` sempre que os filtros mudam; a resposta anterior fica na tela enquanto a nova não chega. */
export function useConsultaChamados<T>(rota: string, params: Record<string, unknown>, pronto: boolean) {
  const [dados, setDados] = useState<T | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const chave = JSON.stringify(params);

  useEffect(() => {
    if (!pronto) return;
    let cancelado = false;
    setCarregando(true);
    axios
      .get<T>(`${API_CHAMADOS}/${rota}`, { params })
      .then(({ data }) => {
        if (cancelado) return;
        setDados(data);
        setErro(null);
      })
      .catch((e) => !cancelado && setErro(mensagemDoErro(e, "Não foi possível carregar os indicadores")))
      .finally(() => !cancelado && setCarregando(false));
    return () => {
      cancelado = true;
    };
    // `chave` representa os params
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rota, chave, pronto]);

  return { dados, erro, carregando };
}

export function CorpoChamados({ carregando, erro, temDados, children }: { carregando: boolean; erro: string | null; temDados: boolean; children: ReactNode }) {
  return (
    <>
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {!temDados && carregando && !erro ? (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-72" />
        </div>
      ) : (
        <div className={cn("space-y-5 transition-opacity", carregando && "opacity-60")}>{children}</div>
      )}
    </>
  );
}
