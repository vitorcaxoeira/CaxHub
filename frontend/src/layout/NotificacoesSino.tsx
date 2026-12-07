import axios from "axios";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

interface Notificacao {
  id: number;
  tipo: string;
  mensagem: string;
  lida: boolean;
  criadoEm: string;
  solicitacaoViagemId?: number | null;
  atividadeId?: number | null;
}

// Para onde o clique leva. Roteia por `tipo` (e não por uma URL gravada no banco) pra que
// notificações antigas também naveguem. Os pedidos de aprovação vão pra aba certa de
// Aprovações com a linha da atividade destacada; o que é só da atividade abre o painel dela.
function destinoDaNotificacao(n: Notificacao): string | null {
  if (n.solicitacaoViagemId) return `/solicitacoes/${n.solicitacaoViagemId}`;

  const aprovacoes = (aba: string, status: string) => {
    const params = new URLSearchParams({ aba, status });
    if (n.atividadeId) params.set("atividade", String(n.atividadeId));
    return `/projetos/aprovacoes?${params}`;
  };

  switch (n.tipo) {
    case "excedente_solicitado":
      return aprovacoes("excedentes", "pendente");
    case "excedente_decidido":
      return aprovacoes("excedentes", "");
    case "apontamento_solicitado":
      return aprovacoes("apontamentos", "pendente");
    // Aprovado, o consultor ainda precisa confirmar em Meus Apontamentos — é lá que ele age.
    case "apontamento_decidido":
      return "/projetos/apontamentos";
    case "ajuste_solicitado":
      return aprovacoes("ajustes", "pendente");
    case "ajuste_decidido":
      return aprovacoes("ajustes", "");
    case "config_proposta_solicitada":
      return aprovacoes("config-proposta", "pendente");
    case "config_proposta_decidida":
      return aprovacoes("config-proposta", "");
    // Plano de ação do Painel de Eficiência: o responsável (consultor) vai pra "Minhas ações"; o gestor que criou, pra aba do painel.
    case "acao_eficiencia_atribuida":
    case "acao_eficiencia_vencida":
      return "/projetos/minhas-acoes";
    case "acao_eficiencia_vencida_gestor":
      return "/projetos/eficiencia?aba=acoes&filtro=atrasadas";
    // Plano de Evolução: ciclo publicado e resultado devolvido levam o consultor ao Meu plano.
    case "plano_ciclo_publicado":
    case "plano_resultado_disponivel":
      return "/projetos/meu-plano";
    // Prazo de resposta da contestação (10 dias): chega a quem administra o Plano e leva à Apuração.
    case "plano_contestacao_prazo":
    case "plano_contestacao_vencida":
      return "/projetos/plano-evolucao?aba=apuracao";
  }

  // atividade_movida, novo_comentario, horas_excedentes e qualquer tipo futuro com atividade.
  if (n.atividadeId) return `/projetos/atividades?atividade=${n.atividadeId}`;
  return null;
}

const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

// Sem WebSocket ainda — atualiza por polling. 45s é suficiente pra uma notificação
// in-app não crítica (nada aqui depende de tempo real).
const INTERVALO_POLLING_MS = 45000;

export function NotificacoesSino() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [notificacoes, setNotificacoes] = useState<Notificacao[]>([]);
  const [naoLidas, setNaoLidas] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  function carregar() {
    axios.get("/api/notificacoes").then(({ data }) => {
      setNotificacoes(data.notificacoes);
      setNaoLidas(data.naoLidas);
    });
  }

  useEffect(() => {
    carregar();
    const intervalo = setInterval(carregar, INTERVALO_POLLING_MS);
    return () => clearInterval(intervalo);
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  async function marcarLida(id: number) {
    await axios.patch(`/api/notificacoes/${id}/lida`);
    carregar();
  }

  async function marcarTodasLidas() {
    await axios.patch("/api/notificacoes/marcar-todas-lidas");
    carregar();
  }

  return (
    <div className="relative" ref={containerRef}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Notificações"
        className="relative flex items-center justify-center rounded-md border border-border p-2 text-muted transition hover:bg-surface-2 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {naoLidas > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 font-mono text-[9.5px] font-semibold text-destructive-foreground">
            {naoLidas > 9 ? "9+" : naoLidas}
          </span>
        )}
      </button>

      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-2 w-80 rounded-md border border-border bg-surface shadow-lg">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <p className="text-sm font-medium text-foreground">Notificações</p>
            {naoLidas > 0 && (
              <button onClick={marcarTodasLidas} className="text-[11px] text-primary hover:underline">
                Marcar todas como lidas
              </button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto">
            {notificacoes.map((n) => (
              <button
                key={n.id}
                onClick={() => {
                  if (!n.lida) marcarLida(n.id);
                  const destino = destinoDaNotificacao(n);
                  if (destino) {
                    setOpen(false);
                    navigate(destino);
                  }
                }}
                className={`block w-full border-b border-border/60 px-3 py-2 text-left text-sm transition hover:bg-surface-2 ${
                  n.lida ? "text-muted" : "text-foreground"
                }`}
              >
                <div className="flex items-start gap-2">
                  {!n.lida && <span className="mt-1.5 h-1.5 w-1.5 flex-none rounded-full bg-primary" />}
                  <span className={n.lida ? "" : "flex-1"}>{n.mensagem}</span>
                </div>
                <p className="mt-1 text-[10.5px] text-muted">{dateTimeFormatter.format(new Date(n.criadoEm))}</p>
              </button>
            ))}
            {notificacoes.length === 0 && <p className="px-3 py-6 text-center text-[12.5px] text-muted">Sem notificações.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
