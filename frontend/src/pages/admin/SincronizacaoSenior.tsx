import axios from "axios";
import { useEffect, useState } from "react";
import { usePorPagina } from "../../components/ui/padroesFiltros/usePorPagina";
import { Link } from "react-router-dom";
import { DropdownMenu } from "../../components/ui/DropdownMenu";
import { Modal } from "../../components/ui/Modal";
import { MultiSelectDropdown, MultiSelectOption } from "../../components/ui/MultiSelectDropdown";
import { Pagination } from "../../components/ui/Pagination";
import { Skeleton } from "../../components/ui/Skeleton";
import { Tabs } from "../../components/ui/Tabs";
import { copiarParaAreaDeTransferencia } from "../../utils/clipboard";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { PainelSituacaoProposta } from "./PainelSituacaoProposta";
import { AvisoFechavel } from "../../components/ui/AvisoFechavel";

interface ItemSincronizacao {
  id: number;
  atividadeId: number;
  codemp: number;
  codpro: number;
  seqite: number | null;
  tipo: string;
  payload: Record<string, unknown>;
  status: string;
  tentativas: number;
  ultimoErro: string | null;
  criadoEm: string;
  processadoEm: string | null;
}

// Prévia do que seria de fato enviado ao Senior agora — GET /sincronizacao/:id/preview,
// reconstruída no backend a partir do dado vivo (nunca do `payload` salvo na pendência, que é
// só um retrato interno tirado na criação, sem relação com o formato do XSD do Senior).
interface PreviewEnvio {
  payload: Record<string, unknown>;
  envelopeXml: string;
}

const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

const statusTone: Record<string, string> = {
  pendente: "bg-warning/15 text-warning",
  enviando: "bg-warning/15 text-warning",
  enviado: "bg-success/15 text-success",
  bloqueado: "bg-destructive/15 text-destructive",
  // Nem sucesso nem falha de envio — dado ausente (ex.: alocação sem horas) que nunca
  // chega a ser tentada. Tom neutro de propósito, pra não se confundir com "bloqueado"
  // (que É uma falha real de envio, esgotou tentativas). Só existe na fila de Atividades —
  // despesa nunca cai em "invalido" (ver PainelDespesas).
  invalido: "bg-muted/15 text-muted",
};

// As 7 constantes reais usadas em enfileirar(...) pelo backend (routes/alocacao.ts,
// apontamentos.ts, atividades.ts, rats.ts, solicitacoesExcedente.ts) — não existe um catálogo
// central deles, então mantém aqui igual à lista usada no filtro de Tipo.
const TIPO_LABEL: Record<string, string> = {
  criar_apontamento: "Criar apontamento",
  editar_apontamento: "Alterar apontamento",
  criar_atividade: "Criar alocação",
  editar_atividade: "Editar alocação",
  remover_atividade: "Remover alocação",
  aprovar_rat: "Aprovar RAT",
  fechar_rat: "Fechar RAT",
};

const TIPO_OPCOES: MultiSelectOption<string>[] = Object.entries(TIPO_LABEL).map(([value, label]) => ({ value, label }));

const PAGE_SIZE = 25;

