import axios from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import { classeBotaoPrimario } from "../../components/gestao5s/campos";
import { EVENTO_SESSAO_PDI, type SessaoPdiAberta } from "../../components/treinamento/VigiaPdi";
import { BotaoAtualizarPdi, PainelAtualizacaoPdi } from "../../components/treinamento/AtualizacaoPdi";
import { useAtualizacaoPdi } from "../../components/treinamento/useAtualizacaoPdi";
import { GradeKpis, Kpi } from "../../components/rh/blocos";
import { useToast } from "../../components/ui/Toast";
import { Cabecalho, mensagemDe } from "./comum";
import { ABERTA, CartaoObjetivo, fmtHorasDec, TabelaSessoes, type ObjetivoPdi, type SessaoPdi } from "./pdiComum";

// Treinamento › Meu PDI: o PDI da Senior X (objetivos e ações, importados todo dia) e o Start/Stop do estudo de cada ação. O andamento (%) e a
// conclusão continuam sendo dados na Senior X; aqui só se conta o tempo. Sem PDI = sem Start (decisão do Vitor): a tela orienta pedir ao gestor.
// O relógio que acompanha em qualquer tela é o VigiaPdi (AppShell). Backend: routes/treinamentoPdi.ts.
// "Atualizar da Senior X" (11/12/2026): busca na hora só o PDI da pessoa logada, com o painel de etapas (useAtualizacaoPdi).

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

  const atualizacao = useAtualizacaoPdi(
    "/api/treinamento/pdi/meu/atualizar",
    d?.colaborador != null,
    (e) => {
      carregar();
      if (e.erro) mostrar(`A atualização do PDI falhou: ${e.erro}`, "destructive");
      else if (!e.parando) mostrar("PDI atualizado da Senior X.", "success");
    },
    (m) => mostrar(m, "destructive")
  );

  useEffect(() => {
    carregar();
    window.addEventListener(EVENTO_SESSAO_PDI, carregar);
    return () => window.removeEventListener(EVENTO_SESSAO_PDI, carregar);
  }, [carregar]);

  // Em aberto primeiro (na ordem da Senior); com "Mostrar também os concluídos", o histórico vem depois.
  const objetivos = useMemo(() => {
    const lista = d?.objetivos ?? [];
    return [...lista.filter((o) => ABERTA(o.situacao)), ...(todos ? lista.filter((o) => !ABERTA(o.situacao)) : [])];
  }, [d, todos]);
  const abertos = d?.objetivos.filter((o) => ABERTA(o.situacao)).length ?? 0;
  const acoesAbertas = d?.objetivos.filter((o) => ABERTA(o.situacao)).reduce((s, o) => s + o.acoes.filter((a) => ABERTA(a.situacao)).length, 0) ?? 0;
  const horasTotal = d?.objetivos.reduce((s, o) => s + o.horas, 0) ?? 0;
  const aberta = d?.sessaoAberta ?? null;

  // Objetivos expandidos: começam fechados; abre sozinho o que tem estudo em andamento (e o único, quando só há um).
  const [expandidos, setExpandidos] = useState<Set<string>>(new Set());
  const objetivoEstudando = useMemo(() => (aberta ? d?.objetivos.find((o) => o.acoes.some((a) => a.id === aberta.acaoId))?.id ?? null : null), [d, aberta]);
  useEffect(() => {
    const abrir = [objetivoEstudando, objetivos.length === 1 ? objetivos[0].id : null].filter((x): x is string => x != null);
    if (abrir.length) setExpandidos((s) => (abrir.every((id) => s.has(id)) ? s : new Set([...s, ...abrir])));
  }, [objetivoEstudando, objetivos]);
  const alternar = (id: string) =>
    setExpandidos((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const todosAbertos = objetivos.length > 0 && objetivos.every((o) => expandidos.has(o.id));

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
    <div>
      <Cabecalho
        titulo="Meu PDI"
        acoes={d?.colaborador && <BotaoAtualizarPdi ultimaAtualizacao={atualizacao.ultimaAtualizacao} ocupado={atualizacao.ocupado} onClick={() => void atualizacao.disparar()} />}
      >
        Seu Plano de Desenvolvimento Individual, como está na Senior X. Clique em <strong>Iniciar</strong> na ação que vai estudar e em <strong>Parar</strong> ao terminar: o tempo
        fica registrado aqui. O andamento (%) e a conclusão você atualiza na Senior X; o CaxHub busca todo dia cedo, e o <strong>Atualizar da Senior X</strong> busca
        na hora.
      </Cabecalho>

      {atualizacao.painel && <PainelAtualizacaoPdi {...atualizacao.painel} />}

      {erro && <p className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{erro}</p>}
      {!d && !erro && <p className="text-sm text-muted">Carregando…</p>}

      {d && d.aviso && <p className="mb-4 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">{d.aviso}</p>}

      {d && d.colaborador && (
        <>
          {d.objetivos.length === 0 ? (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-4 text-sm text-foreground">
              <p className="font-medium">Você ainda não tem PDI na Senior X.</p>
              <p className="mt-1 text-muted">Peça ao seu gestor para cadastrar o seu PDI (objetivos e ações de desenvolvimento). Depois de cadastrado, clique em <strong>Atualizar da Senior X</strong> (ou espere a atualização do dia seguinte) e aí você já pode registrar o tempo de estudo.</p>
            </div>
          ) : (
            <>
              <GradeKpis colunas={4}>
                <Kpi rotulo="Objetivos em aberto" valor={String(abertos)} sub={`de ${d.objetivos.length} no PDI`} />
                <Kpi rotulo="Ações em aberto" valor={String(acoesAbertas)} sub="nos objetivos em aberto" />
                <Kpi rotulo="Horas de estudo registradas" valor={fmtHorasDec(horasTotal)} sub="no Start/Stop do CaxHub" />
                {aberta ? (
                  <div className="flex flex-col justify-between gap-2 rounded-lg border border-primary bg-primary/5 p-4">
                    <div className="min-w-0">
                      <p className="text-[11.5px] font-medium text-primary">Estudando agora</p>
                      <p className="mt-1 line-clamp-2 text-sm font-medium text-foreground" title={aberta.acao}>
                        {aberta.acao}
                      </p>
                    </div>
                    <button type="button" className={`${classeBotaoPrimario} self-start`} onClick={parar} disabled={ocupado != null}>
                      Parar
                    </button>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-border p-4">
                    <p className="text-[11.5px] font-medium text-muted">Estudando agora</p>
                    <p className="mt-1 text-sm text-muted">Nada em andamento. Abra um objetivo e clique em Iniciar na ação que vai estudar.</p>
                  </div>
                )}
              </GradeKpis>

              <div className="mb-3 mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
                <h2 className="text-base font-semibold text-foreground">
                  Objetivos <span className="font-mono text-sm font-normal text-muted">({objetivos.length})</span>
                </h2>
                <div className="ml-auto flex flex-wrap items-center gap-4">
                  {objetivos.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setExpandidos(todosAbertos ? new Set() : new Set(objetivos.map((o) => o.id)))}
                      className="text-sm text-primary underline-offset-2 hover:underline"
                    >
                      {todosAbertos ? "Recolher todos" : "Expandir todos"}
                    </button>
                  )}
                  <label className="flex items-center gap-2 text-sm text-muted">
                    <input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} />
                    Mostrar também os concluídos
                  </label>
                </div>
              </div>

              <div className="space-y-3">
                {objetivos.length === 0 && <p className="text-sm text-muted">Nenhum objetivo em aberto. Marque "Mostrar também os concluídos" para ver o histórico.</p>}
                {objetivos.map((o) => (
                  <CartaoObjetivo
                    key={o.id}
                    o={o}
                    aberto={expandidos.has(o.id)}
                    onAlternar={() => alternar(o.id)}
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

              <h2 className="mb-3 mt-8 text-base font-semibold text-foreground">Últimas sessões de estudo</h2>
              <TabelaSessoes sessoes={d.sessoes} vazio="Nenhuma sessão de estudo registrada ainda." />
            </>
          )}
        </>
      )}
    </div>
  );
}
