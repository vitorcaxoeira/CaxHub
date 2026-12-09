import axios from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Aviso, GradeKpis, Kpi, Painel, Tabela } from "../../components/rh/blocos";
import { BarrasH, Colunas, GradeDePaineis } from "../../components/rh/graficos";
import { fmtData, fmtDataHora, fmtDec, fmtInt } from "../../components/rh/formato";
import { Skeleton } from "../../components/ui/Skeleton";
import { cn } from "../../lib/cn";

interface Etapa {
  id: string;
  nome: string | null;
  ordem: number | null;
  tipo: string | null;
}

interface Vaga {
  id: string;
  codigo: number;
  titulo: string;
  local: string | null;
  situacao: string;
  motivo: string | null;
  solicitante: string | null;
  recrutador: string | null;
  cargo: string | null;
  empresa: string | null;
  filial: string | null;
  departamento: string | null;
  vagas: number;
  preenchidas: number;
  inscritos: number;
  triados: number;
  sla: string | null;
  naoLidas: number;
  diasSuspensa: number | null;
  pcd: boolean;
  bancoTalentos: boolean;
  abertaEm: string | null;
  admissaoPrevista: string | null;
  concluidaEm: string | null;
  diasEmAberto: number | null;
  etapas: Etapa[];
  semDetalhe: boolean;
  removidaEmSenior: boolean;
  suspensoes: { quando: string | null; suspensa: boolean; tipo: string | null; comentario: string | null }[];
}

interface Requisicao {
  id: string;
  solicitante: string | null;
  cargo: string | null;
  motivo: string | null;
  status: string | null;
  criadaEm: string | null;
  sequenciaVaga: number | null;
}

interface RespostaRecrutamento {
  sincronizadoEm: string | null;
  kpis: {
    vagasAbertas: number;
    aumentoQuadro: number | null;
    substituicao: number | null;
    curriculos: number | null;
    curriculosIncompletos: number | null;
    posicoesEmAberto: number;
    inscritosNasAbertas: number;
    tempoMedioDeVagaFechadaDias: number | null;
    totalDeVagas: number;
    dataDaFoto: string | null;
  };
  porSituacao: Record<string, number>;
  indicadoresMes: { ano: number; mes: number; abertas: number; fechadas: number; canceladas: number; saldo: number }[];
  tempoContratacao: { inicio: string; fim: string; rotulo: string; dias: number }[];
  fotos: { data: string; vagasAbertas: number; curriculos: number; curriculosIncompletos: number; emAndamento: number; suspensas: number }[];
  vagas: Vaga[];
  requisicoes: Requisicao[];
}

const SITUACOES: { valor: string; rotulo: string; cor: "primary" | "warning" | "success" | "destructive" }[] = [
  { valor: "IN_PROGRESS", rotulo: "Em andamento", cor: "primary" },
  { valor: "SUSPENDED", rotulo: "Suspensas", cor: "warning" },
  { valor: "FINALIZED", rotulo: "Concluídas", cor: "success" },
  { valor: "CANCELED", rotulo: "Canceladas", cor: "destructive" },
];
const ROTULO_SITUACAO = Object.fromEntries(SITUACOES.map((s) => [s.valor, s.rotulo]));

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

function useRecrutamento() {
  const [dados, setDados] = useState<RespostaRecrutamento | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const buscar = useCallback(() => {
    setCarregando(true);
    axios
      .get<RespostaRecrutamento>("/api/rh/recrutamento")
      .then(({ data }) => {
        setDados(data);
        setErro(null);
      })
      .catch((e) => setErro(axios.isAxiosError(e) ? e.response?.data?.error ?? e.message : "Falha ao carregar"))
      .finally(() => setCarregando(false));
  }, []);
  useEffect(buscar, [buscar]);
  return { dados, carregando, erro };
}

