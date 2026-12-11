import axios from "axios";
import { useEffect, useMemo, useState } from "react";
import { ListaServidor } from "../../components/colunas/ListaServidor";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { Modal } from "../../components/ui/Modal";
import { Cabecalho, classeFiltro, FiltroBlocos, fmtData, fmtDataHora, mensagemDe, Selo, SITUACOES, toneDaSituacao, useLista, type OpcaoSimples, type SituacaoCertificacao } from "./comum";

// Treinamento › Certificações: uma linha por pessoa × trilha da Universidade Corporativa Senior, vinda do relatório importado em "Importar da
// Senior". A situação é calculada na hora (vigente, vence em até 60 dias, vencida, por equivalência, reprovada, não concluída); os cartões filtram
// por ela e a linha abre as provas e tentativas. Lista do kit; backend: GET /api/treinamento/certificacoes (routes/treinamento.ts).

interface LinhaCertificacao {
  id: number;
  aluno: string;
  colaborador: string | null;
  vinculoSituacao: string;
  trilha: string;
  bloco: string | null;
  situacao: string;
  validade: string | null;
  diasParaVencer: number | null;
  ultimaTentativaEm: string | null;
  ultimaSituacao: string | null;
  ultimaNota: number | null;
  tentativas: number;
  aproveitamento: number | null;
}

interface Resumo {
  porSituacao: Record<SituacaoCertificacao, number>;
  ultimaImportacao: { importadoEm: string; emitidoEm: string | null; arquivo: string } | null;
  blocos: string[];
}

interface Tentativa {
  id: number;
  numero: number | null;
  nota: number | string | null;
  situacao: string | null;
  realizadaEm: string | null;
  validade: string | null;
}
interface Recurso {
  id: number;
  nome: string;
  nota: number | string | null;
  situacao: string | null;
  validade: string | null;
  tentativas: Tentativa[];
}
type Detalhe = LinhaCertificacao & { recursos: Recurso[] };

const num = (v: number | string | null | undefined) => (v == null || v === "" ? "—" : new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(Number(v)));
const mono = "font-mono text-sm tabular-nums text-foreground";

function textoDias(d: number | null): string {
  if (d == null) return "—";
  if (d < 0) return `vencida há ${-d} ${d === -1 ? "dia" : "dias"}`;
  if (d === 0) return "vence hoje";
  return `${d} ${d === 1 ? "dia" : "dias"}`;
}

const COLUNAS: DefColuna<LinhaCertificacao>[] = [
  {
    nome: "aluno",
    titulo: "Aluno",
    fixa: true,
    largura: 230,
    texto: (l) => l.aluno,
    resumos: ["contagem"],
    render: (l) => (
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-foreground">{l.aluno}</div>
        {l.vinculoSituacao !== "Ativo" && <div className="truncate text-[11px] text-warning">{l.vinculoSituacao === "Sem vínculo" ? "Sem vínculo com o HCM" : "Desligado"}</div>}
      </div>
    ),
  },
  { nome: "colaborador", titulo: "Colaborador (HCM)", largura: 220, ocultaPorPadrao: true, classe: "text-sm text-muted", texto: (l) => l.colaborador, render: (l) => l.colaborador ?? "—" },
  { nome: "vinculoSituacao", titulo: "Vínculo", largura: 110, ocultaPorPadrao: true, classe: "text-sm text-muted", texto: (l) => l.vinculoSituacao, render: (l) => l.vinculoSituacao },
  { nome: "trilha", titulo: "Trilha", largura: 340, quebra: true, classe: "text-sm text-foreground", texto: (l) => l.trilha, render: (l) => l.trilha },
  { nome: "bloco", titulo: "Bloco", largura: 200, quebra: true, classe: "text-sm text-muted", texto: (l) => l.bloco, render: (l) => l.bloco ?? "—" },
  { nome: "situacao", titulo: "Situação", largura: 150, texto: (l) => l.situacao, render: (l) => <Selo texto={l.situacao} tone={toneDaSituacao(l.situacao)} /> },
  { nome: "validade", titulo: "Validade", largura: 110, classe: mono, render: (l) => fmtData(l.validade) },
  {
    nome: "diasParaVencer",
    titulo: "Vence em",
    direita: true,
    largura: 140,
    dica: "Dias até a validade (hoje de Brasília)",
    classe: (l) => `font-mono text-sm tabular-nums ${l.diasParaVencer != null && l.diasParaVencer < 0 ? "text-destructive" : l.diasParaVencer != null && l.diasParaVencer <= 60 ? "text-warning" : "text-foreground"}`,
    render: (l) => textoDias(l.diasParaVencer),
  },
  { nome: "ultimaTentativaEm", titulo: "Última prova", largura: 120, classe: mono, render: (l) => fmtData(l.ultimaTentativaEm) },
  { nome: "ultimaSituacao", titulo: "Resultado", largura: 170, classe: "text-sm text-muted", texto: (l) => l.ultimaSituacao, render: (l) => l.ultimaSituacao ?? "—" },
  { nome: "ultimaNota", titulo: "Nota", direita: true, largura: 80, classe: mono, render: (l) => num(l.ultimaNota) },
  { nome: "tentativas", titulo: "Tentativas", direita: true, largura: 100, classe: mono, resumos: ["soma"], render: (l) => String(l.tentativas) },
  { nome: "aproveitamento", titulo: "Aproveitamento", direita: true, largura: 130, ocultaPorPadrao: true, classe: mono, render: (l) => (l.aproveitamento == null ? "—" : `${num(l.aproveitamento)}%`) },
];

