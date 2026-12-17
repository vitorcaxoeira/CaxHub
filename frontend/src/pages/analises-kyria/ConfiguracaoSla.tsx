import axios from "axios";
import { useCallback, useEffect, useState } from "react";
import { API_CHAMADOS, CabecalhoChamados, CorpoChamados, mensagemDoErro } from "../../components/analisesKyria/comum";
import { classeBotaoPerigo, classeBotaoPrimario, classeBotaoSecundario, classeCampo, classeRotulo } from "../../components/gestao5s/campos";
import { Aviso, Painel, Tabela, VazioRh } from "../../components/rh/blocos";
import { fmtData } from "../../components/rh/formato";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";

// Análises Kyria › Configuração de SLA (16/12/2026): prazos, expediente, o que cada serviço mede e os status que param o relógio, por vigência,
// mais os feriados além dos nacionais. Só admin e administrativo (o backend barra os demais). Backend: /analises-kyria/chamados/sla-config.

type Prioridade = "urgent" | "high" | "medium" | "low";
const PRIORIDADES: { valor: Prioridade; rotulo: string }[] = [
  { valor: "urgent", rotulo: "Urgente" },
  { valor: "high", rotulo: "Alta" },
  { valor: "medium", rotulo: "Média" },
  { valor: "low", rotulo: "Baixa" },
];

interface Regra {
  id: number;
  vigenciaInicio: string;
  vigenciaFim: string | null;
  expediente: { de: string; ate: string }[];
  percentualRisco: number;
  observacao: string | null;
  prazos: { prioridade: Prioridade; solucaoHoras: number; inicioHoras: number }[];
  naturezas: { natureza: string; mede: "solucao" | "inicio" }[];
  pausas: string[];
}

interface Config {
  regras: Regra[];
  feriados: { data: string; descricao: string }[];
  feriadosNacionais: { data: string; descricao: string }[];
  status: { chave: string; nome: string; categoria: string }[];
  naturezas: { valor: string; rotulo: string }[];
}

const URL_CONFIG = `${API_CHAMADOS}/sla-config`;