// "07/08" — dia/mês de uma data (ISO) vinda do payload congelado da pendência.
function formatarDataCurta(valor: unknown): string | null {
  if (typeof valor !== "string" || valor === "") return null;
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return null;
  return `${String(data.getUTCDate()).padStart(2, "0")}/${String(data.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Minutos -> "HH:MM". Serve tanto pra hora do dia (RatItem.horini/horfim, minutos desde
// meia-noite de parede brasileira — mesmo cálculo de formatHoraDoDia em MeusApontamentos.tsx)
// quanto pra duração (AtividadeConsultor.qtdhor no payload congelado é minutos, cru — só vira
// string "HH:MM" pro Senior no envio de verdade, ver horasParaQtdHorSenior em outboxSenior.ts).
function formatarMinutos(valor: unknown): string | null {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return null;
  return `${String(Math.trunc(valor / 60)).padStart(2, "0")}:${String(valor % 60).padStart(2, "0")}`;
}

// Payload de `fechar_rat` (backend/src/routes/rats.ts, prepararFechamentoRat) é
// `{ ratId, codemp, numrat }` — id local da RAT e o número dela no Senior, pra linkar direto
// pra `/projetos/rat/:id` na coluna Detalhes (14/09/2026, pedido do Vitor). Mesmo cuidado de
// não confiar cego no formato de `payload: Record<string, unknown>` que os outros extratores
// acima já têm.
function ratIdDoPayload(payload: Record<string, unknown>): number | null {
  const v = payload.ratId;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function numratDoPayload(payload: Record<string, unknown>): number | null {
  const v = payload.numrat;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const TIPOS_APONTAMENTO = new Set(["criar_apontamento", "editar_apontamento", "aprovar_rat"]);

// Resumo essencial de cada tipo de pendência, lido do payload já carregado (sem rota nova):
// família apontamento/RAT (criar_apontamento, aprovar_rat) é sobre QUANDO foi trabalhado;
// família alocação (criar_atividade, editar_atividade, remover_atividade) é sobre
// QUANTO/período foi alocado. `null` quando o payload não tem os campos esperados — melhor
// célula vazia que quebrar a tela num JSON solto.
function detalheEssencial(item: ItemSincronizacao): string | null {
  const p = item.payload;
  if (TIPOS_APONTAMENTO.has(item.tipo)) {
    const data = formatarDataCurta(p.datati);
    const horIni = formatarMinutos(p.horini);
    const horFim = formatarMinutos(p.horfim);
    if (!data || !horIni || !horFim) return null;
    return `${data} ${horIni}–${horFim}`;
  }
  const qtdhor = formatarMinutos(p.qtdhor);
  const inicio = formatarDataCurta(p.dataPrevistaInicio);
  const fim = formatarDataCurta(p.dataPrevistaFim);
  const periodo = inicio && fim ? `${inicio}–${fim}` : inicio || fim || null;
  return [qtdhor ? `${qtdhor}h` : null, periodo].filter(Boolean).join(" · ") || null;
}

// Tela "Exportados para o Senior" — hoje cobre duas filas IRMÃS, mas fisicamente separadas
// (tabelas diferentes, sem relação uma com a outra): SincronizacaoPendente (apontamento e
// alocação, ligada a AtividadeConsultor) e SincronizacaoPendenteDespesa (despesas de viagem,
// ligada a RegistroDespesaViagem — motivo de não caber na mesma tabela: ver o comentário do
// model no schema.prisma). Cada aba abaixo é um painel independente, com fetch/paginação
// próprios — juntar as duas listas numa paginação só exigiria misturar dois formatos de linha
// bem diferentes (Proposta/Atividade vs RAT/Despesa) só pra economizar uma aba a mais.
export function SincronizacaoSenior() {
  const [aba, setAba] = useState<"rat" | "despesa" | "situacao">("rat");

  return (
    <div>
      <p className="mb-4 font-mono text-[10px] font-medium uppercase tracking-widest text-muted">
        Administração · Exportados para o Senior
      </p>

      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold text-foreground">Exportados para o Senior</h1>
        <p className="mt-1 text-sm text-muted">
          Fila (outbox) de mudanças feitas no CaxHub que precisam ser propagadas de volta pro ERP Senior. Apontamento
          (<code>registrarAtividades</code>), alocação (<code>alocarAtividades</code>) e despesa de viagem
          (<code>ManterItemDespesa</code>) e situação de proposta (<code>ManterSituacaoProposta</code>) já têm canal publicado; um item de Atividades só fica represado sem
          consumir tentativa quando o tipo ainda não tem operação do lado do Senior.
        </p>
      </div>

      <Tabs
        tabs={[
          { key: "rat", label: "Atividades" },
          { key: "despesa", label: "Despesas de viagem" },
          { key: "situacao", label: "Situação de proposta" },
        ]}
        activeKey={aba}
        onChange={(key) => setAba(key as "rat" | "despesa" | "situacao")}
      />

      {aba === "rat" ? <PainelAtividades /> : aba === "despesa" ? <PainelDespesas /> : <PainelSituacaoProposta />}
    </div>
  );
}

function PainelAtividades() {
  const [itens, setItens] = useState<ItemSincronizacao[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  // "Por página" com a estrela de padrão (12/11/2026): a 1ª consulta espera o padrão salvo.
  const pp = usePorPagina({ tela: "admin.sincronizacao.atividades", inicial: PAGE_SIZE });
  const pageSize = pp.porPagina;
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [reprocessando, setReprocessando] = useState<number | null>(null);
  const [itemDoPayload, setItemDoPayload] = useState<ItemSincronizacao | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [preview, setPreview] = useState<PreviewEnvio | null>(null);
  const [previewCarregando, setPreviewCarregando] = useState(false);
  const [previewErro, setPreviewErro] = useState<string | null>(null);
  const [copiadoPreview, setCopiadoPreview] = useState(false);
  const [itemDoErro, setItemDoErro] = useState<ItemSincronizacao | null>(null);
  const [copiadoErro, setCopiadoErro] = useState(false);
  const [itemParaInvalidar, setItemParaInvalidar] = useState<ItemSincronizacao | null>(null);
  const [motivoInvalido, setMotivoInvalido] = useState("");
  const [invalidando, setInvalidando] = useState(false);
  const [erroInvalidar, setErroInvalidar] = useState<string | null>(null);

  // Situação vem de um clique num KPI (só um valor por vez, ver handleKpiClick); Tipo é
  // multi-select; Proposta é texto livre (aceita vários números separados por vírgula, mesmo
  // padrão de "Nro. da proposta" em ListarPedidos).
  const [statusFiltro, setStatusFiltro] = useState<string | null>(null);
  const [tipoFiltro, setTipoFiltro] = useState<string[]>([]);
  const [codproInput, setCodproInput] = useState("");
  const codproDebounced = useDebouncedValue(codproInput, 350);
  // Id da atividade — o que a coluna "Detalhes" mostra como "Ativ. #...". Mesmo padrão do
  // filtro de Proposta (texto livre, aceita vários separados por vírgula, com debounce).
  const [atividadeIdInput, setAtividadeIdInput] = useState("");
  const atividadeIdDebounced = useDebouncedValue(atividadeIdInput, 350);

  // Totais por situação da fila INTEIRA (não reagem a statusFiltro/tipoFiltro/codproDebounced)
  // — mesma regra de GET /pedidos/indicadores: o KPI mostra sempre o todo, só a lista abaixo
  // reage aos filtros.
  const [indicadores, setIndicadores] = useState({ pendente: 0, enviando: 0, enviado: 0, bloqueado: 0, invalido: 0 });
  const [loadingIndicadores, setLoadingIndicadores] = useState(true);

  function carregar() {
    setLoading(true);
    axios
      .get("/api/sincronizacao", {
        params: {
          page,
          pageSize,
          status: statusFiltro || undefined,
          tipo: tipoFiltro.length > 0 ? tipoFiltro.join(",") : undefined,
          codpro: codproDebounced || undefined,
          atividadeId: atividadeIdDebounced || undefined,
        },
      })
      .then(({ data }) => {
        setItens(data.itens);
        setTotal(data.total);
        setErro(null);
      })
      .catch((err) => setErro(err.response?.data?.error ?? "Falha ao carregar fila de sincronização"))
      .finally(() => setLoading(false));
  }

  function carregarIndicadores() {
    setLoadingIndicadores(true);
    axios
      .get("/api/sincronizacao/indicadores")
      .then(({ data }) => setIndicadores(data))
      .catch(() => {})
      .finally(() => setLoadingIndicadores(false));
  }

  // Indicadores carregam só uma vez ao montar — não dependem dos filtros da tela.
  useEffect(() => {
    carregarIndicadores();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pp.pronto) return;
    carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, pp.pronto, statusFiltro, tipoFiltro, codproDebounced, atividadeIdDebounced]);

  // Trocar qualquer filtro volta pra página 1 — senão a busca pode "sumir" numa página que
  // não existe mais no recorte novo (mesmo padrão de ListarPedidos.tsx).
  useEffect(() => {
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFiltro, tipoFiltro, codproDebounced, atividadeIdDebounced]);

  function alternarStatusFiltro(status: string) {
    setStatusFiltro((atual) => (atual === status ? null : status));
  }

  function abrirPayload(item: ItemSincronizacao) {
    setItemDoPayload(item);
    setPreview(null);
    setPreviewErro(null);
    setPreviewCarregando(true);
    axios
      .get(`/api/sincronizacao/${item.id}/preview`)
      .then(({ data }) => setPreview(data))
      .catch((err) => setPreviewErro(err.response?.data?.error ?? "Falha ao reconstruir o envio"))
      .finally(() => setPreviewCarregando(false));
  }

  async function reprocessar(id: number) {
    setReprocessando(id);
    try {
      await axios.post(`/api/sincronizacao/${id}/reprocessar`);
      carregar();
      // O item que acabou de ser reprocessado mudou de situação — sem isso o KPI ficaria
      // visivelmente errado logo depois da própria ação que esta tela oferece.
      carregarIndicadores();
    } catch (err: any) {
      setErro(err.response?.data?.error ?? "Falha ao reprocessar item");
    } finally {
      setReprocessando(null);
    }
  }

  function abrirInvalidar(item: ItemSincronizacao) {
    setItemParaInvalidar(item);
    setMotivoInvalido("");
    setErroInvalidar(null);
  }

  async function confirmarInvalidar() {
    if (!itemParaInvalidar || !motivoInvalido.trim()) return;
    setInvalidando(true);
    setErroInvalidar(null);
    try {
      await axios.post(`/api/sincronizacao/${itemParaInvalidar.id}/invalidar`, { motivo: motivoInvalido.trim() });
      setItemParaInvalidar(null);
      carregar();
      carregarIndicadores();
    } catch (err: any) {
      setErroInvalidar(err.response?.data?.error ?? "Falha ao marcar como inválido");
    } finally {
      setInvalidando(false);
    }
  }

  return (
    <>
      {loadingIndicadores ? (
        <div className="mb-6 mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-lg border border-border bg-surface p-5">
              <Skeleton className="mb-2 h-3.5 w-20" />
              <Skeleton className="h-7 w-12" />
            </div>
          ))}
        </div>
      ) : (
        <div className="mb-6 mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Clicáveis: filtram a lista abaixo por situação (mesmo espírito do bucket
              clicável de AgingDashboard/ContasReceber) — o total de cada cartão nunca muda
              com o clique, só o da fila inteira, igual a /pedidos/indicadores. */}
          <button
            onClick={() => alternarStatusFiltro("pendente")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "pendente" ? "border-warning ring-2 ring-warning/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "pendente" ? "opacity-40" : ""}`}
          >
            <p className="mb-2 text-[11.5px] text-muted">Pendentes</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-warning">{indicadores.pendente}</span>
          </button>
          <button
            onClick={() => alternarStatusFiltro("bloqueado")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "bloqueado" ? "border-destructive ring-2 ring-destructive/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "bloqueado" ? "opacity-40" : ""}`}
          >
            <p className="mb-2 text-[11.5px] text-muted">Bloqueados</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-destructive">{indicadores.bloqueado}</span>
          </button>
          <button
            onClick={() => alternarStatusFiltro("invalido")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "invalido" ? "border-muted ring-2 ring-muted/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "invalido" ? "opacity-40" : ""}`}
            title="Dado ausente (ex.: alocação sem horas) — nunca chega a ser enviado, precisa de correção manual"
          >
            <p className="mb-2 text-[11.5px] text-muted">Inválidos</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-muted">{indicadores.invalido}</span>
          </button>
          <button
            onClick={() => alternarStatusFiltro("enviado")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "enviado" ? "border-success ring-2 ring-success/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "enviado" ? "opacity-40" : ""}`}
          >
            <p className="mb-2 text-[11.5px] text-muted">Enviados</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-success">{indicadores.enviado}</span>
          </button>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={codproInput}
          onChange={(e) => setCodproInput(e.target.value)}
          placeholder="Nro. da proposta... (separe por vírgula)"
          className="w-56 rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <input
          value={atividadeIdInput}
          onChange={(e) => setAtividadeIdInput(e.target.value)}
          placeholder="Id da atividade... (separe por vírgula)"
          className="w-56 rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <MultiSelectDropdown
          opcoes={TIPO_OPCOES}
          selecionados={tipoFiltro}
          onChange={setTipoFiltro}
          labelTodos="Todos os tipos"
          labelSufixo="tipos"
        />
        {statusFiltro && (
          <button
            onClick={() => setStatusFiltro(null)}
            className="font-mono text-[10.5px] uppercase tracking-wide text-muted underline hover:text-foreground"
          >
            limpar filtro de situação
          </button>
        )}
      </div>

      {erro && (
        <AvisoFechavel className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {erro}
        </AvisoFechavel>
      )}

      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  ID
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Proposta
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Tipo
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Detalhes
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-right font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Tentativas
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Último erro
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Criado em
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-right font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Status
                </th>
                <th className="bg-surface-2 px-3 py-3" />
              </tr>
            </thead>
            <tbody>
              {loading &&
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-t border-border/60">
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-10" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-16" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-24" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-28" />
                    </td>
                    <td className="px-3 py-3.5 text-right">
                      <Skeleton className="ml-auto h-4 w-8" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-40" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-24" />
                    </td>
                    <td className="px-3 py-3.5 text-right">
                      <Skeleton className="ml-auto h-5 w-16 rounded" />
                    </td>
                    <td className="px-3 py-3.5" />
                  </tr>
                ))}
              {!loading &&
                itens.map((item) => {
                  const detalhe = detalheEssencial(item);
                  // `fechar_rat`: o atividadeId da pendência é só a âncora técnica do outbox
                  // (um item qualquer da RAT, ver comentário de prepararFechamentoRat em
                  // routes/rats.ts) — não é informação útil pro admin. O que importa aqui é a
                  // RAT em si, direto do payload (14/09/2026, pedido do Vitor).
                  const ratId = item.tipo === "fechar_rat" ? ratIdDoPayload(item.payload) : null;
                  const numrat = item.tipo === "fechar_rat" ? numratDoPayload(item.payload) : null;
                  return (
                <tr key={item.id} className="border-t border-border/60 transition hover:bg-surface-2">
                  <td className="whitespace-nowrap px-3 py-3.5 font-mono text-sm tabular-nums text-muted">{item.id}</td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-sm font-semibold">
                    <Link to={`/projetos/alocacao/${item.codemp}/${item.codpro}`} className="text-primary hover:underline">
                      {item.codpro}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-sm text-muted">{TIPO_LABEL[item.tipo] ?? item.tipo}</td>
                  <td className="px-3 py-3.5 text-[12.5px]">
                    {ratId != null ? (
                      <p className="whitespace-nowrap font-mono tabular-nums text-muted">
                        RAT{" "}
                        <Link to={`/projetos/rat/${ratId}`} className="text-primary hover:underline">
                          #{ratId}
                        </Link>
                        {numrat != null ? ` · nº ${numrat}` : ""}
                      </p>
                    ) : (
                      <p className="whitespace-nowrap font-mono tabular-nums text-muted">
                        <Link
                          to={`/projetos/alocacao/${item.codemp}/${item.codpro}/cronograma`}
                          className="text-primary hover:underline"
                        >
                          Ativ. #{item.atividadeId}
                        </Link>{" "}
                        · Seq. {item.seqite ?? "—"}
                      </p>
                    )}
                    {detalhe && <p className="mt-0.5 whitespace-nowrap text-foreground">{detalhe}</p>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-right font-mono text-sm tabular-nums text-muted">{item.tentativas}</td>
                  <td className="max-w-[280px] px-3 py-3.5 text-[12px]">
                    {item.ultimoErro ? (
                      <button
                        onClick={() => setItemDoErro(item)}
                        className="block max-w-full truncate text-left text-destructive hover:underline"
                        title={item.ultimoErro}
                      >
                        {item.ultimoErro}
                      </button>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-[12px] text-muted">{dateTimeFormatter.format(new Date(item.criadoEm))}</td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-right">
                    <span
                      className={`inline-block rounded px-2 py-1 font-mono text-[10.5px] font-medium uppercase tracking-wide ${
                        statusTone[item.status] ?? statusTone.pendente
                      }`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="px-3 py-3.5 text-right">
                    <DropdownMenu placement="bottom-end">
                      <DropdownMenu.Trigger>
                        <button
                          className="flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          aria-label="Ações da pendência"
                        >
                          ⋯
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content>
                        <DropdownMenu.Item onSelect={() => abrirPayload(item)}>Ver payload</DropdownMenu.Item>
                        {/* "invalido" sem motivo é a criação que nasceu sem horas: o backend só
                            aceita se a alocação já tiver horas, e explica quando recusa. */}
                        {(item.status === "bloqueado" ||
                          item.status === "pendente" ||
                          (item.status === "invalido" && item.tipo === "criar_atividade" && !item.ultimoErro)) && (
                          <DropdownMenu.Item onSelect={() => reprocessar(item.id)} disabled={reprocessando === item.id}>
                            {reprocessando === item.id ? "Enviando..." : "Enviar para o Senior"}
                          </DropdownMenu.Item>
                        )}
                        {/* Só pra item que já falhou pelo menos uma vez (tem ultimoErro) —
                            "pendente sem erro nenhum" é só uma pendência recém-criada
                            esperando a primeira tentativa, não faz sentido desistir dela
                            ainda. Bloqueado sempre tem ultimoErro (esgotou tentativas). */}
                        {(item.status === "pendente" || item.status === "bloqueado") && item.ultimoErro && (
                          <DropdownMenu.Item onSelect={() => abrirInvalidar(item)} destructive>
                            Marcar como inválido
                          </DropdownMenu.Item>
                        )}
                      </DropdownMenu.Content>
                    </DropdownMenu>
                  </td>
                </tr>
                  );
                })}
              {!loading && itens.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-sm text-muted">
                    Nenhum item encontrado com esses filtros.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          loading={loading}
          onPageChange={setPage}
          label="pendências"
          onPageSizeChange={(n) => {
            pp.mudar(n);
            setPage(1);
          }}
          acessorioPorPagina={pp.estrela}
        />
      </div>

      <Modal
        open={itemDoPayload != null}
        onClose={() => {
          setItemDoPayload(null);
          setCopiado(false);
          setPreview(null);
          setPreviewErro(null);
          setCopiadoPreview(false);
        }}
        title={`Payload — ${itemDoPayload?.tipo ?? ""}`}
        subtitulo={itemDoPayload ? `Proposta ${itemDoPayload.codpro} · pendência #${itemDoPayload.id}` : undefined}
      >
        {itemDoPayload && (
          <>
            <p className="mb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-muted">
              O que seria enviado ao Senior agora
            </p>
            <p className="mb-2 text-[12px] text-muted">
              Reconstruído a partir do dado vivo (nunca do retrato abaixo) — é este XML que a operação real manda.
            </p>
            {previewCarregando ? (
              <Skeleton className="h-24 w-full" />
            ) : previewErro ? (
              <AvisoFechavel className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
                {previewErro}
              </AvisoFechavel>
            ) : preview ? (
              <>
                <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 text-[12px] text-foreground">
                  {preview.envelopeXml}
                </pre>
                <div className="mt-3 flex justify-end">
                  <button
                    onClick={async () => {
                      const ok = await copiarParaAreaDeTransferencia(preview.envelopeXml);
                      setCopiadoPreview(ok);
                    }}
                    className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
                  >
                    {copiadoPreview ? "Copiado!" : "Copiar"}
                  </button>
                </div>
              </>
            ) : null}

            <p className="mb-1.5 mt-5 text-[11.5px] font-medium uppercase tracking-wide text-muted">
              Payload salvo nesta pendência
            </p>
            <p className="mb-2 text-[12px] text-muted">
              Retrato interno tirado quando a pendência foi criada, só pra auditoria — não representa o contrato do
              Senior, os nomes de campo são outros.
            </p>
            <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 text-[12px] text-foreground">
              {JSON.stringify(itemDoPayload.payload, null, 2)}
            </pre>
            <div className="mt-3 flex justify-end">
              <button
                onClick={async () => {
                  const ok = await copiarParaAreaDeTransferencia(JSON.stringify(itemDoPayload.payload, null, 2));
                  setCopiado(ok);
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
              >
                {copiado ? "Copiado!" : "Copiar"}
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={itemDoErro != null}
        onClose={() => {
          setItemDoErro(null);
          setCopiadoErro(false);
        }}
        title={`Erro — ${itemDoErro?.tipo ?? ""}`}
        subtitulo={itemDoErro ? `Proposta ${itemDoErro.codpro} · pendência #${itemDoErro.id}` : undefined}
      >
        {itemDoErro && (
          <>
            <p className="whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-[12.5px] text-foreground">
              {itemDoErro.ultimoErro}
            </p>
            <div className="mt-3 flex justify-end">
              <button
                onClick={async () => {
                  const ok = await copiarParaAreaDeTransferencia(itemDoErro.ultimoErro ?? "");
                  setCopiadoErro(ok);
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
              >
                {copiadoErro ? "Copiado!" : "Copiar"}
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={itemParaInvalidar != null}
        onClose={() => {
          setItemParaInvalidar(null);
          setErroInvalidar(null);
        }}
        title="Marcar como inválido"
        subtitulo={itemParaInvalidar ? `Proposta ${itemParaInvalidar.codpro} · pendência #${itemParaInvalidar.id}` : undefined}
      >
        {itemParaInvalidar && (
          <>
            <p className="mb-2 text-[12.5px] text-muted">
              Esse item para de ser tentado e some da fila de envio — não é reversível pela tela. Descreva o motivo;
              fica registrado no lugar do erro técnico.
            </p>
            <textarea
              value={motivoInvalido}
              onChange={(e) => setMotivoInvalido(e.target.value)}
              rows={3}
              autoFocus
              placeholder="Ex.: alocação sem horas, item de teste, dado incorreto no Senior..."
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {erroInvalidar && <p className="mt-2 text-[12.5px] text-destructive">{erroInvalidar}</p>}
            <div className="mt-3 flex justify-end gap-2">
              <button
                onClick={() => {
                  setItemParaInvalidar(null);
                  setErroInvalidar(null);
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
              >
                Cancelar
              </button>
              <button
                onClick={confirmarInvalidar}
                disabled={invalidando || !motivoInvalido.trim()}
                className="rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50"
              >
                {invalidando ? "Salvando..." : "Marcar como inválido"}
              </button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}

// ---------- Aba "Despesas de viagem" ----------
//
// Espelho de PainelAtividades acima, lendo SincronizacaoPendenteDespesa em vez de
// SincronizacaoPendente (GET /sincronizacao/despesas*) — mesmo layout/ações (Ver payload,
// Enviar para o Senior), sem "Marcar como inválido": despesa só entra na fila depois de
// validada (validarCamposDespesa em routes/rats.ts), não existe o caso "enfileirada sem dado
// suficiente pra tentar" que justifica essa ação do lado de Atividades.
interface ItemSincronizacaoDespesa {
  id: number;
  despesaId: number;
  // Id interno de Rat (pra linkar RatVisualizacao) — null no caso raro de a RAT ter sumido
  // depois da despesa ter sido enfileirada.
  ratId: number | null;
  codemp: number;
  numrat: number;
  desrdv: string | null;
  vlrtot: number | null;
  tipo: string;
  payload: Record<string, unknown>;
  status: string;
  tentativas: number;
  ultimoErro: string | null;
  criadoEm: string;
  processadoEm: string | null;
}

const TIPO_LABEL_DESPESA: Record<string, string> = {
  enviar_despesa: "Lançar despesa",
  editar_despesa: "Editar despesa",
  excluir_despesa: "Excluir despesa",
};

const TIPO_OPCOES_DESPESA: MultiSelectOption<string>[] = Object.entries(TIPO_LABEL_DESPESA).map(([value, label]) => ({
  value,
  label,
}));

const currencyDespesa = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatMoneyDespesa = (v: number | null) => (v == null ? "—" : `R$ ${currencyDespesa.format(v)}`);

function PainelDespesas() {
  const [itens, setItens] = useState<ItemSincronizacaoDespesa[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  // "Por página" com a estrela de padrão (12/11/2026): a 1ª consulta espera o padrão salvo.
  const pp = usePorPagina({ tela: "admin.sincronizacao.despesas", inicial: PAGE_SIZE });
  const pageSize = pp.porPagina;
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [reprocessando, setReprocessando] = useState<number | null>(null);
  const [itemDoPayload, setItemDoPayload] = useState<ItemSincronizacaoDespesa | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [preview, setPreview] = useState<PreviewEnvio | null>(null);
  const [previewCarregando, setPreviewCarregando] = useState(false);
  const [previewErro, setPreviewErro] = useState<string | null>(null);
  const [copiadoPreview, setCopiadoPreview] = useState(false);
  const [itemDoErro, setItemDoErro] = useState<ItemSincronizacaoDespesa | null>(null);
  const [copiadoErro, setCopiadoErro] = useState(false);

  const [statusFiltro, setStatusFiltro] = useState<string | null>(null);
  const [tipoFiltro, setTipoFiltro] = useState<string[]>([]);
  const [numratInput, setNumratInput] = useState("");
  const numratDebounced = useDebouncedValue(numratInput, 350);
  const [despesaIdInput, setDespesaIdInput] = useState("");
  const despesaIdDebounced = useDebouncedValue(despesaIdInput, 350);

  const [indicadores, setIndicadores] = useState({ pendente: 0, enviando: 0, enviado: 0, bloqueado: 0 });
  const [loadingIndicadores, setLoadingIndicadores] = useState(true);

  function carregar() {
    setLoading(true);
    axios
      .get("/api/sincronizacao/despesas", {
        params: {
          page,
          pageSize,
          status: statusFiltro || undefined,
          tipo: tipoFiltro.length > 0 ? tipoFiltro.join(",") : undefined,
          numrat: numratDebounced || undefined,
          despesaId: despesaIdDebounced || undefined,
        },
      })
      .then(({ data }) => {
        setItens(data.itens);
        setTotal(data.total);
        setErro(null);
      })
      .catch((err) => setErro(err.response?.data?.error ?? "Falha ao carregar fila de sincronização"))
      .finally(() => setLoading(false));
  }

  function carregarIndicadores() {
    setLoadingIndicadores(true);
    axios
      .get("/api/sincronizacao/despesas/indicadores")
      .then(({ data }) => setIndicadores(data))
      .catch(() => {})
      .finally(() => setLoadingIndicadores(false));
  }

  useEffect(() => {
    carregarIndicadores();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!pp.pronto) return;
    carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, pp.pronto, statusFiltro, tipoFiltro, numratDebounced, despesaIdDebounced]);

  useEffect(() => {
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFiltro, tipoFiltro, numratDebounced, despesaIdDebounced]);

  function alternarStatusFiltro(status: string) {
    setStatusFiltro((atual) => (atual === status ? null : status));
  }

  function abrirPayload(item: ItemSincronizacaoDespesa) {
    setItemDoPayload(item);
    setPreview(null);
    setPreviewErro(null);
    setPreviewCarregando(true);
    axios
      .get(`/api/sincronizacao/despesas/${item.id}/preview`)
      .then(({ data }) => setPreview(data))
      .catch((err) => setPreviewErro(err.response?.data?.error ?? "Falha ao reconstruir o envio"))
      .finally(() => setPreviewCarregando(false));
  }

  async function reprocessar(id: number) {
    setReprocessando(id);
    try {
      await axios.post(`/api/sincronizacao/despesas/${id}/reprocessar`);
      carregar();
      carregarIndicadores();
    } catch (err: any) {
      setErro(err.response?.data?.error ?? "Falha ao reprocessar item");
    } finally {
      setReprocessando(null);
    }
  }

  return (
    <>
      {loadingIndicadores ? (
        <div className="mb-6 mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="rounded-lg border border-border bg-surface p-5">
              <Skeleton className="mb-2 h-3.5 w-20" />
              <Skeleton className="h-7 w-12" />
            </div>
          ))}
        </div>
      ) : (
        <div className="mb-6 mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <button
            onClick={() => alternarStatusFiltro("pendente")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "pendente" ? "border-warning ring-2 ring-warning/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "pendente" ? "opacity-40" : ""}`}
          >
            <p className="mb-2 text-[11.5px] text-muted">Pendentes</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-warning">{indicadores.pendente}</span>
          </button>
          <button
            onClick={() => alternarStatusFiltro("bloqueado")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "bloqueado" ? "border-destructive ring-2 ring-destructive/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "bloqueado" ? "opacity-40" : ""}`}
          >
            <p className="mb-2 text-[11.5px] text-muted">Bloqueados</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-destructive">{indicadores.bloqueado}</span>
          </button>
          <button
            onClick={() => alternarStatusFiltro("enviado")}
            className={`rounded-lg border p-5 text-left transition ${
              statusFiltro === "enviado" ? "border-success ring-2 ring-success/40" : "border-border hover:bg-surface-2"
            } ${statusFiltro && statusFiltro !== "enviado" ? "opacity-40" : ""}`}
          >
            <p className="mb-2 text-[11.5px] text-muted">Enviados</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-success">{indicadores.enviado}</span>
          </button>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={numratInput}
          onChange={(e) => setNumratInput(e.target.value)}
          placeholder="Nro. da RAT... (separe por vírgula)"
          className="w-56 rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <input
          value={despesaIdInput}
          onChange={(e) => setDespesaIdInput(e.target.value)}
          placeholder="Id da despesa... (separe por vírgula)"
          className="w-56 rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <MultiSelectDropdown
          opcoes={TIPO_OPCOES_DESPESA}
          selecionados={tipoFiltro}
          onChange={setTipoFiltro}
          labelTodos="Todos os tipos"
          labelSufixo="tipos"
        />
        {statusFiltro && (
          <button
            onClick={() => setStatusFiltro(null)}
            className="font-mono text-[10.5px] uppercase tracking-wide text-muted underline hover:text-foreground"
          >
            limpar filtro de situação
          </button>
        )}
      </div>

      {erro && (
        <AvisoFechavel className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {erro}
        </AvisoFechavel>
      )}

      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  ID
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  RAT
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Tipo
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Despesa
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-right font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Tentativas
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Último erro
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Criado em
                </th>
                <th className="whitespace-nowrap bg-surface-2 px-3 py-3 text-right font-mono text-[10px] font-medium uppercase tracking-wider text-muted">
                  Status
                </th>
                <th className="bg-surface-2 px-3 py-3" />
              </tr>
            </thead>
            <tbody>
              {loading &&
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-t border-border/60">
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-10" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-16" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-24" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-28" />
                    </td>
                    <td className="px-3 py-3.5 text-right">
                      <Skeleton className="ml-auto h-4 w-8" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-40" />
                    </td>
                    <td className="px-3 py-3.5">
                      <Skeleton className="h-4 w-24" />
                    </td>
                    <td className="px-3 py-3.5 text-right">
                      <Skeleton className="ml-auto h-5 w-16 rounded" />
                    </td>
                    <td className="px-3 py-3.5" />
                  </tr>
                ))}
              {!loading &&
                itens.map((item) => (
                  <tr key={item.id} className="border-t border-border/60 transition hover:bg-surface-2">
                    <td className="whitespace-nowrap px-3 py-3.5 font-mono text-sm tabular-nums text-muted">{item.id}</td>
                    <td className="whitespace-nowrap px-3 py-3.5 text-sm font-semibold">
                      {item.ratId != null ? (
                        <Link to={`/projetos/rat/${item.ratId}`} className="text-primary hover:underline">
                          {item.numrat}
                        </Link>
                      ) : (
                        item.numrat
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3.5 text-sm text-muted">{TIPO_LABEL_DESPESA[item.tipo] ?? item.tipo}</td>
                    <td className="max-w-[240px] px-3 py-3.5 text-[12.5px]">
                      <p className="truncate text-foreground" title={item.desrdv ?? undefined}>
                        {item.desrdv ?? "—"}
                      </p>
                      <p className="mt-0.5 font-mono tabular-nums text-muted">{formatMoneyDespesa(item.vlrtot)}</p>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3.5 text-right font-mono text-sm tabular-nums text-muted">{item.tentativas}</td>
                    <td className="max-w-[280px] px-3 py-3.5 text-[12px]">
                      {item.ultimoErro ? (
                        <button
                          onClick={() => setItemDoErro(item)}
                          className="block max-w-full truncate text-left text-destructive hover:underline"
                          title={item.ultimoErro}
                        >
                          {item.ultimoErro}
                        </button>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3.5 text-[12px] text-muted">{dateTimeFormatter.format(new Date(item.criadoEm))}</td>
                    <td className="whitespace-nowrap px-3 py-3.5 text-right">
                      <span
                        className={`inline-block rounded px-2 py-1 font-mono text-[10.5px] font-medium uppercase tracking-wide ${
                          statusTone[item.status] ?? statusTone.pendente
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td className="px-3 py-3.5 text-right">
                      <DropdownMenu placement="bottom-end">
                        <DropdownMenu.Trigger>
                          <button
                            className="flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label="Ações da pendência"
                          >
                            ⋯
                          </button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content>
                          <DropdownMenu.Item onSelect={() => abrirPayload(item)}>Ver payload</DropdownMenu.Item>
                          {(item.status === "bloqueado" || item.status === "pendente") && (
                            <DropdownMenu.Item onSelect={() => reprocessar(item.id)} disabled={reprocessando === item.id}>
                              {reprocessando === item.id ? "Enviando..." : "Enviar para o Senior"}
                            </DropdownMenu.Item>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu>
                    </td>
                  </tr>
                ))}
              {!loading && itens.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-sm text-muted">
                    Nenhum item encontrado com esses filtros.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          loading={loading}
          onPageChange={setPage}
          label="pendências"
          onPageSizeChange={(n) => {
            pp.mudar(n);
            setPage(1);
          }}
          acessorioPorPagina={pp.estrela}
        />
      </div>

      <Modal
        open={itemDoPayload != null}
        onClose={() => {
          setItemDoPayload(null);
          setCopiado(false);
          setPreview(null);
          setPreviewErro(null);
          setCopiadoPreview(false);
        }}
        title={`Payload — ${itemDoPayload ? TIPO_LABEL_DESPESA[itemDoPayload.tipo] ?? itemDoPayload.tipo : ""}`}
        subtitulo={itemDoPayload ? `RAT ${itemDoPayload.numrat} · pendência #${itemDoPayload.id}` : undefined}
      >
        {itemDoPayload && (
          <>
            <p className="mb-1.5 text-[11.5px] font-medium uppercase tracking-wide text-muted">
              O que seria enviado ao Senior agora
            </p>
            <p className="mb-2 text-[12px] text-muted">
              Reconstruído a partir do dado vivo (nunca do retrato abaixo) — é este XML que a operação real manda.
            </p>
            {previewCarregando ? (
              <Skeleton className="h-24 w-full" />
            ) : previewErro ? (
              <AvisoFechavel className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
                {previewErro}
              </AvisoFechavel>
            ) : preview ? (
              <>
                <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 text-[12px] text-foreground">
                  {preview.envelopeXml}
                </pre>
                <div className="mt-3 flex justify-end">
                  <button
                    onClick={async () => {
                      const ok = await copiarParaAreaDeTransferencia(preview.envelopeXml);
                      setCopiadoPreview(ok);
                    }}
                    className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
                  >
                    {copiadoPreview ? "Copiado!" : "Copiar"}
                  </button>
                </div>
              </>
            ) : null}

            <p className="mb-1.5 mt-5 text-[11.5px] font-medium uppercase tracking-wide text-muted">
              Payload salvo nesta pendência
            </p>
            <p className="mb-2 text-[12px] text-muted">
              Retrato interno tirado quando a pendência foi criada, só pra auditoria — não representa o contrato do
              Senior, os nomes de campo são outros.
            </p>
            <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 text-[12px] text-foreground">
              {JSON.stringify(itemDoPayload.payload, null, 2)}
            </pre>
            <div className="mt-3 flex justify-end">
              <button
                onClick={async () => {
                  const ok = await copiarParaAreaDeTransferencia(JSON.stringify(itemDoPayload.payload, null, 2));
                  setCopiado(ok);
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
              >
                {copiado ? "Copiado!" : "Copiar"}
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={itemDoErro != null}
        onClose={() => {
          setItemDoErro(null);
          setCopiadoErro(false);
        }}
        title={`Erro — ${itemDoErro ? TIPO_LABEL_DESPESA[itemDoErro.tipo] ?? itemDoErro.tipo : ""}`}
        subtitulo={itemDoErro ? `RAT ${itemDoErro.numrat} · pendência #${itemDoErro.id}` : undefined}
      >
        {itemDoErro && (
          <>
            <p className="whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-[12.5px] text-foreground">
              {itemDoErro.ultimoErro}
            </p>
            <div className="mt-3 flex justify-end">
              <button
                onClick={async () => {
                  const ok = await copiarParaAreaDeTransferencia(itemDoErro.ultimoErro ?? "");
                  setCopiadoErro(ok);
                }}
                className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground"
              >
                {copiadoErro ? "Copiado!" : "Copiar"}
              </button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}