function ModalDetalhe({ id, onFechar }: { id: number; onFechar: () => void }) {
  const [d, setD] = useState<Detalhe | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    axios
      .get<Detalhe>(`/api/treinamento/certificacoes/${id}`)
      .then((r) => setD(r.data))
      .catch((e) => setErro(mensagemDe(e, "Não foi possível carregar a certificação")));
  }, [id]);

  return (
    <Modal open onClose={onFechar} title={d?.trilha ?? "Certificação"} subtitulo={d ? `${d.aluno}${d.colaborador && d.colaborador !== d.aluno ? ` · ${d.colaborador}` : ""}` : undefined} className="max-w-3xl">
      {erro && <p className="text-sm text-destructive">{erro}</p>}
      {!d && !erro && <p className="text-sm text-muted">Carregando…</p>}
      {d && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <Selo texto={d.situacao} tone={toneDaSituacao(d.situacao)} />
            <span className="text-muted">
              Validade: <span className="font-mono text-foreground">{fmtData(d.validade)}</span>
            </span>
            {d.diasParaVencer != null && <span className="text-muted">{textoDias(d.diasParaVencer)}</span>}
            {d.aproveitamento != null && <span className="text-muted">Aproveitamento: {num(d.aproveitamento)}%</span>}
          </div>
          {d.recursos.length === 0 && <p className="text-sm text-muted">O relatório não traz provas para esta trilha.</p>}
          {d.recursos.map((r) => (
            <div key={r.id} className="rounded-md border border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-2">
                <span className="text-sm font-medium text-foreground">{r.nome}</span>
                <span className="text-xs text-muted">
                  {r.situacao ?? "—"} · nota {num(r.nota)} · validade {fmtData(r.validade)}
                </span>
              </div>
              {r.tentativas.length === 0 ? (
                <p className="px-3 py-2 text-xs text-muted">Sem tentativas registradas.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-muted">
                      <th className="px-3 py-1.5 font-medium">Nº</th>
                      <th className="px-3 py-1.5 font-medium">Data</th>
                      <th className="px-3 py-1.5 font-medium">Situação</th>
                      <th className="px-3 py-1.5 text-right font-medium">Nota</th>
                      <th className="px-3 py-1.5 font-medium">Validade</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.tentativas.map((t) => (
                      <tr key={t.id} className="border-t border-border">
                        <td className="px-3 py-1.5 font-mono tabular-nums">{t.numero ?? "—"}</td>
                        <td className="px-3 py-1.5 font-mono tabular-nums">{fmtData(t.realizadaEm)}</td>
                        <td className="px-3 py-1.5">{t.situacao ?? "—"}</td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums">{num(t.nota)}</td>
                        <td className="px-3 py-1.5 font-mono tabular-nums">{fmtData(t.validade)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function Certificacoes() {
  const alunos = useLista<OpcaoSimples>("/api/treinamento/alunos");
  const trilhas = useLista<OpcaoSimples>("/api/treinamento/trilhas");
  const [situacoes, setSituacoes] = useState<SituacaoCertificacao[]>([]);
  const [alunoId, setAlunoId] = useState("");
  const [trilhaId, setTrilhaId] = useState("");
  const [bloco, setBloco] = useState("");
  const [removidas, setRemovidas] = useState(false);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [aberta, setAberta] = useState<number | null>(null);

  useEffect(() => {
    axios
      .get<Resumo>("/api/treinamento/certificacoes-resumo", { params: { alunoId: alunoId || undefined, trilhaId: trilhaId || undefined, bloco: bloco || undefined } })
      .then((r) => setResumo(r.data))
      .catch(() => setResumo(null));
  }, [alunoId, trilhaId, bloco]);

  const params = useMemo(
    () => ({ situacao: situacoes.length ? situacoes.join(",") : undefined, alunoId: alunoId || undefined, trilhaId: trilhaId || undefined, bloco: bloco || undefined, removidas: removidas ? "1" : undefined }),
    [situacoes, alunoId, trilhaId, bloco, removidas]
  );
  const alternar = (s: SituacaoCertificacao) => setSituacoes((a) => (a.includes(s) ? a.filter((x) => x !== s) : [...a, s]));

  return (
    <div>
      <Cabecalho titulo="Certificações">
        Certificações da equipe na Universidade Corporativa Senior, por pessoa e trilha. A validade é a maior entre as provas aprovadas; "Vence em breve" é até 60 dias. Os chips filtram
        pelo bloco da matriz de badges ("Sem bloco" = trilha que não está em nenhum badge); clique num cartão para filtrar pela situação e numa linha para ver as
        provas e tentativas.
        {resumo?.ultimaImportacao && (
          <>
            {" "}
            Dados do relatório {resumo.ultimaImportacao.emitidoEm ? `emitido em ${fmtDataHora(resumo.ultimaImportacao.emitidoEm)}` : resumo.ultimaImportacao.arquivo}, importado em{" "}
            {fmtDataHora(resumo.ultimaImportacao.importadoEm)}.
          </>
        )}
      </Cabecalho>

      {resumo && !resumo.ultimaImportacao && (
        <p className="mb-4 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">Nenhum relatório importado ainda. Use "Importar da Senior" no menu Treinamento.</p>
      )}

      <FiltroBlocos blocos={resumo?.blocos ?? []} valor={bloco} onChange={setBloco} semBloco />

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {SITUACOES.map((s) => {
          const ativo = situacoes.includes(s.codigo);
          return (
            <button
              key={s.codigo}
              type="button"
              onClick={() => alternar(s.codigo)}
              aria-pressed={ativo}
              className={`rounded-lg border px-3 py-2.5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${ativo ? "border-primary bg-primary/10" : "border-border bg-surface hover:bg-surface-2"}`}
            >
              <p className="text-[11px] text-muted">{s.rotulo}</p>
              <p className="font-mono text-xl font-semibold tabular-nums text-foreground">{resumo?.porSituacao[s.codigo] ?? "—"}</p>
            </button>
          );
        })}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select aria-label="Aluno" className={classeFiltro} value={alunoId} onChange={(e) => setAlunoId(e.target.value)}>
          <option value="">Todos os alunos</option>
          {alunos.map((a) => (
            <option key={a.id} value={a.id}>
              {a.nome}
            </option>
          ))}
        </select>
        <select aria-label="Trilha" className={`${classeFiltro} max-w-md`} value={trilhaId} onChange={(e) => setTrilhaId(e.target.value)}>
          <option value="">Todas as trilhas</option>
          {trilhas.map((t) => (
            <option key={t.id} value={t.id}>
              {t.nome}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={removidas} onChange={(e) => setRemovidas(e.target.checked)} />
          Incluir as que saíram do relatório
        </label>
        {situacoes.length > 0 && (
          <button type="button" onClick={() => setSituacoes([])} className="text-sm text-primary underline-offset-2 hover:underline">
            Limpar situação
          </button>
        )}
      </div>

      <ListaServidor<LinhaCertificacao>
        chave="treinamento.certificacoes"
        url="/api/treinamento/certificacoes"
        params={params}
        defs={COLUNAS}
        chaveLinha={(l) => String(l.id)}
        rotulo="certificações"
        vazio="Nenhuma certificação com estes filtros."
        pageSize={50}
        exportavel="treinamento-certificacoes"
        agrupavel
        onLinha={(l) => setAberta(l.id)}
      />
      {aberta != null && <ModalDetalhe id={aberta} onFechar={() => setAberta(null)} />}
    </div>
  );
}
