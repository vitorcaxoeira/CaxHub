import axios from "axios";
import { ChevronDown, ChevronRight, Folder, FolderTree, ListChecks, Package, User, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { classeBotaoPrimario, classeBotaoSecundario, classeCampo, classeRotulo } from "../gestao5s/campos";
import { AvisoFechavel } from "../ui/AvisoFechavel";
import { Modal } from "../ui/Modal";
import { SelectBuscavel, type OpcaoBuscavel } from "../ui/SelectBuscavel";
import { useToast } from "../ui/Toast";
import { toneBadge } from "../ui/badges";

// Histórico da proposta (Gestão Propostas › ⋯ › Histórico, 15/12/2026): o que foi alinhado com o cliente ou passado ao suporte. Cada registro tem um
// tipo (cadastro do admin), alvos do cronograma e consultores que participaram (com a responsabilidade de cada um) e, no mesmo salvamento, pode
// alterar Status, Prioridade, Previsão de Entrega e Histórico da proposta. Registro salvo não se edita nem se exclui. Backend: routes/gestaoPropostas.ts.

type TipoAlvo = "pasta_raiz" | "item" | "pasta" | "atividade";

interface CamposProposta {
  stapro: number | null;
  staproLabel: string;
  pripro: number | null;
  priproLabel: string;
  preent: string | null;
  hispro: string | null;
}

interface RegistroApi {
  id: number;
  tipo: { id: number; nome: string };
  texto: string;
  alteracoes: Record<string, { rotulo: string; deRotulo: string; paraRotulo: string }> | null;
  criadoPorNome: string;
  criadoEm: string;
  alvos: { id: number; tipoAlvo: TipoAlvo; rotulo: string; removido: boolean }[];
  consultores: { codfor: number; nome: string; responsabilidade: string | null }[];
}

interface AlvoOpcao {
  chave: string;
  tipoAlvo: TipoAlvo;
  seqite: number | null;
  estruturaAtividadeId: number | null;
  parentKey: string | null;
  rotulo: string;
  ordem: number;
}

interface Opcoes {
  tipos: { id: number; nome: string; descricao: string | null }[];
  alvos: AlvoOpcao[];
  consultores: { codfor: number; nome: string; alocadoNaProposta: boolean }[];
  status: { valor: number; label: string }[];
  prioridades: { valor: number; label: string }[];
  limites: { texto: number; responsabilidade: number; hispro: number };
}

export interface PropostaDoHistorico {
  codemp: number;
  codpro: number;
  cliente: string;
  despro: string | null;
}

const dataHora = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
const mensagemDe = (e: unknown, padrao: string) => (axios.isAxiosError(e) ? (e.response?.data?.error ?? padrao) : padrao);

const ICONE_ALVO: Record<TipoAlvo, typeof Folder> = { pasta_raiz: FolderTree, item: Package, pasta: Folder, atividade: ListChecks };
const NOME_ALVO: Record<TipoAlvo, string> = { pasta_raiz: "Pasta raiz", item: "Item", pasta: "Pasta", atividade: "Atividade" };

/** "AAAA-MM-DD" com ano >= 2000 (a digitação parcial passa por "0002-..." e não pode virar consulta nem envio). */
const dataValida = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 2000;

export function ModalHistoricoProposta({ proposta, onFechar }: { proposta: PropostaDoHistorico; onFechar: (alterou: boolean) => void }) {
  const { mostrar } = useToast();
  const base = `/api/gestao-propostas/propostas/${proposta.codemp}/${proposta.codpro}/historico`;

  const [registros, setRegistros] = useState<RegistroApi[] | null>(null);
  const [atuais, setAtuais] = useState<CamposProposta | null>(null);
  const [opcoes, setOpcoes] = useState<Opcoes | null>(null);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [alterou, setAlterou] = useState(false);
  const [novo, setNovo] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const { data } = await axios.get<{ proposta: CamposProposta; registros: RegistroApi[] }>(base);
      setRegistros(data.registros);
      setAtuais(data.proposta);
      setErroCarga(null);
    } catch (e) {
      setErroCarga(mensagemDe(e, "Não foi possível carregar o histórico"));
    }
  }, [base]);

  useEffect(() => {
    void carregar();
    axios
      .get<Opcoes>(`${base}/opcoes`)
      .then(({ data }) => setOpcoes(data))
      .catch((e) => setErroCarga(mensagemDe(e, "Não foi possível carregar as opções do formulário")));
  }, [base, carregar]);

  return (
    <Modal open onClose={() => onFechar(alterou)} title={`Histórico da proposta ${proposta.codpro}`} subtitulo={proposta.cliente} className="max-w-4xl">
      <div className="space-y-4 text-sm">
        {proposta.despro && <p className="text-muted">{proposta.despro}</p>}
        {erroCarga && (
          <AvisoFechavel key={erroCarga} className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive" role="alert">
            {erroCarga}
          </AvisoFechavel>
        )}

        {atuais && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-md border border-border bg-surface-2 px-4 py-3 sm:grid-cols-4">
            <Resumo rotulo="Status" valor={atuais.staproLabel} />
            <Resumo rotulo="Prioridade" valor={atuais.priproLabel} />
            <Resumo rotulo="Previsão de entrega" valor={atuais.preent ? atuais.preent.split("-").reverse().join("/") : "—"} />
            <Resumo rotulo="Histórico da proposta" valor={atuais.hispro ?? "—"} longo />
          </dl>
        )}

        {!novo ? (
          <div className="flex justify-end">
            <button type="button" onClick={() => setNovo(true)} disabled={!opcoes || !atuais} className={classeBotaoPrimario}>
              + Novo registro
            </button>
          </div>
        ) : (
          opcoes &&
          atuais && (
            <FormRegistro
              base={base}
              opcoes={opcoes}
              atuais={atuais}
              onCancelar={() => setNovo(false)}
              onSalvo={() => {
                mostrar("Registro salvo no histórico", "success");
                setNovo(false);
                setAlterou(true);
                void carregar();
              }}
            />
          )
        )}

        <section aria-label="Linha do tempo" className="space-y-3">
          <h2 className="font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Registros</h2>
          {!registros && !erroCarga && <p className="text-muted">Carregando…</p>}
          {registros?.length === 0 && <p className="rounded-md border border-dashed border-border px-4 py-6 text-center text-muted">Nenhum registro ainda. Use “Novo registro” para começar.</p>}
          {registros?.map((r) => <CartaoRegistro key={r.id} registro={r} />)}
        </section>
      </div>
    </Modal>
  );
}

