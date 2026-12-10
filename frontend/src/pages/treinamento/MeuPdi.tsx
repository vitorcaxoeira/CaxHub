import axios from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import { classeBotaoPrimario } from "../../components/gestao5s/campos";
import { EVENTO_SESSAO_PDI, type SessaoPdiAberta } from "../../components/treinamento/VigiaPdi";
import { useToast } from "../../components/ui/Toast";
import { Cabecalho, fmtDataHora, mensagemDe } from "./comum";
import { ABERTA, CartaoObjetivo, fmtHorasDec, TabelaSessoes, type ObjetivoPdi, type SessaoPdi } from "./pdiComum";

// Treinamento › Meu PDI: o PDI da Senior X (objetivos e ações, importados todo dia) e o Start/Stop do estudo de cada ação. O andamento (%) e a
// conclusão continuam sendo dados na Senior X; aqui só se conta o tempo. Sem PDI = sem Start (decisão do Vitor): a tela orienta pedir ao gestor.
// O relógio que acompanha em qualquer tela é o VigiaPdi (AppShell). Backend: routes/treinamentoPdi.ts.

interface RespostaMeuPdi {
  colaborador: { chave: string; nome: string | null } | null;
  aviso: string | null;
  objetivos: ObjetivoPdi[];
  sessaoAberta: SessaoPdiAberta | null;
  sessoes: SessaoPdi[];
  sincronizadoEm: string | null;
}

export function MeuPdi() {
  const { mostrar } = useToast();
  const [d, setD] = useState<RespostaMeuPdi | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [todos, setTodos] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const carregar = useCallback(() => {
    axios
      .get<RespostaMeuPdi>("/api/treinamento/pdi/meu")
      .then((r) => setD(r.data))
      .catch((e) => setErro(mensagemDe(e, "Não foi possível carregar o seu PDI")));
  }, []);

  useEffect(() => {
    carregar();
    window.addEventListener(EVENTO_SESSAO_PDI, carregar);
    return () => window.removeEventListener(EVENTO_SESSAO_PDI, carregar);
  }, [carregar]);

  const objetivos = useMemo(() => (d?.objetivos ?? []).filter((o) => todos || ABERTA(o.situacao)), [d, todos]);
  const abertos = d?.objetivos.filter((o) => ABERTA(o.situacao)).length ?? 0;
  const horasTotal = d?.objetivos.reduce((s, o) => s + o.horas, 0) ?? 0;
  const aberta = d?.sessaoAberta ?? null;

  async function iniciar(acaoId: string) {
    setOcupado(acaoId);
    try {
      await axios.post(`/api/treinamento/pdi/acoes/${acaoId}/start`, {});
      window.dispatchEvent(new Event(EVENTO_SESSAO_PDI));
      mostrar("Estudo iniciado. O relógio fica no canto da tela; pare quando terminar.", "success");
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível iniciar"), "destructive");
    } finally {
      setOcupado(null);
    }
  }

  async function parar() {
    if (!aberta) return;
    setOcupado(aberta.acaoId);
    try {
      await axios.post(`/api/treinamento/pdi/sessoes/${aberta.id}/stop`, {});
      window.dispatchEvent(new Event(EVENTO_SESSAO_PDI));
      mostrar("Estudo encerrado e registrado.", "success");
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível parar"), "destructive");
    } finally {
      setOcupado(null);
    }
  }

  return (
    <div className="max-w-6xl">
      <Cabecalho titulo="Meu PDI">
        Seu Plano de Desenvolvimento Individual, como está na Senior X. Clique em <strong>Iniciar</strong> na ação que vai estudar e em <strong>Parar</strong> ao terminar: o tempo
        fica registrado aqui. O andamento (%) e a conclusão você atualiza na Senior X.
        {d?.sincronizadoEm && <> PDI atualizado da Senior X em {fmtDataHora(d.sincronizadoEm)}.</>}
      </Cabecalho>

      {erro && <p className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{erro}</p>}
      {!d && !erro && <p className="text-sm text-muted">Carregando…</p>}

      {d && d.aviso && <p className="mb-4 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">{d.aviso}</p>}

      {d && d.colaborador && (
        <>
          {d.objetivos.length === 0 ? (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-4 text-sm text-foreground">
              <p className="font-medium">Você ainda não tem PDI na Senior X.</p>
              <p className="mt-1 text-muted">Peça ao seu gestor para cadastrar o seu PDI (objetivos e ações de desenvolvimento). Ele aparece aqui no dia seguinte, e aí você já pode registrar o tempo de estudo.</p>
            </div>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <div className="rounded-lg border border-border bg-surface px-3 py-2">
                  <p className="text-[11px] text-muted">Objetivos em aberto</p>
                  <p className="font-mono text-xl font-semibold tabular-nums text-foreground">{abertos}</p>
                </div>
                <div className="rounded-lg border border-border bg-surface px-3 py-2">
                  <p className="text-[11px] text-muted">Horas de estudo registradas</p>
                  <p className="font-mono text-xl font-semibold tabular-nums text-foreground">{fmtHorasDec(horasTotal)}</p>
                </div>
                {aberta && (
                  <div className="flex items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-[11px] text-primary">Estudando agora</p>
                      <p className="max-w-xs truncate text-sm font-medium text-foreground">{aberta.acao}</p>
                    </div>
                    <button type="button" className={classeBotaoPrimario} onClick={parar} disabled={ocupado != null}>
                      Parar
                    </button>
                  </div>
                )}
                <label className="ml-auto flex items-center gap-2 text-sm text-muted">
                  <input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} />
                  Mostrar também os concluídos
                </label>
              </div>

              <div className="space-y-4">
                {objetivos.length === 0 && <p className="text-sm text-muted">Nenhum objetivo em aberto. Marque "Mostrar também os concluídos" para ver o histórico.</p>}
                {objetivos.map((o) => (
                  <CartaoObjetivo
                    key={o.id}
                    o={o}
                    destaque={aberta?.acaoId ?? null}
                    acaoExtra={(a) =>
                      aberta?.acaoId === a.id ? (
                        <button type="button" className={classeBotaoPrimario} onClick={parar} disabled={ocupado != null}>
                          Parar
                        </button>
                      ) : ABERTA(a.situacao) && ABERTA(o.situacao) ? (
                        <button
                          type="button"
                          className="rounded-md border border-primary/50 px-3 py-1 text-sm font-medium text-primary transition hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-40"
                          onClick={() => iniciar(a.id)}
                          disabled={ocupado != null || aberta != null}
                          title={aberta ? "Pare o estudo em andamento antes" : "Começar a contar o tempo de estudo desta ação"}
                        >
                          {ocupado === a.id ? "Iniciando…" : "Iniciar"}
                        </button>
                      ) : null
                    }
                  />
                ))}
              </div>

              <h2 className="mb-2 mt-6 text-base font-semibold text-foreground">Últimas sessões de estudo</h2>
              <TabelaSessoes sessoes={d.sessoes} vazio="Nenhuma sessão de estudo registrada ainda." />
            </>
          )}
        </>
      )}
    </div>
  );
}
