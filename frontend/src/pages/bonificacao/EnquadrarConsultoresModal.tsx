import axios from "axios";
import { useEffect, useMemo, useState } from "react";
import { classeBotaoPrimario, classeBotaoSecundario, classeCampo, classeRotulo } from "../../components/gestao5s/campos";
import { Avatar } from "../../components/ui/Avatar";
import { Modal } from "../../components/ui/Modal";
import { Spinner } from "../../components/ui/Spinner";
import { fmtData, mensagemDe } from "./comum";
import { AvisoFechavel } from "../../components/ui/AvisoFechavel";

// Gestão de Bonificação › Processos › Enquadrar consultores: o mesmo método do modal "Alocar consultores" do cronograma. O seletor de Departamento começa nos alvos do
// processo (mas aceita qualquer um com time), a lista mostra o time com avatar, e a seleção é ACUMULADA entre departamentos (monta-se um time misto). Vigência e times do
// Kyria são comuns ao lote; os times já vêm sugeridos pelo de-para Departamento x Time Kyria. O servidor grava tudo ou nada.

interface DepartamentoOpcao {
  codemp: number;
  depexe: number;
  rotulo: string;
  doProcesso: boolean;
  timesKyria: string[];
}
export interface ConsultorDoTime {
  codfor: number;
  nome: string;
  fotoUrl: string | null;
  enquadramentoVigente: { inicio: string; fim: string | null } | null;
}
interface TimeKyria {
  id: string;
  name: string;
}
interface ErroDoLote {
  codfor: number;
  nome: string;
  erro: string;
}

const chaveDepartamento = (d: { codemp: number; depexe: number }) => `${d.codemp}-${d.depexe}`;

/** Quem já tem enquadramento vigente neste processo não é marcado de novo (o lote seria recusado por cruzamento de vigência): o ajuste dele é no "Editar". */
export const podeMarcar = (c: ConsultorDoTime) => c.enquadramentoVigente == null;

/** Soma aos times já marcados os do departamento escolhido (de-para Departamento x Time Kyria), só os que existem entre os times ativos. */
export function sugerirTimes(marcados: ReadonlySet<string>, sugeridos: readonly string[], ativos: readonly string[]): Set<string> {
  const doAtivo = new Set(ativos);
  return new Set([...marcados, ...sugeridos.filter((id) => doAtivo.has(id))]);
}