function Resumo({ rotulo, valor, longo }: { rotulo: string; valor: string; longo?: boolean }) {
  return (
    <div className={longo ? "col-span-2 sm:col-span-1" : undefined}>
      <dt className="text-[11px] text-muted">{rotulo}</dt>
      <dd className="line-clamp-2 text-foreground" title={valor}>
        {valor}
      </dd>
    </div>
  );
}

function CartaoRegistro({ registro: r }: { registro: RegistroApi }) {
  return (
    <article className="rounded-md border border-border bg-surface px-4 py-3">
      <header className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${toneBadge.neutral}`}>{r.tipo.nome}</span>
        <span className="font-mono text-xs text-muted">{dataHora.format(new Date(r.criadoEm))}</span>
        <span className="text-xs text-muted">por {r.criadoPorNome}</span>
      </header>
      <p className="whitespace-pre-line text-foreground">{r.texto}</p>

      {r.alvos.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Alvos do cronograma">
          {r.alvos.map((a) => {
            const Icone = ICONE_ALVO[a.tipoAlvo];
            return (
              <span key={a.id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-foreground" title={`${NOME_ALVO[a.tipoAlvo]}${a.removido ? " (removido do cronograma)" : ""}`}>
                <Icone size={12} aria-hidden className="flex-none text-muted" />
                <span className={`truncate ${a.removido ? "line-through opacity-70" : ""}`}>{a.rotulo}</span>
              </span>
            );
          })}
        </div>
      )}

      {r.consultores.length > 0 && (
        <ul className="mt-3 space-y-1" aria-label="Consultores">
          {r.consultores.map((c) => (
            <li key={c.codfor} className="flex items-start gap-1.5 text-xs">
              <User size={12} aria-hidden className="mt-0.5 flex-none text-muted" />
              <span>
                <strong className="font-medium text-foreground">{c.nome}</strong>
                {c.responsabilidade && <span className="text-muted"> — {c.responsabilidade}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {r.alteracoes && (
        <ul className="mt-3 space-y-0.5 border-t border-border pt-2 text-xs text-muted" aria-label="Alterações na proposta">
          {Object.values(r.alteracoes).map((a) => (
            <li key={a.rotulo}>
              Alterou <strong className="font-medium text-foreground">{a.rotulo}</strong>: {a.deRotulo} <span aria-hidden>→</span> <span className="text-foreground">{a.paraRotulo}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

// ---------- Formulário ----------

interface ConsultorEscolhido {
  codfor: number;
  nome: string;
  responsabilidade: string;
}

function FormRegistro({ base, opcoes, atuais, onCancelar, onSalvo }: { base: string; opcoes: Opcoes; atuais: CamposProposta; onCancelar: () => void; onSalvo: () => void }) {
  const [tipoId, setTipoId] = useState<number | "">(opcoes.tipos.length === 1 ? opcoes.tipos[0].id : "");
  const [texto, setTexto] = useState("");
  const [alvos, setAlvos] = useState<Set<string>>(new Set());
  const [consultores, setConsultores] = useState<ConsultorEscolhido[]>([]);
  const [stapro, setStapro] = useState(atuais.stapro == null ? "" : String(atuais.stapro));
  const [pripro, setPripro] = useState(atuais.pripro == null ? "" : String(atuais.pripro));
  const [preent, setPreent] = useState(atuais.preent ?? "");
  const [hispro, setHispro] = useState(atuais.hispro ?? "");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const dataOk = preent === "" || dataValida(preent);

  async function salvar() {
    setSalvando(true);
    setErro(null);
    // Só vão os campos da proposta que a pessoa mudou: o resto fica como está.
    const campos: Record<string, number | string | null> = {};
    if (stapro !== (atuais.stapro == null ? "" : String(atuais.stapro))) campos.stapro = stapro === "" ? null : Number(stapro);
    if (pripro !== (atuais.pripro == null ? "" : String(atuais.pripro))) campos.pripro = pripro === "" ? null : Number(pripro);
    if (preent !== (atuais.preent ?? "")) campos.preent = preent === "" ? null : preent;
    if (hispro !== (atuais.hispro ?? "")) campos.hispro = hispro.trim() === "" ? null : hispro;
    const escolhidos = opcoes.alvos.filter((a) => alvos.has(a.chave));
    try {
      await axios.post(base, {
        tipoId,
        texto,
        alvos: escolhidos.map((a) => ({ tipoAlvo: a.tipoAlvo, seqite: a.seqite, estruturaAtividadeId: a.estruturaAtividadeId })),
        consultores: consultores.map((c) => ({ codfor: c.codfor, responsabilidade: c.responsabilidade.trim() || null })),
        campos,
      });
      onSalvo();
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível salvar o registro"));
      setSalvando(false);
    }
  }

  const opcoesConsultor: OpcaoBuscavel<number>[] = useMemo(
    () =>
      opcoes.consultores
        .filter((c) => !consultores.some((x) => x.codfor === c.codfor))
        .map((c) => ({ value: c.codfor, grupo: c.alocadoNaProposta ? "Alocados na proposta" : "Demais consultores", rotulo: c.nome })),
    [opcoes.consultores, consultores],
  );

  const podeSalvar = tipoId !== "" && texto.trim() !== "" && dataOk && !salvando;

  return (
    <form
      className="space-y-4 rounded-md border border-primary/40 bg-surface px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (podeSalvar) void salvar();
      }}
    >
      <h2 className="font-display text-base font-semibold text-foreground">Novo registro</h2>

      <div className="grid gap-3 sm:grid-cols-[16rem_1fr]">
        <div>
          <label className={classeRotulo} htmlFor="hist-tipo">
            Tipo de informação <span className="text-destructive">*</span>
          </label>
          <select id="hist-tipo" className={classeCampo} value={tipoId} onChange={(e) => setTipoId(e.target.value === "" ? "" : Number(e.target.value))} disabled={salvando}>
            <option value="">Selecione…</option>
            {opcoes.tipos.map((t) => (
              <option key={t.id} value={t.id} title={t.descricao ?? undefined}>
                {t.nome}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={classeRotulo} htmlFor="hist-texto">
            Informação <span className="text-destructive">*</span>
          </label>
          <textarea
            id="hist-texto"
            className={`${classeCampo} resize-y`}
            rows={4}
            value={texto}
            maxLength={opcoes.limites.texto}
            onChange={(e) => setTexto(e.target.value)}
            disabled={salvando}
            placeholder="O que foi alinhado com o cliente ou passado ao suporte"
          />
          <span className="mt-0.5 block text-right font-mono text-[11px] text-muted">
            {texto.length}/{opcoes.limites.texto}
          </span>
        </div>
      </div>

      <div>
        <span className={classeRotulo}>Alvos do cronograma (opcional)</span>
        <ArvoreAlvos alvos={opcoes.alvos} marcados={alvos} onChange={setAlvos} desabilitado={salvando} />
      </div>

      <div>
        <span className={classeRotulo}>Consultores que participaram (opcional)</span>
        <SelectBuscavel<number>
          opcoes={opcoesConsultor}
          valor={null}
          onChange={(codfor) => {
            const c = opcoes.consultores.find((x) => x.codfor === codfor);
            if (c) setConsultores((atual) => [...atual, { codfor: c.codfor, nome: c.nome, responsabilidade: "" }]);
          }}
          placeholder="Adicionar consultor…"
          placeholderBusca="Buscar consultor…"
          textoVazio="Nenhum consultor disponível"
          desabilitado={salvando}
          className="max-w-sm"
        />
        {consultores.length > 0 && (
          <ul className="mt-2 space-y-2">
            {consultores.map((c) => (
              <li key={c.codfor} className="grid items-center gap-2 sm:grid-cols-[14rem_1fr_auto]">
                <span className="truncate text-sm font-medium text-foreground" title={c.nome}>
                  {c.nome}
                </span>
                <input
                  className={classeCampo}
                  value={c.responsabilidade}
                  maxLength={opcoes.limites.responsabilidade}
                  onChange={(e) => setConsultores((atual) => atual.map((x) => (x.codfor === c.codfor ? { ...x, responsabilidade: e.target.value } : x)))}
                  placeholder="Responsabilidade neste contexto (opcional)"
                  aria-label={`Responsabilidade de ${c.nome}`}
                  disabled={salvando}
                />
                <button
                  type="button"
                  onClick={() => setConsultores((atual) => atual.filter((x) => x.codfor !== c.codfor))}
                  className="flex h-8 w-8 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-foreground"
                  aria-label={`Remover ${c.nome}`}
                  title="Remover"
                  disabled={salvando}
                >
                  <X size={14} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <fieldset className="rounded-md border border-border px-3 pb-3 pt-1" disabled={salvando}>
        <legend className="px-1 text-[12px] font-medium text-muted">Dados da proposta (altere só se este registro mudar algum)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={classeRotulo} htmlFor="hist-status">
              Status
            </label>
            <select id="hist-status" className={classeCampo} value={stapro} onChange={(e) => setStapro(e.target.value)}>
              <option value="">—</option>
              {opcoes.status.map((s) => (
                <option key={s.valor} value={s.valor}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={classeRotulo} htmlFor="hist-prioridade">
              Prioridade
            </label>
            <select id="hist-prioridade" className={classeCampo} value={pripro} onChange={(e) => setPripro(e.target.value)}>
              <option value="">—</option>
              {opcoes.prioridades.map((p) => (
                <option key={p.valor} value={p.valor}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={classeRotulo} htmlFor="hist-preent">
              Previsão de entrega
            </label>
            <input id="hist-preent" type="date" className={classeCampo} value={preent} onChange={(e) => setPreent(e.target.value)} aria-invalid={!dataOk} />
            {!dataOk && <span className="mt-0.5 block text-[11px] text-destructive">Informe uma data completa (ano a partir de 2000).</span>}
          </div>
        </div>
        <div className="mt-3">
          <label className={classeRotulo} htmlFor="hist-hispro">
            Histórico da proposta
          </label>
          <textarea id="hist-hispro" className={`${classeCampo} resize-y`} rows={2} value={hispro} maxLength={opcoes.limites.hispro} onChange={(e) => setHispro(e.target.value)} />
          <span className="mt-0.5 block text-right font-mono text-[11px] text-muted">
            {hispro.length}/{opcoes.limites.hispro}
          </span>
        </div>
      </fieldset>

      {erro && (
        <AvisoFechavel key={erro} className="whitespace-pre-line rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive" role="alert">
          {erro}
        </AvisoFechavel>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancelar} disabled={salvando} className={classeBotaoSecundario}>
          Cancelar
        </button>
        <button type="submit" disabled={!podeSalvar} className={classeBotaoPrimario}>
          {salvando ? "Salvando…" : "Salvar registro"}
        </button>
      </div>
    </form>
  );
}

// ---------- Árvore de alvos do cronograma ----------

const normalizar = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

function ArvoreAlvos({ alvos, marcados, onChange, desabilitado }: { alvos: AlvoOpcao[]; marcados: Set<string>; onChange: (s: Set<string>) => void; desabilitado: boolean }) {
  const [busca, setBusca] = useState("");
  // Árvore pequena abre inteira; a grande começa recolhida (a busca abre o caminho de quem achou).
  const [abertos, setAbertos] = useState<Set<string>>(() => (alvos.length <= 40 ? new Set(alvos.map((a) => a.chave)) : new Set()));

  const porPai = useMemo(() => {
    const m = new Map<string | null, AlvoOpcao[]>();
    const chaves = new Set(alvos.map((a) => a.chave));
    for (const a of alvos) {
      // Pai que não está na lista (ex.: pasta apagada) não pode deixar o filho órfão e invisível: sobe para a raiz.
      const pai = a.parentKey != null && chaves.has(a.parentKey) ? a.parentKey : null;
      m.set(pai, [...(m.get(pai) ?? []), a]);
    }
    for (const lista of m.values()) lista.sort((x, y) => x.ordem - y.ordem || x.rotulo.localeCompare(y.rotulo, "pt-BR"));
    return m;
  }, [alvos]);

  const termo = normalizar(busca.trim());
  // Com busca: o que casa, mais os ancestrais (para a pessoa ver onde está).
  const visiveis = useMemo(() => {
    if (!termo) return null;
    const porChave = new Map(alvos.map((a) => [a.chave, a]));
    const v = new Set<string>();
    for (const a of alvos) {
      if (!normalizar(a.rotulo).includes(termo)) continue;
      let atual: AlvoOpcao | undefined = a;
      while (atual && !v.has(atual.chave)) {
        v.add(atual.chave);
        atual = atual.parentKey ? porChave.get(atual.parentKey) : undefined;
      }
    }
    return v;
  }, [alvos, termo]);

  if (alvos.length === 0) return <p className="text-xs text-muted">Esta proposta não tem itens no cronograma.</p>;

  function alternar(chave: string) {
    const s = new Set(marcados);
    if (s.has(chave)) s.delete(chave);
    else s.add(chave);
    onChange(s);
  }

  function linhas(pai: string | null, nivel: number): ReactNode {
    return (porPai.get(pai) ?? [])
      .filter((a) => !visiveis || visiveis.has(a.chave))
      .map((a) => {
        const filhos = porPai.get(a.chave) ?? [];
        const aberto = visiveis ? true : abertos.has(a.chave);
        const Icone = ICONE_ALVO[a.tipoAlvo];
        return (
          <li key={a.chave}>
            <div className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-surface-2" style={{ paddingLeft: `${nivel * 18 + 4}px` }}>
              {filhos.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setAbertos((s) => { const n = new Set(s); if (n.has(a.chave)) n.delete(a.chave); else n.add(a.chave); return n; })}
                  className="flex h-5 w-5 flex-none items-center justify-center text-muted"
                  aria-label={aberto ? "Recolher" : "Expandir"}
                  aria-expanded={aberto}
                >
                  {aberto ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                </button>
              ) : (
                <span className="h-5 w-5 flex-none" />
              )}
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-foreground">
                <input type="checkbox" checked={marcados.has(a.chave)} onChange={() => alternar(a.chave)} disabled={desabilitado} />
                <Icone size={13} aria-hidden className="flex-none text-muted" />
                <span className="truncate" title={a.rotulo}>
                  {a.rotulo}
                </span>
                <span className="flex-none text-[10px] uppercase tracking-wide text-muted">{NOME_ALVO[a.tipoAlvo]}</span>
              </label>
            </div>
            {filhos.length > 0 && aberto && <ul>{linhas(a.chave, nivel + 1)}</ul>}
          </li>
        );
      });
  }

  return (
    <div className="rounded-md border border-border">
      <div className="flex items-center gap-2 border-b border-border px-2 py-1.5">
        <input className={`${classeCampo} max-w-xs`} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar no cronograma…" aria-label="Buscar no cronograma" />
        <span className="ml-auto font-mono text-[11px] text-muted">{marcados.size} selecionado(s)</span>
        {marcados.size > 0 && (
          <button type="button" onClick={() => onChange(new Set())} className="text-xs text-primary hover:underline" disabled={desabilitado}>
            Limpar
          </button>
        )}
      </div>
      <ul className="max-h-60 overflow-auto py-1">
        {linhas(null, 0)}
        {visiveis && visiveis.size === 0 && <li className="px-3 py-2 text-xs text-muted">Nada encontrado.</li>}
      </ul>
    </div>
  );
}
