import axios from "axios";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Aviso, GradeKpis, Kpi, PaginaRh, Painel, Tabela } from "../../components/rh/blocos";
import type { FiltroRhOcultavel } from "../../components/rh/filtroStore";
import { BarrasH, Colunas, GradeDePaineis, Rosca } from "../../components/rh/graficos";
import { fmtData, fmtDataHora, fmtDec, fmtInt, fmtPct } from "../../components/rh/formato";
import { ModalOrigemRh, usePedidoDeOrigem } from "../../components/rh/ModalOrigemRh";
import { TIPOS_RECRUTAMENTO } from "../../components/rh/origem/recrutamento";
import { RespostaBase, useRh } from "../../components/rh/useRh";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";
import { CONTROLE } from "../../components/ui/estilos";
import { cn } from "../../lib/cn";

// Pessoas › Recrutamento: vagas da Senior X (espelho seniorx_*) com os indicadores da planilha "Indicadores DHO" (abas R&S e Apresentação R&S)
// e o complemento que o DHO preenche por vaga (propostas, indicação, vaga interna, admitido). Os números abrem os dados de origem em modal.

interface Vaga {
  id: string;
  codigo: number;
  titulo: string;
  local: string | null;
  situacao: string;
  situacaoRotulo: string;
  motivo: string;
  solicitante: string | null;
  recrutador: string | null;
  cargo: string | null;
  empresa: string | null;
  filial: string | null;
  departamento: string;
  vagas: number;
  preenchidas: number;
  inscritos: number;
  triados: number;
  sla: string;
  diasSuspensa: number | null;
  abertaEm: string | null;
  concluidaEm: string | null;
  admissaoPrevista: string | null;
  dias: number | null;
  etapas: { id: string; nome: string | null; ordem: number | null; tipo: string | null }[];
  semDetalhe: boolean;
  suspensoes: { quando: string | null; suspensa: boolean; tipo: string | null; comentario: string | null }[];
  propostasFeitas: number | null;
  propostasAceitas: number | null;
  indicacaoInterna: boolean | null;
  preenchidaInternamente: boolean | null;
  observacao: string | null;
  admitidoNumcad: number | null;
  admitidoNome: string | null;
  admitidoEm: string | null;
  admitidoDemissao: string | null;
  permanencia: string | null;
}

interface Item {
  rotulo: string;
  valor: number;
}

interface RespostaRecrutamento extends RespostaBase {
  /** O backend devolve o filtro aplicado inteiro; a aba "Sem complemento" usa o período. */
  filtro: RespostaBase["filtro"] & { de: string; ate: string };
  sincronizadoEm: string | null;
  kpis: {
    emAberto: number;
    emAbertoSuspensas: number;
    abertas: number;
    concluidas: number;
    canceladas: number;
    tempoMedioDias: number | null;
    propostasFeitas: number;
    propostasAceitas: number;
    taxaAceite: number | null;
    vagasComPropostas: number;
    permanencia: number | null;
    permanenciaBase: number;
    emExperiencia: number;
    curriculos: number | null;
    curriculosIncompletos: number | null;
    dataDaFoto: string | null;
    semComplemento: number;
  };
  porSituacao: Item[];
  porMotivo: Item[];
  indicacao: Item[];
  interna: Item[];
  permanencia: Item[];
  porMes: { mes: string; rotulo: string; abertas: number; concluidas: number; canceladas: number }[];
  tempoPorVaga: { id: string; rotulo: string; dias: number }[];
  diasEmAberto: { id: string; rotulo: string; dias: number; situacao: string }[];
  tempoContratacao: { inicio: string; fim: string; rotulo: string; dias: number }[];
  fotos: { data: string; vagasAbertas: number; curriculos: number }[];
  vagas: Vaga[];
  requisicoes: { id: string; solicitante: string | null; cargo: string | null; motivo: string; status: string | null; criadaEm: string | null; sequenciaVaga: number | null }[];
}

const SITUACOES = [
  { valor: "IN_PROGRESS", rotulo: "Em andamento" },
  { valor: "SUSPENDED", rotulo: "Suspensas" },
  { valor: "FINALIZED", rotulo: "Concluídas" },
  { valor: "CANCELED", rotulo: "Canceladas" },
];
const STATUS_REQUISICAO: Record<string, string> = { APPROVED: "Aprovada", IN_APPROVAL: "Em aprovação", REPROVED: "Reprovada", CANCELED: "Cancelada" };

