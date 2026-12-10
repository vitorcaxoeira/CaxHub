import axios from "axios";
import { useEffect, useMemo, useState } from "react";
import { SelectBuscavel, type OpcaoBuscavel } from "../../components/ui/SelectBuscavel";
import { useToast } from "../../components/ui/Toast";
import { Cabecalho, fmtData, mensagemDe, Selo, toneDaSituacao, useLista, type OpcaoSimples } from "./comum";

// Treinamento › Badges: o catálogo da matriz do DHO (Certificações.xlsx, aba "Atualizadas", importada pelo script importar-badges-treinamento.ts):
// bloco → badge → módulo → prova, com a trilha da Universidade Corporativa casada a cada prova. Quem "tem" a prova sai do relatório da Senior (vigente,
// vence em breve ou por equivalência); quem tem todas as provas exigidas completa o badge. Provas "sem liberação" não contam. Prova sem trilha casada
// impede afirmar quem completou: o DHO casa aqui. Backend: GET /api/treinamento/badges e PUT /api/treinamento/badges/provas/:id.

interface Titular {
  alunoId: number;
  nome: string;
  situacao: string;
  situacaoCodigo: string;
  validade: string | null;
}
interface Prova {
  id: number;
  modulo: string | null;
  prova: string;
  semLiberacao: boolean;
  trilha: OpcaoSimples | null;
  titulares: Titular[];
}
interface Badge {
  id: number;
  bloco: string;
  nome: string;
  provas: Prova[];
  provasSemTrilha: number;
  completos: { alunoId: number; nome: string }[];
}

function CasarTrilha({ prova, opcoes, aoSalvar }: { prova: Prova; opcoes: OpcaoBuscavel<number>[]; aoSalvar: () => void }) {
  const { mostrar } = useToast();
  const [editando, setEditando] = useState(false);
  const [salvando, setSalvando] = useState(false);

  async function salvar(trilhaId: number | null) {
    setSalvando(true);
    try {
      await axios.put(`/api/treinamento/badges/provas/${prova.id}`, { trilhaId });
      mostrar(trilhaId == null ? "Trilha desvinculada da prova." : "Trilha vinculada à prova.", "success");
      setEditando(false);
      aoSalvar();
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível salvar a trilha"), "destructive");
    } finally {
      setSalvando(false);
    }
  }

  if (editando)
    return (
      <div className="flex items-center gap-2">
        <SelectBuscavel<number>
          opcoes={opcoes}
          valor={prova.trilha?.id ?? null}
          onChange={(id) => salvar(id)}
          placeholder="Escolha a trilha"
          textoVazio="Nenhuma trilha encontrada"
          placeholderBusca="Buscar trilha..."
          desabilitado={salvando}
          className="min-w-[280px] flex-1"
        />
        {prova.trilha && (
          <button type="button" disabled={salvando} onClick={() => salvar(null)} className="text-xs text-destructive hover:underline">
            Desvincular
          </button>
        )}
        <button type="button" onClick={() => setEditando(false)} className="text-xs text-muted hover:underline">
          Cancelar
        </button>
      </div>
    );
  return (
    <div className="flex items-start gap-2">
      <span className={`text-sm ${prova.trilha ? "text-foreground" : "text-warning"}`}>{prova.trilha?.nome ?? "Sem trilha casada"}</span>
      <button type="button" onClick={() => setEditando(true)} className="shrink-0 text-xs text-primary hover:underline" title="Escolher a trilha da Universidade Corporativa desta prova">
        {prova.trilha ? "Alterar" : "Casar"}
      </button>
    </div>
  );
}

