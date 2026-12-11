import axios from "axios";
import { useEffect, useMemo, useState } from "react";
import { ListaServidor } from "../../components/colunas/ListaServidor";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { classeBotaoPerigo, classeBotaoPrimario, classeBotaoSecundario, classeCampo, classeRotulo } from "../../components/gestao5s/campos";
import { Modal } from "../../components/ui/Modal";
import { SelectBuscavel, type OpcaoBuscavel } from "../../components/ui/SelectBuscavel";
import { useToast } from "../../components/ui/Toast";
import { Cabecalho, classeFiltro, fmtData, marcaCategoriaIgnorada, mensagemDe, Selo, useLista } from "./comum";

// Treinamento › Treinamentos: cadastro dos cursos (presencial/online, datas, carga horária, inscrição, viagem, NF) e de quem participou, com o
// custo das horas (horas × valor/hora). O valor/hora é sugerido pelo backend (custo-hora do contrato PJ do consultor ou salário do HCM ÷ horas
// do mês) e o DHO pode informar outro, que vale por cima. Substitui a aba "Treinamento" da planilha Indicadores DHO; o painel de Pessoas ›
// Treinamento lê daqui. Lista do kit; backend: routes/treinamento.ts (/cursos, /participantes, /valor-hora).

interface LinhaCurso {
  id: number;
  nome: string;
  modalidade: string;
  ano: number;
  inicio: string | null;
  participantes: number;
  horas: number;
  custoHoras: number;
  valorCurso: number;
  investimento: number;
  pendentes: number;
  notaFiscal: string | null;
  origem: string;
}

interface Participante {
  id: number;
  chaveColaborador: string;
  nome: string | null;
  demitido: boolean | null;
  horas: number | null;
  valorHoraSugerido: number | null;
  valorHoraOrigem: string | null;
  valorHoraAjustado: number | null;
  concluido: boolean;
  observacao: string | null;
}

interface Curso {
  id: number;
  nome: string;
  modalidade: "presencial" | "online";
  ano: number;
  inicio: string | null;
  fim: string | null;
  cargaHoraria: number | null;
  valorInscricao: number;
  valorViagem: number;
  notaFiscal: string | null;
  observacao: string | null;
  origem: string;
  participantes: Participante[];
  totais: { valorCurso: number; horas: number; custoHoras: number; investimento: number; pendentes: number };
}

interface Colaborador {
  chave: string;
  nome: string;
  demitido: boolean;
  ignorado?: boolean;
}

const moeda = (v: number | null | undefined, casas = 2) =>
  v == null ? "—" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: casas }).format(v);
const num = (v: number | null | undefined) => (v == null ? "—" : new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(v));
/** Número do formulário em texto BR ("1.234,56" ou "12,5"); o backend aceita os dois formatos, aqui só para mostrar. */
const paraCampo = (v: number | null | undefined) => (v == null ? "" : String(v).replace(".", ","));
const mono = "font-mono text-sm tabular-nums text-foreground";
const anoAtual = new Date().getFullYear();

const COLUNAS: DefColuna<LinhaCurso>[] = [
  {
    nome: "nome",
    titulo: "Treinamento",
    fixa: true,
    largura: 300,
    quebra: true,
    texto: (l) => l.nome,
    resumos: ["contagem"],
    render: (l) => (
      <div className="min-w-0">
        <div className="text-sm font-medium text-foreground">{l.nome}</div>
        {l.pendentes > 0 && <div className="text-[11px] text-warning">{l.pendentes === 1 ? "1 participante" : `${l.pendentes} participantes`} sem horas ou valor/hora</div>}
      </div>
    ),
  },
  { nome: "modalidade", titulo: "Modalidade", largura: 120, texto: (l) => l.modalidade, render: (l) => <Selo texto={l.modalidade} tone={l.modalidade === "Presencial" ? "success" : "neutral"} /> },
  { nome: "inicio", titulo: "Início", largura: 110, classe: mono, render: (l) => (l.inicio ? fmtData(l.inicio) : `${l.ano}`) },
  { nome: "participantes", titulo: "Participantes", direita: true, largura: 120, classe: mono, resumos: ["soma"], render: (l) => String(l.participantes) },
  { nome: "horas", titulo: "Horas", direita: true, largura: 90, classe: mono, resumos: ["soma"], render: (l) => num(l.horas) },
  { nome: "custoHoras", titulo: "Custo das horas", direita: true, largura: 140, classe: mono, resumos: ["soma"], formatarResumo: (v) => moeda(v), render: (l) => moeda(l.custoHoras) },
  { nome: "valorCurso", titulo: "Valor do curso", direita: true, largura: 130, classe: mono, resumos: ["soma"], formatarResumo: (v) => moeda(v), render: (l) => moeda(l.valorCurso) },
  { nome: "investimento", titulo: "Investimento", direita: true, largura: 140, classe: mono, resumos: ["soma"], formatarResumo: (v) => moeda(v), render: (l) => moeda(l.investimento) },
  { nome: "notaFiscal", titulo: "NF", largura: 100, ocultaPorPadrao: true, classe: "text-sm text-muted", texto: (l) => l.notaFiscal, render: (l) => l.notaFiscal ?? "—" },
  { nome: "ano", titulo: "Ano", direita: true, largura: 80, ocultaPorPadrao: true, classe: mono, render: (l) => String(l.ano) },
];