const fmtDias = (v: number | null | undefined) => (v == null ? "—" : `${fmtDec(v, 0)} dias`);
const simNao = (v: boolean | null) => (v == null ? "—" : v ? "Sim" : "Não");
/** Mesma regra do backend (kpis.semComplemento): sem propostas, sem indicação e sem admitido. */
const temComplemento = (v: Vaga) => v.propostasFeitas != null || v.indicacaoInterna != null || v.admitidoNumcad != null;
/** Aba das vagas concluídas no período que ainda esperam o complemento do DHO. */
const PENDENTES = "PENDENTES";

/** Vaga não tem tipo de colaborador, situação de cadastro nem centro de custo do HCM: esses filtros somem da barra nesta tela. */
const FILTROS_QUE_NAO_SE_APLICAM: readonly FiltroRhOcultavel[] = ["tipcol", "situacao", "ccu"];

export function Recrutamento() {
  const { dados: d, carregando, erro, recarregar } = useRh<RespostaRecrutamento>("recrutamento");
  const { pedido, abrir, porGrupo, fechar } = usePedidoDeOrigem();
  const [situacao, setSituacao] = useState("FINALIZED");
  const [vagaAberta, setVagaAberta] = useState<string | null>(null);
  const tabelaVagas = useRef<HTMLDivElement>(null);

  const pendentes = useMemo(
    () =>
      (d?.vagas ?? []).filter(
        (v) => v.situacao === "FINALIZED" && v.concluidaEm != null && v.concluidaEm >= d!.filtro.de && v.concluidaEm <= d!.filtro.ate && !temComplemento(v),
      ),
    [d],
  );
  const daSituacao = useMemo(() => (situacao === PENDENTES ? pendentes : (d?.vagas ?? []).filter((v) => v.situacao === situacao)), [d, situacao, pendentes]);
  const contagemSituacao = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of d?.vagas ?? []) m.set(v.situacao, (m.get(v.situacao) ?? 0) + 1);
    return m;
  }, [d]);
  const irParaPendentes = () => {
    setSituacao(PENDENTES);
    tabelaVagas.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const vaga = useMemo(() => d?.vagas.find((v) => v.id === vagaAberta) ?? null, [d, vagaAberta]);
  const k = d?.kpis;
  const porRotulo = (lista: { id: string; rotulo: string }[]) => (i: { rotulo: string }) => {
    const achada = lista.find((x) => x.rotulo === i.rotulo);
    return achada ? () => setVagaAberta(achada.id) : undefined;
  };

  return (
    <PaginaRh
      titulo="Recrutamento"
      pergunta="Quantas vagas abrimos e fechamos, quanto tempo cada uma leva, de onde vêm os contratados e quantos ficam depois da experiência?"
      resposta={d}
      carregando={carregando}
      erro={erro}
      filtrosOcultos={FILTROS_QUE_NAO_SE_APLICAM}
    >
      {d && k && (
        <>
          <Aviso tom="info">
            Vagas do Recrutamento e Seleção da Senior X{d.sincronizadoEm ? `, lidas em ${fmtDataHora(d.sincronizadoEm)}` : ""}. Local e cargo valem pelo nome: o
            departamento e o cargo da vaga na Senior X comparados com o cadastro do HCM.{" "}
            <Link to="/admin/sincronizacao-seniorx" className="font-medium text-primary underline underline-offset-2">
              Ver integração
            </Link>
          </Aviso>
          {k.semComplemento > 0 && (
            <Aviso tom="alerta">
              {k.semComplemento === 1 ? "1 vaga concluída" : `${k.semComplemento} vagas concluídas`} no período sem o complemento do DHO (propostas, indicação e admitido). Sem
              ele, a taxa de aceite, a indicação interna e a permanência ficam incompletas.{" "}
              <button type="button" onClick={irParaPendentes} className="font-medium text-primary underline underline-offset-2">
                Preencher agora
              </button>
            </Aviso>
          )}

          <GradeKpis colunas={4}>
            <Kpi
              rotulo="Vagas em aberto"
              valor={fmtInt(k.emAberto)}
              sub={k.emAbertoSuspensas ? `${fmtInt(k.emAbertoSuspensas)} suspensas` : undefined}
              onClick={abrir({ indicador: "emAberto" })}
              ajuda="Vagas em andamento ou suspensas hoje na Senior X, qualquer que seja o período."
            />
            <Kpi
              rotulo="Abertas no período"
              valor={fmtInt(k.abertas)}
              sub={`${fmtInt(k.canceladas)} canceladas no período`}
              onClick={abrir({ indicador: "abertas" })}
              ajuda="Vagas com data de abertura no período (dia de Brasília)."
            />
            <Kpi rotulo="Concluídas no período" valor={fmtInt(k.concluidas)} onClick={abrir({ indicador: "concluidas" })} ajuda="Vagas concluídas (não canceladas) com data de conclusão no período." />
            <Kpi
              rotulo="Tempo médio de fechamento"
              valor={fmtDias(k.tempoMedioDias)}
              onClick={abrir({ indicador: "tempoMedio" })}
              bomQuando="cair"
              ajuda="Média dos dias corridos entre a abertura e a conclusão das vagas concluídas no período."
            />
            <Kpi
              rotulo="Taxa de aceite de propostas"
              valor={fmtPct(k.taxaAceite)}
              sub={k.propostasFeitas ? `${fmtInt(k.propostasAceitas)} aceitas de ${fmtInt(k.propostasFeitas)} propostas` : "sem propostas informadas"}
              onClick={abrir({ indicador: "aceite" })}
              ajuda="Propostas aceitas ÷ propostas feitas, nas vagas concluídas no período (complemento do DHO)."
            />
            <Kpi
              rotulo="Permanência de 3 meses"
              valor={fmtPct(k.permanencia)}
              sub={k.permanenciaBase ? `de ${fmtInt(k.permanenciaBase)} admitidos${k.emExperiencia ? ` · ${fmtInt(k.emExperiencia)} em experiência` : ""}` : "sem admitidos informados"}
              onClick={abrir({ indicador: "permanencia" })}
              bomQuando="subir"
              ajuda="Admitidos das vagas concluídas no período que completaram 90 dias sem demissão (HCM). Quem ainda está nos 90 dias fica de fora."
            />
            <Kpi
              rotulo="Currículos cadastrados"
              valor={fmtInt(k.curriculos)}
              sub={k.curriculosIncompletos != null ? `${fmtInt(k.curriculosIncompletos)} incompletos` : undefined}
              ajuda={`Banco de currículos da Senior X${k.dataDaFoto ? ` em ${fmtData(k.dataDaFoto)}` : ""} (não depende do período).`}
            />
          </GradeKpis>

          <Painel
            titulo="Vagas abertas, concluídas e canceladas por mês"
            descricao="Clique no mês para ver as vagas"
            ajuda="Abertas pela data de abertura; concluídas e canceladas pela data de conclusão na Senior X (os gráficos 'Vagas abertas por mês' e 'Vagas fechadas por mês' da planilha do DHO)."
          >
            <Colunas
              pontos={d.porMes.map((m) => ({ rotulo: m.rotulo, valores: [m.abertas, m.concluidas, m.canceladas] }))}
              series={[
                // primary e success são o mesmo verde no tema: abertas em âmbar (em curso), concluídas em verde, canceladas em vermelho.
                { nome: "Abertas", cor: "warning" },
                { nome: "Concluídas", cor: "success" },
                { nome: "Canceladas", cor: "destructive" },
              ]}
              aoClicar={(i) => {
                const m = d.porMes[i];
                return m.abertas + m.concluidas + m.canceladas ? abrir({ indicador: "mes", mes: m.mes }) : undefined;
              }}
            />
          </Painel>

          <GradeDePaineis colunas={2}>
            <Painel titulo="Tempo de fechamento por vaga" descricao="Vagas concluídas no período, em dias · clique para abrir a vaga">
              <BarrasH
                itens={d.tempoPorVaga.map((v) => ({ rotulo: v.rotulo, valor: v.dias, texto: fmtDias(v.dias) }))}
                vazio="Nenhuma vaga concluída no período."
                aoClicar={porRotulo(d.tempoPorVaga)}
              />
            </Painel>
            <Painel titulo="Vagas em aberto: dias em aberto" descricao="Em andamento e suspensas hoje · clique para abrir a vaga">
              <BarrasH
                itens={d.diasEmAberto.map((v) => ({ rotulo: v.rotulo, valor: v.dias, texto: fmtDias(v.dias), detalhe: v.situacao, cor: v.situacao === "Suspensa" ? "warning" : "primary" }))}
                vazio="Nenhuma vaga em aberto."
                aoClicar={porRotulo(d.diasEmAberto)}
              />
            </Painel>
            <Painel titulo="Indicação interna" descricao="Vagas concluídas no período" ajuda="Contratação por indicação de colaborador, informada pelo DHO no complemento da vaga.">
              <Rosca itens={d.indicacao} centro={{ valor: fmtInt(k.concluidas), rotulo: "vagas" }} aoClicar={porGrupo("indicacao")} vazio="Nenhuma vaga concluída no período." />
            </Painel>
            <Painel titulo="Permanência de 3 meses" descricao="Admitidos das vagas concluídas no período" ajuda="Pela admissão e demissão do HCM do admitido informado pelo DHO.">
              <Rosca itens={d.permanencia} centro={{ valor: fmtInt(k.concluidas), rotulo: "vagas" }} aoClicar={porGrupo("permanenciaGrupo")} vazio="Nenhuma vaga concluída no período." />
            </Painel>
            <Painel titulo="Preenchida internamente" descricao="Vagas concluídas no período" ajuda="Vaga preenchida por colaborador que já estava na empresa (complemento do DHO).">
              <Rosca itens={d.interna} centro={{ valor: fmtInt(k.concluidas), rotulo: "vagas" }} aoClicar={porGrupo("interna")} vazio="Nenhuma vaga concluída no período." />
            </Painel>
            <Painel titulo="Aumento de quadro × substituição" descricao="Vagas abertas no período">
              <Rosca itens={d.porMotivo} centro={{ valor: fmtInt(k.abertas), rotulo: "vagas" }} aoClicar={porGrupo("motivo")} vazio="Nenhuma vaga aberta no período." />
            </Painel>
            <Painel titulo="Vagas por situação" descricao="Situação atual na Senior X">
              <BarrasH itens={d.porSituacao.map((s) => ({ rotulo: s.rotulo, valor: s.valor }))} linhasVisiveis={4} aoClicar={porGrupo("situacao")} />
            </Painel>
            <Painel titulo="Tempo médio de contratação (Senior X)" descricao="Dias, por trimestre, como o Analytics da Senior X calcula">
              <Colunas
                pontos={d.tempoContratacao.map((t) => ({ rotulo: t.rotulo, valores: [t.dias] }))}
                series={[{ nome: "Dias", cor: "primary" }]}
                formato={(v) => fmtDec(v, 0)}
                formatoEsquerdo={(v) => fmtDec(v, 0)}
              />
            </Painel>
          </GradeDePaineis>

          <div ref={tabelaVagas} className="scroll-mt-4">
          <Painel
            titulo="Vagas e complemento do DHO"
            descricao="O DHO preenche, em cada vaga, o que a Senior X não guarda: propostas feitas e aceitas, indicação interna, se foi preenchida internamente e a matrícula do admitido. Use o botão da coluna Complemento."
            acao={
              <div className="flex flex-wrap gap-1.5">
                {pendentes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSituacao(PENDENTES)}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-[12px] font-medium",
                      situacao === PENDENTES ? "border-warning bg-warning/15 text-foreground" : "border-warning/50 text-warning hover:border-warning",
                    )}
                  >
                    Sem complemento · {fmtInt(pendentes.length)}
                  </button>
                )}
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
                    {s.rotulo} · {fmtInt(contagemSituacao.get(s.valor) ?? 0)}
                  </button>
                ))}
              </div>
            }
          >
            <Tabela<Vaga>
              chave="rh.recrutamento.vagas"
              linhas={daSituacao}
              vazio={situacao === PENDENTES ? "Todas as vagas concluídas no período já têm o complemento." : "Nenhuma vaga nesta situação."}
              colunas={[
                {
                  nome: "titulo",
                  titulo: "Vaga",
                  tipo: "texto",
                  valor: (v) => `${v.codigo} ${v.titulo}`,
                  render: (v) => (
                    <button type="button" onClick={() => setVagaAberta(v.id)} className="text-left font-medium text-primary hover:underline">
                      {v.codigo} · {v.titulo}
                    </button>
                  ),
                },
                {
                  nome: "complemento",
                  titulo: "Complemento",
                  tipo: "texto",
                  valor: (v) => (temComplemento(v) ? "Preenchido" : "Pendente"),
                  render: (v) =>
                    temComplemento(v) ? (
                      <button type="button" onClick={() => setVagaAberta(v.id)} className="rounded-md border border-border px-2 py-0.5 text-[12px] text-foreground hover:border-primary/60">
                        Editar
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setVagaAberta(v.id)}
                        className="rounded-md border border-warning/60 bg-warning/10 px-2 py-0.5 text-[12px] font-medium text-foreground hover:border-warning"
                      >
                        Preencher
                      </button>
                    ),
                },
                { nome: "motivo", titulo: "Motivo", tipo: "texto", render: (v) => v.motivo },
                { nome: "departamento", titulo: "Departamento", tipo: "texto", render: (v) => v.departamento },
                { nome: "abertaEm", titulo: "Aberta em", tipo: "data", alinhar: "dir", render: (v) => fmtData(v.abertaEm) },
                { nome: "concluidaEm", titulo: "Concluída em", tipo: "data", alinhar: "dir", render: (v) => fmtData(v.concluidaEm) },
                { nome: "dias", titulo: "Dias", tipo: "inteiro", alinhar: "dir", render: (v) => (v.dias != null ? fmtInt(v.dias) : "—"), formatarResumo: (x) => fmtDec(x, 0) },
                { nome: "inscritos", titulo: "Inscritos", tipo: "inteiro", alinhar: "dir", render: (v) => fmtInt(v.inscritos) },
                { nome: "propostasFeitas", titulo: "Propostas", tipo: "inteiro", alinhar: "dir", render: (v) => (v.propostasFeitas == null ? "—" : `${fmtInt(v.propostasAceitas ?? 0)}/${fmtInt(v.propostasFeitas)}`) },
                { nome: "indicacao", titulo: "Indicação", tipo: "texto", valor: (v) => simNao(v.indicacaoInterna), render: (v) => simNao(v.indicacaoInterna) },
                { nome: "interna", titulo: "Interna", tipo: "texto", valor: (v) => simNao(v.preenchidaInternamente), render: (v) => simNao(v.preenchidaInternamente) },
                { nome: "admitidoNome", titulo: "Admitido", tipo: "texto", render: (v) => v.admitidoNome ?? "—" },
                { nome: "admitidoEm", titulo: "Admissão", tipo: "data", alinhar: "dir", render: (v) => fmtData(v.admitidoEm) },
                { nome: "permanencia", titulo: "Permanece 3m", tipo: "texto", render: (v) => v.permanencia ?? "—" },
                { nome: "solicitante", titulo: "Solicitante", tipo: "texto", render: (v) => v.solicitante ?? "—" },
                { nome: "recrutador", titulo: "Recrutador", tipo: "texto", render: (v) => v.recrutador ?? "—" },
              ]}
            />
          </Painel>
          </div>

          <GradeDePaineis colunas={2}>
            <Painel titulo="Requisições de pessoal" descricao="Criadas no período na Senior X">
              <Tabela
                chave="rh.recrutamento.requisicoes"
                linhas={d.requisicoes}
                vazio="Nenhuma requisição no período."
                alturaMax="max-h-[24rem]"
                colunas={[
                  { nome: "cargo", titulo: "Cargo", tipo: "texto", render: (r) => r.cargo ?? "—" },
                  { nome: "motivo", titulo: "Motivo", tipo: "texto", render: (r) => r.motivo },
                  { nome: "status", titulo: "Status", tipo: "texto", valor: (r) => (r.status ? STATUS_REQUISICAO[r.status] ?? r.status : null), render: (r) => (r.status ? STATUS_REQUISICAO[r.status] ?? r.status : "—") },
                  { nome: "criadaEm", titulo: "Criada em", tipo: "data", alinhar: "dir", render: (r) => fmtData(r.criadaEm) },
                  { nome: "solicitante", titulo: "Solicitante", tipo: "texto", render: (r) => r.solicitante ?? "—" },
                ]}
              />
            </Painel>
            <Painel titulo="Vagas abertas ao longo do tempo" descricao="Foto diária guardada pelo CaxHub (a Senior X não guarda histórico)">
              {d.fotos.length < 2 ? (
                <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted">O histórico começa a aparecer a partir da segunda leitura diária.</p>
              ) : (
                <Colunas pontos={d.fotos.map((f) => ({ rotulo: fmtData(f.data).slice(0, 5), valores: [f.vagasAbertas] }))} series={[{ nome: "Vagas abertas", cor: "primary" }]} />
              )}
            </Painel>
          </GradeDePaineis>

          {pedido && <ModalOrigemRh tela="recrutamento" pedido={pedido} tipos={TIPOS_RECRUTAMENTO} onClose={fechar} />}
          {vaga && <ModalVaga vaga={vaga} onClose={() => setVagaAberta(null)} onSalvo={() => { recarregar(); setVagaAberta(null); }} />}
        </>
      )}
    </PaginaRh>
  );
}