export function Badges() {
  const [badges, setBadges] = useState<Badge[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  const [bloco, setBloco] = useState("");
  const trilhas = useLista<OpcaoSimples>("/api/treinamento/trilhas");
  const opcoes = useMemo<OpcaoBuscavel<number>[]>(() => trilhas.map((t) => ({ value: t.id, grupo: "Trilhas da Universidade Corporativa", rotulo: t.nome })), [trilhas]);

  useEffect(() => {
    axios
      .get<Badge[]>("/api/treinamento/badges")
      .then((r) => {
        setBadges(r.data);
        setErro(null);
      })
      .catch((e) => setErro(mensagemDe(e, "Não foi possível carregar os badges")));
  }, [recarga]);

  const blocos = useMemo(() => [...new Set((badges ?? []).map((b) => b.bloco))], [badges]);
  const visiveis = (badges ?? []).filter((b) => !bloco || b.bloco === bloco);

  return (
    <div>
      <Cabecalho titulo="Badges">
        Catálogo de badges da matriz do DHO: cada badge reúne provas da Universidade Corporativa. Quem tem a prova vem do relatório da Senior (vigente, vence em breve ou por
        equivalência); completa o badge quem tem todas as provas exigidas. Provas sem liberação não contam. Use "Casar" quando a prova da matriz não achou a trilha
        sozinha.
      </Cabecalho>

      {erro && <p className="mb-4 text-sm text-destructive">{erro}</p>}
      {badges && badges.length === 0 && (
        <p className="rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-foreground">
          O catálogo está vazio. Ele é carregado a partir da planilha Certificações.xlsx do DHO (script importar-badges-treinamento).
        </p>
      )}

      {blocos.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {["", ...blocos].map((b) => (
            <button
              key={b || "todos"}
              type="button"
              onClick={() => setBloco(b)}
              aria-pressed={bloco === b}
              className={`rounded-full border px-3 py-1 text-sm transition ${bloco === b ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted hover:bg-surface-2"}`}
            >
              {b || "Todos os blocos"}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-4">
        {visiveis.map((b) => {
          const exigidas = b.provas.filter((p) => !p.semLiberacao).length;
          return (
            <section key={b.id} className="rounded-lg border border-border bg-surface">
              <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-widest text-muted">{b.bloco}</p>
                  <h2 className="text-base font-semibold text-foreground">{b.nome}</h2>
                  <p className="text-xs text-muted">
                    {exigidas} {exigidas === 1 ? "prova exigida" : "provas exigidas"}
                    {b.provasSemTrilha > 0 && <span className="text-warning"> · {b.provasSemTrilha} sem trilha casada: não dá para dizer quem completou</span>}
                  </p>
                </div>
                {b.provasSemTrilha === 0 && exigidas > 0 && (
                  <div className="max-w-md text-right">
                    <p className="text-[11px] text-muted">Completaram ({b.completos.length})</p>
                    <p className="text-sm text-foreground">{b.completos.length ? b.completos.map((c) => c.nome).join(", ") : "Ninguém ainda"}</p>
                  </div>
                )}
              </header>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-muted">
                      <th className="px-4 py-2 font-medium">Módulo / prova</th>
                      <th className="px-4 py-2 font-medium">Trilha da Universidade</th>
                      <th className="px-4 py-2 font-medium">Quem tem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.provas.map((p) => (
                      <tr key={p.id} className="border-t border-border align-top">
                        <td className="w-1/4 px-4 py-2">
                          {p.modulo && <div className="text-[11px] text-muted">{p.modulo}</div>}
                          <div className="text-foreground">{p.prova}</div>
                          {p.semLiberacao && <div className="text-[11px] text-muted">Sem liberação (não conta para o badge)</div>}
                        </td>
                        <td className="w-1/3 px-4 py-2">
                          <CasarTrilha prova={p} opcoes={opcoes} aoSalvar={() => setRecarga((n) => n + 1)} />
                        </td>
                        <td className="px-4 py-2">
                          {p.titulares.length === 0 ? (
                            <span className="text-muted">{p.trilha ? "Ninguém" : "—"}</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {p.titulares.map((t) => (
                                <span key={t.alunoId} title={`${t.situacao}${t.validade ? ` · validade ${fmtData(t.validade)}` : ""}`}>
                                  <Selo texto={t.nome} tone={toneDaSituacao(t.situacaoCodigo)} />
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