export function ConfiguracaoSla() {
  const { mostrar } = useToast();
  const [config, setConfig] = useState<Config | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [editando, setEditando] = useState<Regra | "nova" | null>(null);
  const [data, setData] = useState("");
  const [descricao, setDescricao] = useState("");

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const r = await axios.get<Config>(URL_CONFIG);
      setConfig(r.data);
      setErro(null);
    } catch (e) {
      setErro(mensagemDoErro(e, "Não foi possível carregar a configuração de SLA"));
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function acao(chamada: () => Promise<unknown>, sucesso: string) {
    try {
      await chamada();
      mostrar(sucesso, "success");
      await carregar();
      return true;
    } catch (e) {
      mostrar(mensagemDoErro(e, "Não foi possível concluir a ação"), "destructive");
      return false;
    }
  }

  const nomeStatus = (chave: string) => config?.status.find((s) => s.chave === chave)?.nome ?? chave;
  const nomeNatureza = (valor: string) => config?.naturezas.find((n) => n.valor === valor)?.rotulo ?? valor;

  return (
    <div className="space-y-5">
      <CabecalhoChamados titulo="Configuração de SLA">
        Vale a regra vigente na data de abertura do chamado. Para mudar um prazo sem reescrever o passado, encerre a vigência atual e crie uma nova.
      </CabecalhoChamados>

      <CorpoChamados carregando={carregando} erro={erro} temDados={!!config}>
        {config && (
          <>
            <div>
              <button type="button" onClick={() => setEditando("nova")} className={classeBotaoPrimario}>
                + Nova regra
              </button>
            </div>

            {config.regras.length === 0 && <VazioRh>Sem regra cadastrada: os chamados ficam fora do SLA.</VazioRh>}
            {config.regras.map((r) => (
              <Painel
                key={r.id}
                titulo={`${fmtData(r.vigenciaInicio)} ${r.vigenciaFim ? `a ${fmtData(r.vigenciaFim)}` : "em diante"}`}
                descricao={`Expediente de segunda a sexta: ${r.expediente.map((b) => `${b.de} às ${b.ate}`).join(" e ")} · Em risco a partir de ${r.percentualRisco}% do prazo${r.observacao ? ` · ${r.observacao}` : ""}`}
                acao={
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setEditando(r)} className={classeBotaoSecundario}>
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => window.confirm("Excluir esta regra de SLA?") && void acao(() => axios.delete(`${URL_CONFIG}/regras/${r.id}`), "Regra excluída.")}
                      className={classeBotaoPerigo}
                    >
                      Excluir
                    </button>
                  </div>
                }
              >
                <Tabela
                  linhas={PRIORIDADES.map((p) => ({ rotulo: p.rotulo, prazo: r.prazos.find((x) => x.prioridade === p.valor) }))}
                  colunas={[
                    { titulo: "Prioridade", render: (l) => l.rotulo },
                    { titulo: "Solução (horas úteis)", alinhar: "dir", render: (l) => l.prazo?.solucaoHoras ?? "—" },
                    { titulo: "Início do atendimento (horas úteis)", alinhar: "dir", render: (l) => l.prazo?.inicioHoras ?? "—" },
                  ]}
                />
                <dl className="mt-3 space-y-1 text-[12.5px]">
                  <div className="flex flex-wrap gap-x-1.5">
                    <dt className="text-muted">Medem o início do atendimento:</dt>
                    <dd className="text-foreground">{r.naturezas.filter((n) => n.mede === "inicio").map((n) => nomeNatureza(n.natureza)).join(", ") || "nenhum"} (os demais medem a solução)</dd>
                  </div>
                  <div className="flex flex-wrap gap-x-1.5">
                    <dt className="text-muted">Param o relógio:</dt>
                    <dd className="text-foreground">{r.pausas.map(nomeStatus).join(", ") || "nenhum status"}</dd>
                  </div>
                </dl>
              </Painel>
            ))}

            <Painel titulo="Feriados extras" descricao="Feriados municipais, pontos facultativos e recessos. Os nacionais já são considerados.">
              <form
                className="mb-3 flex flex-wrap items-end gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await acao(() => axios.post(`${URL_CONFIG}/feriados`, { data, descricao }), "Feriado incluído.")) {
                    setData("");
                    setDescricao("");
                  }
                }}
              >
                <div>
                  <label className={classeRotulo} htmlFor="feriado-data">
                    Data
                  </label>
                  <input id="feriado-data" type="date" required className={classeCampo} value={data} onChange={(e) => setData(e.target.value)} />
                </div>
                <div className="min-w-[14rem] flex-1">
                  <label className={classeRotulo} htmlFor="feriado-desc">
                    Descrição
                  </label>
                  <input id="feriado-desc" required maxLength={120} className={classeCampo} value={descricao} onChange={(e) => setDescricao(e.target.value)} />
                </div>
                <button type="submit" className={classeBotaoSecundario}>
                  Incluir
                </button>
              </form>
              <Tabela
                vazio="Nenhum feriado extra."
                linhas={config.feriados}
                colunas={[
                  { titulo: "Data", render: (l) => fmtData(l.data) },
                  { titulo: "Descrição", render: (l) => l.descricao },
                  {
                    titulo: "",
                    alinhar: "dir",
                    render: (l) => (
                      <button
                        type="button"
                        onClick={() => window.confirm(`Excluir o feriado de ${fmtData(l.data)}?`) && void acao(() => axios.delete(`${URL_CONFIG}/feriados/${l.data}`), "Feriado excluído.")}
                        className="text-xs text-destructive hover:underline"
                      >
                        Excluir
                      </button>
                    ),
                  },
                ]}
              />
              <p className="mt-3 text-[12px] text-muted">
                Nacionais do ano: {config.feriadosNacionais.map((f) => `${fmtData(f.data).slice(0, 5)} ${f.descricao}`).join(" · ")}
              </p>
            </Painel>
          </>
        )}
      </CorpoChamados>

      {config && editando && (
        <ModalRegra
          config={config}
          regra={editando === "nova" ? null : editando}
          onFechar={() => setEditando(null)}
          onSalvo={async () => {
            setEditando(null);
            mostrar("Regra salva.", "success");
            await carregar();
          }}
        />
      )}
    </div>
  );
}