// ---------------------------------------------------------------------------------------------
// Modal da vaga: dados da Senior X + complemento do DHO.
// ---------------------------------------------------------------------------------------------

const BOTAO_PRIMARIO =
  "rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const BOTAO = "rounded-md border border-border px-4 py-2 text-sm text-foreground hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const ROTULO = "mb-1 block text-[12px] font-medium text-muted";
const TITULO_BLOCO = "mb-2 font-mono text-[10px] font-medium uppercase tracking-wider text-muted";

const mensagemDoErro = (e: unknown, padrao: string) => (axios.isAxiosError(e) ? e.response?.data?.error ?? e.message : padrao);
const paraNumero = (v: string) => (v.trim() === "" ? null : Number(v));
const paraSimNao = (v: string) => (v === "" ? null : v === "sim");
const deSimNao = (v: boolean | null) => (v == null ? "" : v ? "sim" : "nao");

function Info({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11.5px] text-muted">{rotulo}</dt>
      <dd className="text-[13px] text-foreground">{children}</dd>
    </div>
  );
}

function ModalVaga({ vaga, onClose, onSalvo }: { vaga: Vaga; onClose: () => void; onSalvo: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({
    propostasFeitas: vaga.propostasFeitas?.toString() ?? "",
    propostasAceitas: vaga.propostasAceitas?.toString() ?? "",
    indicacaoInterna: deSimNao(vaga.indicacaoInterna),
    preenchidaInternamente: deSimNao(vaga.preenchidaInternamente),
    admitidoNumcad: vaga.admitidoNumcad?.toString() ?? "",
    observacao: vaga.observacao ?? "",
  });
  const [salvando, setSalvando] = useState(false);
  const mudar = (campo: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [campo]: e.target.value }));

  async function salvar() {
    setSalvando(true);
    try {
      await axios.put(`/api/rh/recrutamento/vagas/${vaga.id}/complemento`, {
        propostasFeitas: paraNumero(form.propostasFeitas),
        propostasAceitas: paraNumero(form.propostasAceitas),
        indicacaoInterna: paraSimNao(form.indicacaoInterna),
        preenchidaInternamente: paraSimNao(form.preenchidaInternamente),
        admitidoNumcad: paraNumero(form.admitidoNumcad),
        observacao: form.observacao,
      });
      toast.mostrar("Complemento da vaga salvo.", "success");
      onSalvo();
    } catch (e) {
      toast.mostrar(mensagemDoErro(e, "Falha ao salvar"), "destructive");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      fecharPorFora={false}
      title={`${vaga.codigo} · ${vaga.titulo}`}
      subtitulo={[vaga.situacaoRotulo, vaga.motivo, vaga.departamento].filter(Boolean).join(" · ")}
      className="max-w-5xl"
    >
      <div className="space-y-5">
        {vaga.semDetalhe && <Aviso tom="alerta">O detalhe desta vaga não pôde ser lido na última sincronização: só os dados da lista estão aqui.</Aviso>}

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Info rotulo="Aberta em">{fmtData(vaga.abertaEm)}</Info>
          <Info rotulo="Concluída em">{fmtData(vaga.concluidaEm)}</Info>
          <Info rotulo={vaga.concluidaEm ? "Tempo de fechamento" : "Dias em aberto"}>{fmtDias(vaga.dias)}</Info>
          <Info rotulo="Admissão prevista">{fmtData(vaga.admissaoPrevista)}</Info>
          <Info rotulo="Solicitante">{vaga.solicitante ?? "—"}</Info>
          <Info rotulo="Recrutador">{vaga.recrutador ?? "—"}</Info>
          <Info rotulo="Cargo">{vaga.cargo ?? "—"}</Info>
          <Info rotulo="Filial">{vaga.filial ?? vaga.local ?? "—"}</Info>
          <Info rotulo="Posições">{`${fmtInt(vaga.preenchidas)} de ${fmtInt(vaga.vagas)} preenchidas`}</Info>
          <Info rotulo="Inscritos / triados">{`${fmtInt(vaga.inscritos)} / ${fmtInt(vaga.triados)}`}</Info>
          <Info rotulo="SLA (prazo na Senior X)">{vaga.sla}</Info>
          <Info rotulo="Dias suspensa">{vaga.diasSuspensa ? fmtInt(vaga.diasSuspensa) : "—"}</Info>
        </dl>

        <section className="rounded-md border border-border p-4">
          <h3 className={TITULO_BLOCO}>Complemento do DHO</h3>
          <p className="mb-3 text-[12px] text-muted">O que a Senior X não guarda e a planilha do DHO acompanhava. A permanência de 3 meses sai do HCM pela matrícula do admitido.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <label>
              <span className={ROTULO}>Propostas feitas</span>
              <input type="number" min={0} inputMode="numeric" value={form.propostasFeitas} onChange={mudar("propostasFeitas")} className={`${CONTROLE} w-full`} />
            </label>
            <label>
              <span className={ROTULO}>Propostas aceitas</span>
              <input type="number" min={0} inputMode="numeric" value={form.propostasAceitas} onChange={mudar("propostasAceitas")} className={`${CONTROLE} w-full`} />
            </label>
            <label>
              <span className={ROTULO}>Matrícula do admitido (HCM)</span>
              <input type="number" min={1} inputMode="numeric" value={form.admitidoNumcad} onChange={mudar("admitidoNumcad")} className={`${CONTROLE} w-full`} />
            </label>
            <label>
              <span className={ROTULO}>Indicação interna</span>
              <select value={form.indicacaoInterna} onChange={mudar("indicacaoInterna")} className={`${CONTROLE} w-full`}>
                <option value="">Não informado</option>
                <option value="sim">Sim</option>
                <option value="nao">Não</option>
              </select>
            </label>
            <label>
              <span className={ROTULO}>Preenchida internamente</span>
              <select value={form.preenchidaInternamente} onChange={mudar("preenchidaInternamente")} className={`${CONTROLE} w-full`}>
                <option value="">Não informado</option>
                <option value="sim">Sim</option>
                <option value="nao">Não</option>
              </select>
            </label>
            <div>
              <span className={ROTULO}>Admitido</span>
              <p className="text-[13px] text-foreground">
                {vaga.admitidoNome ? (
                  <>
                    {vaga.admitidoNome} · admissão {fmtData(vaga.admitidoEm)}
                    {vaga.admitidoDemissao ? ` · demissão ${fmtData(vaga.admitidoDemissao)}` : ""}
                    <span className="block text-[12px] text-muted">Permanece 3 meses: {vaga.permanencia ?? "—"}</span>
                  </>
                ) : (
                  <span className="text-muted">—</span>
                )}
              </p>
            </div>
            <label className="sm:col-span-3">
              <span className={ROTULO}>Observação</span>
              <textarea value={form.observacao} onChange={mudar("observacao")} rows={2} maxLength={2000} className={`${CONTROLE} h-auto w-full py-2`} />
            </label>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className={BOTAO} onClick={onClose} disabled={salvando}>
              Fechar
            </button>
            <button type="button" className={BOTAO_PRIMARIO} onClick={() => void salvar()} disabled={salvando}>
              {salvando ? "Salvando…" : "Salvar complemento"}
            </button>
          </div>
        </section>

        <div className="grid gap-5 lg:grid-cols-2">
          <section>
            <h3 className={TITULO_BLOCO}>Etapas do processo</h3>
            {vaga.etapas.length ? (
              <ol className="space-y-1 text-[13px]">
                {vaga.etapas.map((e, i) => (
                  <li key={e.id} className="flex items-center gap-2 rounded-md border border-border/60 px-2.5 py-1.5">
                    <span className="w-5 text-right font-mono text-[11px] text-muted">{e.ordem ?? i + 1}</span>
                    <span className="text-foreground">{e.nome ?? "(sem nome)"}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted">Sem etapas lidas para esta vaga.</p>
            )}
          </section>
          <section>
            <h3 className={TITULO_BLOCO}>Suspensões e retomadas</h3>
            {vaga.suspensoes.length ? (
              <ul className="space-y-1 text-[13px]">
                {vaga.suspensoes.map((s, i) => (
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
          </section>
        </div>
      </div>
    </Modal>
  );
}