export function EnquadrarConsultoresModal({ processoId, processoNome, vigenciaInicioPadrao, onFechar, onSalvo }: { processoId: number; processoNome: string; vigenciaInicioPadrao: string; onFechar: () => void; onSalvo: (criados: number) => void }) {
  const [departamentos, setDepartamentos] = useState<DepartamentoOpcao[] | null>(null);
  const [times, setTimes] = useState<TimeKyria[]>([]);
  const [chaveSelecionada, setChaveSelecionada] = useState<string | null>(null);
  const [consultores, setConsultores] = useState<ConsultorDoTime[] | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erroLista, setErroLista] = useState<string | null>(null);

  // Seleção ACUMULADA (o consultor inteiro, não um booleano): trocar de departamento troca a lista carregada, e quem marcou gente em um não pode perder ao ir para outro.
  const [marcados, setMarcados] = useState<Record<number, ConsultorDoTime>>({});
  const [inicio, setInicio] = useState(vigenciaInicioPadrao.slice(0, 10));
  const [fim, setFim] = useState("");
  const [obs, setObs] = useState("");
  const [timesSel, setTimesSel] = useState<Set<string>>(new Set());
  const [timesTocados, setTimesTocados] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [errosLote, setErrosLote] = useState<ErroDoLote[]>([]);

  useEffect(() => {
    axios
      .get<{ departamentos: DepartamentoOpcao[] }>(`/api/bonificacao/processos/${processoId}/departamentos-enquadraveis`)
      .then(({ data }) => {
        setDepartamentos(data.departamentos);
        setChaveSelecionada((atual) => atual ?? (data.departamentos[0] ? chaveDepartamento(data.departamentos[0]) : null));
      })
      .catch((e) => {
        setDepartamentos([]);
        setErro(mensagemDe(e, "Não foi possível carregar os departamentos"));
      });
    axios.get<{ times: TimeKyria[] }>("/api/bonificacao/times-kyria").then(({ data }) => setTimes(data.times)).catch(() => undefined);
  }, [processoId]);

  const departamento = useMemo(() => departamentos?.find((d) => chaveDepartamento(d) === chaveSelecionada) ?? null, [departamentos, chaveSelecionada]);

  useEffect(() => {
    if (!departamento) {
      setConsultores(null);
      return;
    }
    let cancelado = false;
    setCarregando(true);
    setErroLista(null);
    axios
      .get<{ consultores: ConsultorDoTime[] }>(`/api/bonificacao/processos/${processoId}/consultores-do-departamento`, { params: { codemp: departamento.codemp, depexe: departamento.depexe } })
      .then(({ data }) => !cancelado && setConsultores(data.consultores))
      .catch((e) => {
        if (cancelado) return;
        setConsultores([]);
        setErroLista(mensagemDe(e, "Falha ao carregar os consultores do departamento"));
      })
      .finally(() => !cancelado && setCarregando(false));
    return () => {
      cancelado = true;
    };
  }, [processoId, departamento]);

  // Times sugeridos pelo departamento escolhido, enquanto a pessoa não mexer nos times à mão (depois disso a escolha dela vale).
  useEffect(() => {
    if (timesTocados || !departamento || times.length === 0) return;
    setTimesSel((atual) => sugerirTimes(atual, departamento.timesKyria, times.map((t) => t.id)));
  }, [departamento, times, timesTocados]);

  const marcadosLista = useMemo(() => Object.values(marcados), [marcados]);

  function alternar(c: ConsultorDoTime) {
    setMarcados((atual) => {
      const proximo = { ...atual };
      if (proximo[c.codfor]) delete proximo[c.codfor];
      else proximo[c.codfor] = c;
      return proximo;
    });
  }
  function alternarTime(id: string) {
    setTimesTocados(true);
    setTimesSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  const podeConfirmar = !salvando && marcadosLista.length > 0 && !!inicio;

  async function confirmar() {
    if (!podeConfirmar) return;
    setSalvando(true);
    setErro(null);
    setErrosLote([]);
    try {
      const { data } = await axios.post<{ criados: number }>(`/api/bonificacao/processos/${processoId}/enquadramentos/lote`, {
        codfors: marcadosLista.map((c) => c.codfor),
        vigenciaInicio: inicio,
        vigenciaFim: fim || null,
        observacao: obs || null,
        timesIds: [...timesSel],
      });
      onSalvo(data.criados);
    } catch (e) {
      const dados = axios.isAxiosError(e) ? (e.response?.data as { erros?: ErroDoLote[] } | undefined) : undefined;
      setErrosLote(dados?.erros ?? []);
      setErro(mensagemDe(e, "Não foi possível enquadrar os consultores"));
      setSalvando(false);
    }
  }

  const selectClass = "w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-[13px] text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <Modal open onClose={onFechar} title="Enquadrar consultores" subtitulo={processoNome} fecharPorFora={false}>
      <div className="space-y-4 text-sm">
        {/* O seletor fica FORA da árvore de estados abaixo, de propósito: se só aparecesse com a lista carregada, escolher um departamento vazio o faria sumir. */}
        {departamentos == null ? (
          <div className="flex items-center justify-center py-6">
            <Spinner className="h-5 w-5" />
          </div>
        ) : departamentos.length === 0 ? (
          <AvisoFechavel className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[12.5px] text-warning">Nenhum departamento com time cadastrado.</AvisoFechavel>
        ) : (
          <label className="block">
            <span className="mb-1 block text-[11.5px] font-medium text-muted">Departamento</span>
            <select value={chaveSelecionada ?? ""} onChange={(e) => setChaveSelecionada(e.target.value || null)} className={selectClass}>
              {departamentos.map((d) => (
                <option key={chaveDepartamento(d)} value={chaveDepartamento(d)}>
                  {d.rotulo}
                  {d.doProcesso ? " (do processo)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}

        {departamento &&
          (carregando ? (
            <div className="flex items-center justify-center py-8">
              <Spinner className="h-5 w-5" />
            </div>
          ) : erroLista ? (
            <AvisoFechavel className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">{erroLista}</AvisoFechavel>
          ) : (consultores?.length ?? 0) === 0 ? (
            <AvisoFechavel className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[12.5px] text-warning">Nenhum consultor no time de {departamento.rotulo}: escolha outro departamento acima.</AvisoFechavel>
          ) : (
            <div>
              <p className="mb-1.5 text-[11.5px] font-medium text-muted">
                Consultores do time
                {/* Contador da seleção ACUMULADA: quem marcou gente em outro departamento não vê esses nomes na lista à vista. */}
                {marcadosLista.length > 0 && <span className="ml-1.5 text-primary">· {marcadosLista.length} selecionado{marcadosLista.length === 1 ? "" : "s"}</span>}
              </p>
              <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-1.5">
                {consultores!.map((c) => {
                  const marcavel = podeMarcar(c);
                  const check = !!marcados[c.codfor];
                  return (
                    <label key={c.codfor} className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 transition ${check ? "bg-primary/5" : marcavel ? "hover:bg-surface-2" : "opacity-60"}`}>
                      <input type="checkbox" checked={check} disabled={!marcavel} onChange={() => alternar(c)} className="h-4 w-4 flex-none accent-primary" />
                      <Avatar nome={c.nome} fotoUrl={c.fotoUrl} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{c.nome}</span>
                      {c.enquadramentoVigente && (
                        <span className="flex-none text-[11.5px] text-muted" title="Já enquadrado neste processo: ajuste a vigência em Editar">
                          já enquadrado desde {fmtData(c.enquadramentoVigente.inicio)}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={classeRotulo} htmlFor="enql-ini">
              Vigência — início
            </label>
            <input id="enql-ini" type="date" className={classeCampo} value={inicio} onChange={(e) => setInicio(e.target.value)} />
          </div>
          <div>
            <label className={classeRotulo} htmlFor="enql-fim">
              Vigência — fim (opcional)
            </label>
            <input id="enql-fim" type="date" className={classeCampo} value={fim} min={inicio} onChange={(e) => setFim(e.target.value)} />
          </div>
        </div>
        <div>
          <p className={classeRotulo}>Times do Kyria que os consultores lideram / atendem (iguais para todos do lote)</p>
          <div className="max-h-36 overflow-y-auto rounded-md border border-border p-2">
            {times.length === 0 && <p className="text-xs text-muted">Nenhum time ativo sincronizado.</p>}
            {times.map((t) => (
              <label key={t.id} className="flex items-center gap-2 py-0.5 text-foreground">
                <input type="checkbox" checked={timesSel.has(t.id)} onChange={() => alternarTime(t.id)} /> {t.name}
              </label>
            ))}
          </div>
          <p className="mt-1 text-[11.5px] text-muted">Sugeridos pelo de-para Departamento x Time Kyria. Diferenças por pessoa: depois, em Editar.</p>
        </div>
        <div>
          <label className={classeRotulo} htmlFor="enql-obs">
            Observação
          </label>
          <input id="enql-obs" className={classeCampo} maxLength={500} value={obs} onChange={(e) => setObs(e.target.value)} />
        </div>

        {erro && (
          <AvisoFechavel className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive" role="alert">
            <p>{erro}</p>
            {errosLote.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {errosLote.map((e) => (
                  <li key={e.codfor}>
                    <b>{e.nome}</b>: {e.erro}
                  </li>
                ))}
              </ul>
            )}
          </AvisoFechavel>
        )}

        <div className="flex justify-end gap-3 border-t border-border pt-3">
          <button type="button" onClick={onFechar} className={classeBotaoSecundario}>
            Cancelar
          </button>
          <button type="button" onClick={confirmar} disabled={!podeConfirmar} className={`${classeBotaoPrimario} flex items-center gap-2`}>
            {salvando && <Spinner className="h-3.5 w-3.5" />}
            {salvando ? "Enquadrando..." : `Enquadrar ${marcadosLista.length || ""} consultor${marcadosLista.length === 1 ? "" : "es"}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