// ─── Formulário do curso ───────────────────────────────────────────────────────────────────────────────────────────────────────

interface FormCurso {
  nome: string;
  modalidade: "" | "presencial" | "online";
  ano: string;
  inicio: string;
  fim: string;
  cargaHoraria: string;
  valorInscricao: string;
  valorViagem: string;
  notaFiscal: string;
  observacao: string;
}

const formVazio = (): FormCurso => ({ nome: "", modalidade: "", ano: String(anoAtual), inicio: "", fim: "", cargaHoraria: "", valorInscricao: "", valorViagem: "", notaFiscal: "", observacao: "" });
const formDe = (c: Curso): FormCurso => ({
  nome: c.nome,
  modalidade: c.modalidade,
  ano: String(c.ano),
  inicio: c.inicio ?? "",
  fim: c.fim ?? "",
  cargaHoraria: paraCampo(c.cargaHoraria),
  valorInscricao: paraCampo(c.valorInscricao || null),
  valorViagem: paraCampo(c.valorViagem || null),
  notaFiscal: c.notaFiscal ?? "",
  observacao: c.observacao ?? "",
});

function Campo({ rotulo, children, className }: { rotulo: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={className}>
      <span className={classeRotulo}>{rotulo}</span>
      {children}
    </label>
  );
}

// ─── Participante ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface FormParticipante {
  id: number | null;
  colaborador: string | null;
  horas: string;
  valorHoraAjustado: string;
  observacao: string;
}

/** No seletor de participante, "Ativos" já vem aberto e "Desligados" contraído (abre com um clique ou pela busca). */
const GRUPOS_ABERTOS = ["Ativos"];

function EditorParticipante({
  curso,
  inicial,
  opcoes,
  ocupado,
  onSalvar,
  onCancelar,
}: {
  curso: Curso;
  inicial: FormParticipante;
  opcoes: OpcaoBuscavel<string>[];
  ocupado: boolean;
  onSalvar: (f: FormParticipante) => void;
  onCancelar: () => void;
}) {
  const [f, setF] = useState(inicial);
  const [sugestao, setSugestao] = useState<{ valor: number; origem: string } | null | "carregando">(null);
  const referencia = curso.inicio ?? (curso.ano === anoAtual ? undefined : `${curso.ano}-12-01`);

  useEffect(() => {
    if (!f.colaborador) {
      setSugestao(null);
      return;
    }
    let vivo = true;
    setSugestao("carregando");
    axios
      .get<{ valor: number; origem: string } | null>("/api/treinamento/valor-hora", { params: { colaborador: f.colaborador, data: referencia } })
      .then((r) => vivo && setSugestao(r.data))
      .catch(() => vivo && setSugestao(null));
    return () => {
      vivo = false;
    };
  }, [f.colaborador, referencia]);

  return (
    <div className="space-y-3 rounded-md border border-primary/40 bg-primary/5 p-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <span className={classeRotulo}>Colaborador</span>
          <SelectBuscavel<string>
            opcoes={opcoes}
            valor={f.colaborador}
            onChange={(v) => setF((x) => ({ ...x, colaborador: v }))}
            placeholder="Escolha o colaborador"
            textoVazio="Nenhum colaborador encontrado"
            placeholderBusca="Buscar por nome..."
            desabilitado={ocupado || f.id != null}
            gruposRecolhiveis
            gruposAbertosIniciais={GRUPOS_ABERTOS}
          />
        </div>
        <Campo rotulo="Horas">
          <input className={classeCampo} inputMode="decimal" value={f.horas} onChange={(e) => setF((x) => ({ ...x, horas: e.target.value }))} placeholder={paraCampo(curso.cargaHoraria) || "ex.: 8"} />
        </Campo>
        <Campo rotulo="Valor/hora informado">
          <input
            className={classeCampo}
            inputMode="decimal"
            value={f.valorHoraAjustado}
            onChange={(e) => setF((x) => ({ ...x, valorHoraAjustado: e.target.value }))}
            placeholder={sugestao && sugestao !== "carregando" ? paraCampo(Math.round(sugestao.valor * 100) / 100) : "deixe vazio p/ usar o sugerido"}
          />
        </Campo>
      </div>
      <p className="text-[12px] text-muted">
        {sugestao === "carregando"
          ? "Calculando o valor/hora sugerido…"
          : sugestao
            ? `Sugerido: ${moeda(sugestao.valor)}/h (${sugestao.origem}). Deixe "Valor/hora informado" vazio para usar este.`
            : f.colaborador
              ? "Sem salário no HCM nem custo-hora de consultor: informe o valor/hora."
              : "Escolha o colaborador para ver o valor/hora sugerido."}
      </p>
      <Campo rotulo="Observação">
        <input className={classeCampo} value={f.observacao} maxLength={500} onChange={(e) => setF((x) => ({ ...x, observacao: e.target.value }))} />
      </Campo>
      <div className="flex justify-end gap-2">
        <button type="button" className={classeBotaoSecundario} onClick={onCancelar} disabled={ocupado}>
          Cancelar
        </button>
        <button type="button" className={classeBotaoPrimario} onClick={() => onSalvar(f)} disabled={ocupado || !f.colaborador}>
          {ocupado ? "Gravando…" : f.id == null ? "Adicionar participante" : "Salvar participante"}
        </button>
      </div>
    </div>
  );
}