/** Regra nova nasce com os valores da mais recente (só a vigência fica em branco). */
function ModalRegra({ config, regra, onFechar, onSalvo }: { config: Config; regra: Regra | null; onFechar: () => void; onSalvo: () => void }) {
  const base = regra ?? config.regras[0] ?? null;
  const [inicio, setInicio] = useState(regra?.vigenciaInicio ?? "");
  const [fim, setFim] = useState(regra?.vigenciaFim ?? "");
  const [expediente, setExpediente] = useState(
    base?.expediente ?? [
      { de: "08:00", ate: "12:00" },
      { de: "13:30", ate: "18:00" },
    ],
  );
  const [risco, setRisco] = useState(String(base?.percentualRisco ?? 80));
  const [observacao, setObservacao] = useState(regra?.observacao ?? "");
  const [prazos, setPrazos] = useState(() =>
    Object.fromEntries(
      PRIORIDADES.map((p) => {
        const atual = base?.prazos.find((x) => x.prioridade === p.valor);
        return [p.valor, { solucao: String(atual?.solucaoHoras ?? ""), inicio: String(atual?.inicioHoras ?? "") }];
      }),
    ),
  );
  const [medemInicio, setMedemInicio] = useState(() => new Set(base?.naturezas.filter((n) => n.mede === "inicio").map((n) => n.natureza) ?? []));
  const [pausas, setPausas] = useState(() => new Set(base?.pausas ?? []));
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const alternar = (atual: Set<string>, valor: string) => {
    const novo = new Set(atual);
    if (novo.has(valor)) novo.delete(valor);
    else novo.add(valor);
    return novo;
  };

  async function salvar() {
    setSalvando(true);
    setErro(null);
    const corpo = {
      vigenciaInicio: inicio,
      vigenciaFim: fim || null,
      expediente,
      percentualRisco: Number(risco),
      observacao: observacao || null,
      prazos: PRIORIDADES.map((p) => ({ prioridade: p.valor, solucaoHoras: Number(prazos[p.valor].solucao), inicioHoras: Number(prazos[p.valor].inicio) })),
      naturezas: config.naturezas.map((n) => ({ natureza: n.valor, mede: medemInicio.has(n.valor) ? "inicio" : "solucao" })),
      pausas: [...pausas],
    };
    try {
      if (regra) await axios.put(`${URL_CONFIG}/regras/${regra.id}`, corpo);
      else await axios.post(`${URL_CONFIG}/regras`, corpo);
      onSalvo();
    } catch (e) {
      setErro(mensagemDoErro(e, "Não foi possível salvar a regra"));
      setSalvando(false);
    }
  }

  return (
    <Modal open onClose={onFechar} title={regra ? "Editar regra de SLA" : "Nova regra de SLA"} fecharPorFora={false} className="max-w-2xl">
      <div className="space-y-4 text-sm">
        {erro && <Aviso tom="erro">{erro}</Aviso>}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={classeRotulo} htmlFor="sla-ini">
              Vigência: início
            </label>
            <input id="sla-ini" type="date" className={classeCampo} value={inicio} onChange={(e) => setInicio(e.target.value)} autoFocus />
          </div>
          <div>
            <label className={classeRotulo} htmlFor="sla-fim">
              Fim (opcional)
            </label>
            <input id="sla-fim" type="date" className={classeCampo} value={fim} min={inicio} onChange={(e) => setFim(e.target.value)} />
          </div>
          <div>
            <label className={classeRotulo} htmlFor="sla-risco">
              Em risco a partir de (%)
            </label>
            <input id="sla-risco" type="number" min={1} max={100} className={classeCampo} value={risco} onChange={(e) => setRisco(e.target.value)} />
          </div>
        </div>

        <fieldset>
          <legend className={classeRotulo}>Expediente (segunda a sexta)</legend>
          <div className="space-y-2">
            {expediente.map((b, i) => (
              <div key={i} className="flex items-center gap-2">
                {(["de", "ate"] as const).map((campo) => (
                  <input
                    key={campo}
                    type="time"
                    aria-label={`Bloco ${i + 1}, ${campo === "de" ? "início" : "fim"}`}
                    className={`${classeCampo} w-32`}
                    value={b[campo]}
                    onChange={(e) => setExpediente((l) => l.map((x, j) => (j === i ? { ...x, [campo]: e.target.value } : x)))}
                  />
                ))}
                {expediente.length > 1 && (
                  <button type="button" onClick={() => setExpediente((l) => l.filter((_, j) => j !== i))} className="text-xs text-destructive hover:underline">
                    Remover
                  </button>
                )}
              </div>
            ))}
            {expediente.length < 4 && (
              <button type="button" onClick={() => setExpediente((l) => [...l, { de: "", ate: "" }])} className="text-xs text-primary hover:underline">
                + Bloco
              </button>
            )}
          </div>
        </fieldset>

        <fieldset>
          <legend className={classeRotulo}>Prazos em horas úteis</legend>
          <div className="grid grid-cols-[minmax(0,6rem)_1fr_1fr] items-center gap-2">
            <span />
            <span className="text-[12px] text-muted">Solução</span>
            <span className="text-[12px] text-muted">Início do atendimento</span>
            {PRIORIDADES.map((p) => (
              <div key={p.valor} className="contents">
                <span className="text-foreground">{p.rotulo}</span>
                {(["solucao", "inicio"] as const).map((campo) => (
                  <input
                    key={campo}
                    type="number"
                    min={0.5}
                    step={0.5}
                    aria-label={`${p.rotulo}: prazo de ${campo === "solucao" ? "solução" : "início"}`}
                    className={classeCampo}
                    value={prazos[p.valor][campo]}
                    onChange={(e) => setPrazos((atual) => ({ ...atual, [p.valor]: { ...atual[p.valor], [campo]: e.target.value } }))}
                  />
                ))}
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={classeRotulo}>Serviços que medem o início do atendimento (os demais medem a solução)</legend>
          {config.naturezas.length === 0 ? (
            <p className="text-[12px] text-muted">O campo Natureza ainda não foi sincronizado do Kyria.</p>
          ) : (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {config.naturezas.map((n) => (
                <label key={n.valor} className="flex items-center gap-2 text-foreground">
                  <input type="checkbox" className="accent-primary" checked={medemInicio.has(n.valor)} onChange={() => setMedemInicio((s) => alternar(s, n.valor))} />
                  {n.rotulo}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend className={classeRotulo}>Status que param o relógio</legend>
          <div className="grid max-h-48 gap-1 overflow-y-auto rounded-md border border-border p-2 sm:grid-cols-2">
            {config.status.map((s) => (
              <label key={s.chave} className="flex items-center gap-2 text-foreground">
                <input type="checkbox" className="accent-primary" checked={pausas.has(s.chave)} onChange={() => setPausas((atual) => alternar(atual, s.chave))} />
                {s.nome}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label className={classeRotulo} htmlFor="sla-obs">
            Observação
          </label>
          <input id="sla-obs" maxLength={500} className={classeCampo} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onFechar} className={classeBotaoSecundario}>
            Cancelar
          </button>
          <button type="button" onClick={() => void salvar()} disabled={salvando || !inicio} className={classeBotaoPrimario}>
            {salvando ? "Salvando…" : "Salvar"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