export function Recrutamento() {
  const { dados: d, carregando, erro } = useRecrutamento();
  const [situacao, setSituacao] = useState<string>("IN_PROGRESS");
  const [aberta, setAberta] = useState<string | null>(null);

  const vagas = useMemo(() => (d?.vagas ?? []).filter((v) => !v.removidaEmSenior), [d]);
  const daSituacao = useMemo(() => vagas.filter((v) => v.situacao === situacao), [vagas, situacao]);
  const detalhe = useMemo(() => vagas.find((v) => v.id === aberta) ?? null, [vagas, aberta]);
  const k = d?.kpis;
  const vazio = !!d && d.vagas.length === 0 && d.indicadoresMes.length === 0 && !k?.dataDaFoto;

  return (
    <div className="space-y-5">
      <header>
        <p className="font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Pessoas</p>
        <h1 className="font-display text-2xl font-bold text-foreground">Recrutamento</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Quantas vagas estão abertas, quanto tempo levam para ser preenchidas e onde cada uma está parada? Dados do Recrutamento e Seleção da Senior X.
        </p>
      </header>

      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {d && (
        <Aviso tom="info">
          {d.sincronizadoEm ? <>Última leitura da Senior X: {fmtDataHora(d.sincronizadoEm)}. </> : null}
          Os números vêm de uma cópia local, atualizada todo dia pela integração.{" "}
          <Link to="/admin/sincronizacao-seniorx" className="font-medium text-primary underline underline-offset-2">
            Ver integração
          </Link>
        </Aviso>
      )}
      {vazio && <Aviso tom="alerta">Ainda não há dados da Senior X. Rode as sincronizações na tela de integração.</Aviso>}

      <div className={cn("space-y-5 transition-opacity", carregando && d && "opacity-60")}>
        {!d && carregando ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-24" />
              ))}
            </div>
            <Skeleton className="h-72" />
          </div>
        ) : d && k ? (
          <>
            <GradeKpis colunas={4}>
              <Kpi
                rotulo="Vagas abertas"
                valor={fmtInt(k.vagasAbertas)}
                sub={k.aumentoQuadro != null && k.substituicao != null ? `${fmtInt(k.aumentoQuadro)} aumento de quadro · ${fmtInt(k.substituicao)} substituição` : undefined}
                ajuda="Vagas em andamento na Senior X (cartão do Analytics, lido uma vez por dia). Aumento de quadro e substituição somam o total."
              />
              <Kpi
                rotulo="Posições a preencher"
                valor={fmtInt(k.posicoesEmAberto)}
                sub={`${fmtInt(k.inscritosNasAbertas)} inscritos nas vagas abertas`}
                ajuda="Soma de (posições − preenchidas) das vagas em andamento e suspensas."
              />
              <Kpi
                rotulo="Currículos cadastrados"
                valor={fmtInt(k.curriculos)}
                sub={k.curriculosIncompletos != null ? `${fmtInt(k.curriculosIncompletos)} incompletos` : undefined}
                ajuda="Banco de currículos da Senior X no dia da última leitura."
              />
              <Kpi
                rotulo="Tempo médio de vaga concluída"
                valor={k.tempoMedioDeVagaFechadaDias != null ? `${fmtDec(k.tempoMedioDeVagaFechadaDias, 0)} dias` : "—"}
                sub={`${fmtInt(d.porSituacao.FINALIZED ?? 0)} vagas concluídas`}
                ajuda="Média de dias entre a abertura e a conclusão das vagas concluídas que ainda existem na Senior X."
              />
            </GradeKpis>

            <GradeDePaineis colunas={2}>
              <Painel titulo="Vagas por situação" descricao={`${fmtInt(k.totalDeVagas)} vagas no total`}>
                <BarrasH
                  itens={SITUACOES.map((s) => ({ rotulo: s.rotulo, valor: d.porSituacao[s.valor] ?? 0, cor: s.cor }))}
                  linhasVisiveis={4}
                  aoClicar={(item) => {
                    const s = SITUACOES.find((x) => x.rotulo === item.rotulo);
                    return s ? () => setSituacao(s.valor) : undefined;
                  }}
                />
              </Painel>
              <Painel
                titulo="Vagas abertas e concluídas por mês"
                descricao="Últimos 12 meses (a Senior recalcula os 12 meses a cada leitura)"
                ajuda="Abertas, concluídas e canceladas no mês, como no Analytics da Senior X."
              >
                <Colunas
                  pontos={d.indicadoresMes.map((i) => ({ rotulo: `${MESES[i.mes - 1]}/${String(i.ano).slice(2)}`, valores: [i.abertas, i.fechadas, i.canceladas] }))}
                  series={[
                    { nome: "Abertas", cor: "primary" },
                    { nome: "Concluídas", cor: "success" },
                    { nome: "Canceladas", cor: "destructive" },
                  ]}
                />
              </Painel>
              <Painel titulo="Tempo médio de contratação" descricao="Dias, por trimestre" ajuda="Tempo médio entre a abertura da vaga e a contratação, calculado pela Senior X.">
                <Colunas
                  pontos={d.tempoContratacao.map((t) => ({ rotulo: t.rotulo, valores: [t.dias] }))}
                  series={[{ nome: "Dias", cor: "primary", formato: (v) => `${fmtDec(v, 0)} dias` }]}
                  formato={(v) => fmtDec(v, 0)}
                  formatoEsquerdo={(v) => fmtDec(v, 0)}
                />
              </Painel>
              <Painel
                titulo="Vagas abertas ao longo do tempo"
                descricao="Foto diária guardada pelo CaxHub (a Senior X não guarda histórico)"
              >
                {d.fotos.length < 2 ? (
                  <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted">
                    O histórico começa a aparecer a partir da segunda leitura diária.
                  </p>
                ) : (
                  <Colunas
                    pontos={d.fotos.map((f) => ({ rotulo: fmtData(f.data).slice(0, 5), valores: [f.vagasAbertas] }))}
                    series={[{ nome: "Vagas abertas", cor: "primary" }]}
                  />
                )}
              </Painel>
            </GradeDePaineis>

            <Painel
              titulo="Vagas"
              descricao="Clique em uma vaga para ver as etapas e as suspensões."
              acao={
                <div className="flex flex-wrap gap-1.5">
                  {SITUACOES.map((s) => (
                    <button
                      key={s.valor}
                      type="button"
                      onClick={() => setSituacao(s.valor)}
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-[12px] font-medium",
                        situacao === s.valor ? "border-primary bg-primary/10 text-primary" : "border-border text-muted hover:border-primary/60",
                      )}
                    >
                      {s.rotulo} · {fmtInt(d.porSituacao[s.valor] ?? 0)}
                    </button>
                  ))}
                </div>
              }
            >
              <Tabela<Vaga>
                chave="rh.recrutamento.vagas"
                linhas={daSituacao}
                vazio="Nenhuma vaga nesta situação."
                colunas={[
                  {
                    nome: "titulo",
                    titulo: "Vaga",
                    tipo: "texto",
                    valor: (v) => `${v.codigo} ${v.titulo}`,
                    render: (v) => (
                      <button type="button" onClick={() => setAberta(v.id === aberta ? null : v.id)} className="text-left font-medium text-primary hover:underline">
                        {v.codigo} · {v.titulo}
                      </button>
                    ),
                  },
                  { nome: "motivo", titulo: "Motivo", tipo: "texto", render: (v) => v.motivo ?? "—" },
                  { nome: "solicitante", titulo: "Solicitante", tipo: "texto", render: (v) => v.solicitante ?? "—" },
                  { nome: "recrutador", titulo: "Recrutador", tipo: "texto", render: (v) => v.recrutador ?? "—" },
                  { nome: "departamento", titulo: "Departamento", tipo: "texto", render: (v) => v.departamento ?? "—" },
                  { nome: "filial", titulo: "Filial", tipo: "texto", render: (v) => v.filial ?? v.local ?? "—" },
                  { nome: "vagas", titulo: "Posições", tipo: "inteiro", alinhar: "dir", render: (v) => fmtInt(v.vagas) },
                  { nome: "preenchidas", titulo: "Preenchidas", tipo: "inteiro", alinhar: "dir", render: (v) => fmtInt(v.preenchidas) },
                  { nome: "inscritos", titulo: "Inscritos", tipo: "inteiro", alinhar: "dir", render: (v) => fmtInt(v.inscritos) },
                  { nome: "triados", titulo: "Triados", tipo: "inteiro", alinhar: "dir", render: (v) => fmtInt(v.triados) },
                  { nome: "abertaEm", titulo: "Aberta em", tipo: "data", alinhar: "dir", render: (v) => fmtData(v.abertaEm) },
                  { nome: "concluidaEm", titulo: "Concluída em", tipo: "data", alinhar: "dir", render: (v) => fmtData(v.concluidaEm) },
                  {
                    nome: "diasEmAberto",
                    titulo: "Dias",
                    tipo: "inteiro",
                    alinhar: "dir",
                    render: (v) => (v.diasEmAberto != null ? fmtInt(v.diasEmAberto) : "—"),
                    formatarResumo: (x) => fmtDec(x, 0),
                  },
                  { nome: "sla", titulo: "SLA", tipo: "texto", render: (v) => v.sla ?? "—" },
                ]}
              />
            </Painel>

            {detalhe && (
              <Painel
                titulo={`${detalhe.codigo} · ${detalhe.titulo}`}
                descricao={`${ROTULO_SITUACAO[detalhe.situacao] ?? detalhe.situacao}${detalhe.cargo ? ` · ${detalhe.cargo}` : ""}${detalhe.empresa ? ` · ${detalhe.empresa}` : ""}`}
                acao={
                  <button type="button" onClick={() => setAberta(null)} className="rounded-md border border-border px-2.5 py-1 text-[12px] text-muted hover:border-primary/60">
                    Fechar
                  </button>
                }
              >
                {detalhe.semDetalhe && <Aviso tom="alerta">O detalhe desta vaga não pôde ser lido na última sincronização: só os dados da lista estão aqui.</Aviso>}
                <div className="mt-3 grid gap-5 lg:grid-cols-2">
                  <div>
                    <h3 className="mb-2 font-mono text-[10px] font-medium uppercase tracking-wider text-muted">Etapas do processo</h3>
                    {detalhe.etapas.length ? (
                      <ol className="space-y-1 text-[13px]">
                        {detalhe.etapas.map((e, i) => (
                          <li key={e.id} className="flex items-center gap-2 rounded-md border border-border/60 px-2.5 py-1.5">
                            <span className="w-5 text-right font-mono text-[11px] text-muted">{e.ordem ?? i + 1}</span>
                            <span className="text-foreground">{e.nome ?? "(sem nome)"}</span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="text-sm text-muted">Sem etapas lidas para esta vaga.</p>
                    )}
                    <p className="mt-2 text-[12px] text-muted">Candidatos por etapa ainda não são lidos (a Senior X exige permissão extra para essa consulta).</p>
                  </div>
                  <div>
                    <h3 className="mb-2 font-mono text-[10px] font-medium uppercase tracking-wider text-muted">Suspensões e retomadas</h3>
                    {detalhe.suspensoes.length ? (
                      <ul className="space-y-1 text-[13px]">
                        {detalhe.suspensoes.map((s, i) => (
                          <li key={i} className="rounded-md border border-border/60 px-2.5 py-1.5">
                            <span className={cn("font-medium", s.suspensa ? "text-warning" : "text-success")}>{s.suspensa ? "Suspensa" : "Retomada"}</span>
                            <span className="text-muted"> em {fmtData(s.quando)}</span>
                            {s.comentario && <p className="mt-0.5 text-[12px] text-muted">{s.comentario}</p>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted">Esta vaga nunca foi suspensa.</p>
                    )}
                    {detalhe.diasSuspensa != null && detalhe.diasSuspensa > 0 && <p className="mt-2 text-[12px] text-muted">{fmtInt(detalhe.diasSuspensa)} dias suspensa no total.</p>}
                  </div>
                </div>
              </Painel>
            )}

            <Painel titulo="Requisições de pessoal" descricao="Pedidos de contratação feitos pelos gestores na Senior X.">
              <Tabela<Requisicao>
                chave="rh.recrutamento.requisicoes"
                linhas={d.requisicoes}
                vazio="Nenhuma requisição lida."
                colunas={[
                  { nome: "cargo", titulo: "Cargo", tipo: "texto", render: (r) => r.cargo ?? "—" },
                  { nome: "solicitante", titulo: "Solicitante", tipo: "texto", render: (r) => r.solicitante ?? "—" },
                  { nome: "motivo", titulo: "Motivo", tipo: "texto", render: (r) => r.motivo ?? "—" },
                  { nome: "status", titulo: "Status", tipo: "texto", render: (r) => r.status ?? "—" },
                  { nome: "criadaEm", titulo: "Criada em", tipo: "data", alinhar: "dir", render: (r) => fmtData(r.criadaEm) },
                  { nome: "sequenciaVaga", titulo: "Vaga", tipo: "inteiro", alinhar: "dir", render: (r) => (r.sequenciaVaga != null ? fmtInt(r.sequenciaVaga) : "—") },
                ]}
              />
            </Painel>
          </>
        ) : null}
      </div>
    </div>
  );
}