// ─── Modal do curso ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Confirmacao = { tipo: "curso" } | { tipo: "participante"; p: Participante };

function ModalCurso({ id, onFechar, onMudou }: { id: number | null; onFechar: () => void; onMudou: () => void }) {
  const { mostrar } = useToast();
  const colaboradores = useLista<Colaborador>("/api/treinamento/colaboradores");
  const [curso, setCurso] = useState<Curso | null>(null);
  const [form, setForm] = useState<FormCurso>(formVazio);
  const [editandoCurso, setEditandoCurso] = useState(id == null);
  const [participante, setParticipante] = useState<FormParticipante | null>(null);
  const [confirmar, setConfirmar] = useState<Confirmacao | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (id == null) return;
    axios
      .get<Curso>(`/api/treinamento/cursos/${id}`)
      .then((r) => {
        setCurso(r.data);
        setForm(formDe(r.data));
      })
      .catch((e) => setErro(mensagemDe(e, "Não foi possível carregar o treinamento")));
  }, [id]);

  const jaNoCurso = useMemo(() => new Set(curso?.participantes.map((p) => p.chaveColaborador) ?? []), [curso]);
  const opcoes = useMemo<OpcaoBuscavel<string>[]>(
    () =>
      // Ativos primeiro (o componente mostra os grupos na ordem de chegada); dentro do grupo, a ordem do backend (nome).
      colaboradores
        .filter((c) => !jaNoCurso.has(c.chave) || c.chave === participante?.colaborador)
        .sort((a, b) => Number(a.demitido) - Number(b.demitido))
        .map((c) => ({ value: c.chave, grupo: c.demitido ? "Desligados" : "Ativos", rotulo: `${c.nome} (${c.chave.split(":")[2]})${marcaCategoriaIgnorada(c.ignorado)}` })),
    [colaboradores, jaNoCurso, participante]
  );

  async function executar(acao: () => Promise<Curso | null>, ok: string) {
    setOcupado(true);
    setErro(null);
    try {
      const c = await acao();
      if (c) {
        setCurso(c);
        setForm(formDe(c));
      }
      mostrar(ok, "success");
      onMudou();
      return true;
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível gravar"));
      return false;
    } finally {
      setOcupado(false);
    }
  }

  async function salvarCurso() {
    const corpo = { ...form, ano: form.ano || null, inicio: form.inicio || null, fim: form.fim || null };
    const ok = await executar(
      async () => (curso ? (await axios.put<Curso>(`/api/treinamento/cursos/${curso.id}`, corpo)).data : (await axios.post<Curso>("/api/treinamento/cursos", corpo)).data),
      curso ? "Treinamento salvo." : "Treinamento criado. Agora inclua os participantes."
    );
    if (ok) setEditandoCurso(false);
  }

  async function salvarParticipante(f: FormParticipante) {
    if (!curso) return;
    const corpo = { colaborador: f.colaborador, horas: f.horas || null, valorHoraAjustado: f.valorHoraAjustado || null, observacao: f.observacao || null };
    const ok = await executar(
      async () =>
        f.id == null
          ? (await axios.post<Curso>(`/api/treinamento/cursos/${curso.id}/participantes`, corpo)).data
          : (await axios.put<Curso>(`/api/treinamento/participantes/${f.id}`, corpo)).data,
      f.id == null ? "Participante incluído." : "Participante salvo."
    );
    if (ok) setParticipante(null);
  }

  async function confirmarExclusao() {
    if (!confirmar || !curso) return;
    if (confirmar.tipo === "curso") {
      const ok = await executar(async () => {
        await axios.delete(`/api/treinamento/cursos/${curso.id}`);
        return null;
      }, "Treinamento excluído.");
      setConfirmar(null);
      if (ok) onFechar();
      return;
    }
    const p = confirmar.p;
    await executar(async () => (await axios.delete<Curso>(`/api/treinamento/participantes/${p.id}`)).data, "Participante removido.");
    setConfirmar(null);
  }

  const novoParticipante = () => setParticipante({ id: null, colaborador: null, horas: paraCampo(curso?.cargaHoraria), valorHoraAjustado: "", observacao: "" });
  const t = curso?.totais;

  return (
    <Modal open onClose={onFechar} title={curso?.nome ?? (id == null ? "Novo treinamento" : "Treinamento")} subtitulo={curso?.origem === "planilha_2026" ? "Importado da planilha Indicadores DHO 2026" : undefined} className="max-w-4xl">
      <div className="space-y-5">
        {erro && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{erro}</p>}
        {id != null && !curso && !erro && <p className="text-sm text-muted">Carregando…</p>}

        {(id == null || curso) && (
          <section>
            {editandoCurso ? (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-4">
                  <Campo rotulo="Nome do curso" className="sm:col-span-3">
                    <input className={classeCampo} value={form.nome} maxLength={255} onChange={(e) => setForm((f) => ({ ...f, nome: e.target.value }))} autoFocus />
                  </Campo>
                  <Campo rotulo="Modalidade">
                    <select className={classeCampo} value={form.modalidade} onChange={(e) => setForm((f) => ({ ...f, modalidade: e.target.value as FormCurso["modalidade"] }))}>
                      <option value="">Escolha</option>
                      <option value="presencial">Presencial</option>
                      <option value="online">Online</option>
                    </select>
                  </Campo>
                  <Campo rotulo="Início">
                    <input type="date" className={classeCampo} value={form.inicio} onChange={(e) => setForm((f) => ({ ...f, inicio: e.target.value }))} />
                  </Campo>
                  <Campo rotulo="Fim">
                    <input type="date" className={classeCampo} value={form.fim} onChange={(e) => setForm((f) => ({ ...f, fim: e.target.value }))} />
                  </Campo>
                  <Campo rotulo="Ano (sem data de início)">
                    <input className={classeCampo} inputMode="numeric" value={form.inicio ? form.inicio.slice(0, 4) : form.ano} disabled={!!form.inicio} onChange={(e) => setForm((f) => ({ ...f, ano: e.target.value }))} />
                  </Campo>
                  <Campo rotulo="Carga horária (h)">
                    <input className={classeCampo} inputMode="decimal" value={form.cargaHoraria} onChange={(e) => setForm((f) => ({ ...f, cargaHoraria: e.target.value }))} />
                  </Campo>
                  <Campo rotulo="Valor da inscrição (R$)">
                    <input className={classeCampo} inputMode="decimal" value={form.valorInscricao} onChange={(e) => setForm((f) => ({ ...f, valorInscricao: e.target.value }))} placeholder="0,00" />
                  </Campo>
                  <Campo rotulo="Despesas de viagem (R$)">
                    <input className={classeCampo} inputMode="decimal" value={form.valorViagem} onChange={(e) => setForm((f) => ({ ...f, valorViagem: e.target.value }))} placeholder="0,00" />
                  </Campo>
                  <Campo rotulo="Nota fiscal">
                    <input className={classeCampo} value={form.notaFiscal} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, notaFiscal: e.target.value }))} />
                  </Campo>
                  <Campo rotulo="Observação" className="sm:col-span-4">
                    <textarea className={classeCampo} rows={2} value={form.observacao} maxLength={1000} onChange={(e) => setForm((f) => ({ ...f, observacao: e.target.value }))} />
                  </Campo>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" className={classeBotaoSecundario} onClick={() => (curso ? (setForm(formDe(curso)), setEditandoCurso(false)) : onFechar())} disabled={ocupado}>
                    Cancelar
                  </button>
                  <button type="button" className={classeBotaoPrimario} onClick={salvarCurso} disabled={ocupado || !form.nome.trim() || !form.modalidade}>
                    {ocupado ? "Gravando…" : curso ? "Salvar treinamento" : "Criar treinamento"}
                  </button>
                </div>
              </div>
            ) : (
              curso && (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted">
                    <span>
                      <Selo texto={curso.modalidade === "presencial" ? "Presencial" : "Online"} tone={curso.modalidade === "presencial" ? "success" : "neutral"} />
                    </span>
                    <span>{curso.inicio ? `${fmtData(curso.inicio)}${curso.fim && curso.fim !== curso.inicio ? ` a ${fmtData(curso.fim)}` : ""}` : `Ano ${curso.ano} (sem data)`}</span>
                    {curso.cargaHoraria != null && <span>Carga horária: {num(curso.cargaHoraria)} h</span>}
                    <span>Inscrição: {moeda(curso.valorInscricao)}</span>
                    {curso.valorViagem > 0 && <span>Viagem: {moeda(curso.valorViagem)}</span>}
                    {curso.notaFiscal && <span>NF {curso.notaFiscal}</span>}
                    {curso.observacao && <span className="basis-full">{curso.observacao}</span>}
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={classeBotaoSecundario} onClick={() => setEditandoCurso(true)} disabled={ocupado}>
                      Editar dados do curso
                    </button>
                    <button type="button" className={classeBotaoPerigo} onClick={() => setConfirmar({ tipo: "curso" })} disabled={ocupado}>
                      Excluir
                    </button>
                  </div>
                </div>
              )
            )}
          </section>
        )}

        {curso && t && (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Horas", `${num(t.horas)} h`],
                ["Custo das horas", moeda(t.custoHoras)],
                ["Valor do curso", moeda(t.valorCurso)],
                ["Investimento", moeda(t.investimento)],
              ].map(([r, v]) => (
                <div key={r} className="rounded-lg border border-border bg-surface px-3 py-2">
                  <p className="text-[11px] text-muted">{r}</p>
                  <p className="font-mono text-lg font-semibold tabular-nums text-foreground">{v}</p>
                </div>
              ))}
            </div>

            <section>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">Participantes ({curso.participantes.length})</h3>
                {!participante && (
                  <button type="button" className={classeBotaoPrimario} onClick={novoParticipante} disabled={ocupado}>
                    Adicionar participante
                  </button>
                )}
              </div>
              {participante && (
                <div className="mb-3">
                  <EditorParticipante curso={curso} inicial={participante} opcoes={opcoes} ocupado={ocupado} onSalvar={salvarParticipante} onCancelar={() => setParticipante(null)} key={participante.id ?? "novo"} />
                </div>
              )}
              {curso.participantes.length === 0 ? (
                <p className="text-sm text-muted">Nenhum participante ainda.</p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-surface-2 text-left text-[11px] uppercase tracking-wide text-muted">
                        <th className="px-3 py-2 font-medium">Colaborador</th>
                        <th className="px-3 py-2 text-right font-medium">Horas</th>
                        <th className="px-3 py-2 text-right font-medium">Valor/hora</th>
                        <th className="px-3 py-2 text-right font-medium">Custo das horas</th>
                        <th className="px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {curso.participantes.map((p) => {
                        const vh = p.valorHoraAjustado ?? p.valorHoraSugerido;
                        const custo = p.horas != null && vh != null ? Math.round(p.horas * vh * 100) / 100 : null;
                        return (
                          <tr key={p.id} className="border-t border-border align-top">
                            <td className="px-3 py-2">
                              <div className="font-medium text-foreground">{p.nome ?? p.chaveColaborador}</div>
                              {p.demitido && <div className="text-[11px] text-warning">Desligado no HCM</div>}
                              {p.observacao && <div className="text-[11px] text-muted">{p.observacao}</div>}
                            </td>
                            <td className={`px-3 py-2 text-right ${mono}`}>{p.horas == null ? <span className="text-warning">falta</span> : num(p.horas)}</td>
                            <td className={`px-3 py-2 text-right ${mono}`}>
                              {vh == null ? <span className="text-warning">falta</span> : moeda(vh)}
                              <div className="text-[11px] font-sans text-muted" title={p.valorHoraOrigem ?? undefined}>
                                {p.valorHoraAjustado != null
                                  ? `informado pelo DHO${p.valorHoraSugerido != null ? ` (sugerido ${moeda(p.valorHoraSugerido)})` : ""}`
                                  : p.valorHoraSugerido != null
                                    ? "sugerido"
                                    : ""}
                              </div>
                            </td>
                            <td className={`px-3 py-2 text-right ${mono}`}>{moeda(custo)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-right">
                              <button
                                type="button"
                                className="mr-3 text-sm text-primary hover:underline disabled:opacity-50"
                                disabled={ocupado || participante != null}
                                onClick={() =>
                                  setParticipante({ id: p.id, colaborador: p.chaveColaborador, horas: paraCampo(p.horas), valorHoraAjustado: paraCampo(p.valorHoraAjustado), observacao: p.observacao ?? "" })
                                }
                              >
                                Editar
                              </button>
                              <button type="button" className="text-sm text-destructive hover:underline disabled:opacity-50" disabled={ocupado} onClick={() => setConfirmar({ tipo: "participante", p })}>
                                Remover
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {confirmar && (
        <Modal open onClose={() => setConfirmar(null)} title={confirmar.tipo === "curso" ? "Excluir treinamento?" : "Remover participante?"} className="max-w-md">
          <p className="text-sm text-foreground">
            {confirmar.tipo === "curso"
              ? `"${curso?.nome}" e ${curso?.participantes.length === 1 ? "o participante" : `os ${curso?.participantes.length ?? 0} participantes`} saem do cadastro e dos indicadores. Não dá para desfazer.`
              : `${confirmar.p.nome ?? "O colaborador"} sai deste treinamento e o custo das horas dele deixa de contar.`}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={classeBotaoSecundario} onClick={() => setConfirmar(null)} disabled={ocupado}>
              Cancelar
            </button>
            <button type="button" className={classeBotaoPerigo} onClick={confirmarExclusao} disabled={ocupado}>
              {ocupado ? "Excluindo…" : confirmar.tipo === "curso" ? "Excluir treinamento" : "Remover"}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

// ─── Tela ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function Treinamentos() {
  const [ano, setAno] = useState(String(anoAtual));
  const [modalidade, setModalidade] = useState("");
  const [aberto, setAberto] = useState<number | "novo" | null>(null);
  const [recarga, setRecarga] = useState(0);
  const anos = useMemo(() => Array.from({ length: anoAtual - 2024 + 2 }, (_, i) => String(anoAtual + 1 - i)), []);
  const params = useMemo(() => ({ ano: ano || undefined, modalidade: modalidade || undefined }), [ano, modalidade]);

  return (
    <div>
      <Cabecalho titulo="Treinamentos">
        Cursos e treinamentos da equipe, presenciais e online, com quem participou e quanto custou: custo das horas (horas × valor/hora) + inscrição + viagem = investimento real. O
        valor/hora vem sugerido do contrato PJ do consultor ou do salário do HCM, e pode ser ajustado. Os números alimentam Pessoas › Treinamento.
      </Cabecalho>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select aria-label="Ano" className={classeFiltro} value={ano} onChange={(e) => setAno(e.target.value)}>
          <option value="">Todos os anos</option>
          {anos.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select aria-label="Modalidade" className={classeFiltro} value={modalidade} onChange={(e) => setModalidade(e.target.value)}>
          <option value="">Presencial e online</option>
          <option value="presencial">Presencial</option>
          <option value="online">Online</option>
        </select>
        <button type="button" className={`${classeBotaoPrimario} ml-auto`} onClick={() => setAberto("novo")}>
          Novo treinamento
        </button>
      </div>

      <ListaServidor<LinhaCurso>
        chave="treinamento.cursos"
        url="/api/treinamento/cursos"
        params={params}
        defs={COLUNAS}
        chaveLinha={(l) => String(l.id)}
        rotulo="treinamentos"
        vazio="Nenhum treinamento com estes filtros."
        pageSize={50}
        recarga={recarga}
        exportavel="treinamento-cursos"
        onLinha={(l) => setAberto(l.id)}
      />
      {aberto != null && <ModalCurso id={aberto === "novo" ? null : aberto} onFechar={() => setAberto(null)} onMudou={() => setRecarga((r) => r + 1)} />}
    </div>
  );
}
