import axios from "axios";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AtividadeKanban, ColunaKanban, DetalheInfo, KanbanBoard } from "../../components/projetos/KanbanBoard";
import { AtividadesTable, FiltrosAtividades } from "../../components/projetos/AtividadesTable";
import { AtividadesFiltros } from "../../components/projetos/AtividadesFiltros";
import { regras } from "../../components/ui/padroesFiltros/regras";
import { usePadroesTela } from "../../components/ui/padroesFiltros/usePadroesTela";
import { IndicadoresProjetos, IndicadoresProjetosData, KpisAtividades, SituacaoKpi } from "../../components/projetos/IndicadoresProjetos";
import { AtividadeDetalhe } from "../../components/projetos/AtividadeDetalhe";
import { ModalObservacaoAtividade } from "../../components/projetos/ModalObservacaoAtividade";
import { DescricaoDaEmAndamento, ROTA_AJUSTAR_DESCRICOES, mensagemDePausadas, useRecusaDeInicio } from "../../components/projetos/useRecusaDeInicio";
import { CalendarioAtividades } from "../../components/projetos/CalendarioAtividades";
import { TimelineAtividades } from "../../components/projetos/TimelineAtividades";
import { WorkloadConsultores } from "../../components/projetos/WorkloadConsultores";
import { useToast } from "../../components/ui/Toast";
import { RAIA_A_FAZER, RAIA_EM_ANDAMENTO } from "../../lib/atividade-acoes";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { EVENTO_SESSAO_ALTERADA, avisarSessaoAlterada } from "../../components/projetos/VigiaFimDeJornada";
import { EstrelaVisaoPadrao } from "../../components/projetos/EstrelaVisaoPadrao";
import { useVisaoPadraoAtividades } from "../../hooks/useVisaoPadraoAtividades";
import { VisaoAtividades, visaoInicial } from "../../lib/atividadesVisao";
import { AvisoFechavel } from "../../components/ui/AvisoFechavel";

type Visao = VisaoAtividades;
const SITUACOES_VALIDAS: SituacaoKpi[] = ["backlog", "atrasadas", "concluidas"];
// O Quadro baixa só as primeiras N atividades de cada raia (menos "Em Andamento", sempre completa): o admin
// tem milhares em "A Fazer", e renderizar todas deixava a tela lenta. O usuário pede mais por raia.
const QUADRO_POR_RAIA = 10;

interface OpcaoFiltro {
  value: number;
  label: string;
}

interface DetalheSelecionado extends DetalheInfo {
  id: number;
}

// Linha devolvida por GET /atividades/:id/detalhe — a mesma de GET /atividades, com os
// bloqueios já resolvidos ("mais restritivo vence") sob o sufixo Efetivo.
type AtividadeDetalheRow = Omit<DetalheInfo, "titulo" | "bloqueadoApontamento" | "bloqueadoExcedente"> & {
  id: number;
  numprj: number | null;
  bloqueadoApontamentoEfetivo: boolean;
  bloqueadoExcedenteEfetivo: boolean;
};

// Gestor/admin parando a atividade de outra pessoa não descreve por ela.
const AVISO_DESCRICAO_DO_CONSULTOR = "Parada sem descrição nova: quem executou completa em Meus Apontamentos antes de iniciar outra atividade.";

// Pedido de observação ao sair de "Em Andamento" (mover o card ou clicar Parar) — abre
// o ModalObservacaoAtividade antes de chamar a API de verdade, ver
// moverAtividade/pararAtividade abaixo.
interface PedidoObservacao {
  atividadeId: number;
  novaColunaId?: number; // presente só quando tipo === "mover"
  // "nota" (28/08/2026): salva progresso SEM parar — ver editarNotaEmAndamento abaixo.
  tipo: "mover" | "parar" | "nota";
  titulo: string;
  // A descrição da atividade vai como informação; o campo abre com a nota de progresso que o
  // consultor já salvou, ou vazio.
  descricaoAtividade: string | null;
  itemDescricao: string | null;
  interna: boolean;
  nota: string | null;
}

interface FiltrosPatch {
  visao?: Visao;
  busca?: string;
  depexe?: string;
  colunaId?: string;
  pripro?: string;
  codfor?: string;
  atrasada?: boolean;
  situacao?: SituacaoKpi | null;
  page?: number;
}

export function Atividades() {
  // Filtros e visão ficam sincronizados na URL — mesmo padrão da Alocação: voltar de
  // uma navegação (ex.: detalhe da proposta) preserva o estado em vez de resetar.
  const [searchParams, setSearchParams] = useSearchParams();

  // Sem `?visao=` a tela abre na visão padrão do usuário (Perfil › Preferências ou a estrela ao lado das abas); quem nunca
  // escolheu, no Quadro. A preferência chega junto com o usuário, então a primeira carga já é da visão certa.
  const { padrao: visaoPadrao, salvar: salvarVisaoPadrao, salvando: salvandoVisaoPadrao } = useVisaoPadraoAtividades();
  const [visao, setVisaoState] = useState<Visao>(() => visaoInicial(searchParams.get("visao"), visaoPadrao));
  const [busca, setBuscaState] = useState(searchParams.get("busca") ?? "");
  // Só o texto digitado é "vivo" (reflete na URL e no input a cada tecla); o disparo do
  // GET /api/atividades espera o debounce, senão cada tecla recalcula o quadro inteiro.
  const buscaDebounced = useDebouncedValue(busca, 400);
  const [depexe, setDepexeState] = useState(searchParams.get("depexe") ?? "");
  const [colunaId, setColunaIdState] = useState(searchParams.get("colunaId") ?? "");
  const [pripro, setPriproState] = useState(searchParams.get("pripro") ?? "");
  const [codfor, setCodforState] = useState(searchParams.get("codfor") ?? "");
  const [atrasada, setAtrasadaState] = useState(searchParams.get("atrasada") === "true");
  const situacaoParam = searchParams.get("situacao");
  const [situacao, setSituacaoState] = useState<SituacaoKpi | null>(
    SITUACOES_VALIDAS.includes(situacaoParam as SituacaoKpi) ? (situacaoParam as SituacaoKpi) : null
  );
  // Number("") é 0 (não NaN) — sem o parâmetro na URL isso viraria erroneamente "página 0".
  const paginaParam = searchParams.get("page");
  const [page, setPageState] = useState(paginaParam ? Number(paginaParam) : 1);

  const [colunas, setColunas] = useState<ColunaKanban[]>([]);
  const [departamentos, setDepartamentos] = useState<OpcaoFiltro[]>([]);
  const [prioridades, setPrioridades] = useState<OpcaoFiltro[]>([]);
  const [consultores, setConsultores] = useState<OpcaoFiltro[]>([]);
  // O padrão do filtro de consultor (só eu, ou sem recorte se sou gestor) vem do backend,
  // junto das opções — é lá que mora a definição de "gestor". Enquanto ele não chega o
  // GET /api/atividades fica segurado: disparar antes traria o quadro de todo mundo por
  // uma fração de segundo, pra logo depois encolher pro meu.
  //
  // Se a URL já traz `codfor` (link compartilhado, voltar de um detalhe, janela flutuante) não há padrão a
  // esperar: o filtro já está decidido e a lista dispara junto com as opções, sem a cascata.
  const [padraoResolvido, setPadraoResolvido] = useState(searchParams.get("codfor") !== null);
  // A URL manda no padrão: chegar em /projetos/atividades?codfor=... (link compartilhado,
  // voltar de um detalhe) tem que preservar a seleção. Lido uma vez, na montagem.
  const urlTinhaCodfor = useRef(searchParams.get("codfor") !== null);
  // Situações (raias) marcadas ao abrir a tela: "A Fazer" e "Em Andamento" (o que ainda pede ação). Os ids vêm de
  // /quadro-colunas, por isso o padrão só é aplicado quando elas chegam. Mesma regra do consultor: a URL manda (link
  // compartilhado, F5, voltar de um detalhe), e um KPI na URL também (o KPI é o critério de situação, ver clicarKpi).
  const urlTinhaSituacao = useRef(searchParams.has("colunaId") || searchParams.has("situacao"));
  const colunaIdPadrao = useRef("");
  // As opções (e o padrão "esperto" de consultor e situações) chegaram: os padrões salvos pela estrela podem ser validados e aplicados.
  const [opcoesProntas, setOpcoesProntas] = useState(false);
  const [opcoesFalharam, setOpcoesFalharam] = useState(false);
  const [atividades, setAtividades] = useState<AtividadeKanban[]>([]);
  const [total, setTotal] = useState(0);
  const [kpis, setKpis] = useState<KpisAtividades | null>(null);
  const [indicadores, setIndicadores] = useState<IndicadoresProjetosData | null>(null);
  const [loading, setLoading] = useState(true);
  // Total de cada raia no servidor (depois dos filtros) — o Quadro baixa só parte dela.
  const [totaisPorRaia, setTotaisPorRaia] = useState<Record<string, number>>({});
  // Quanto o usuário já pediu pra ver de cada raia ("todos" ou uma quantidade). Vai junto de todo
  // recarregamento, senão um refresh (nota salva, sessão alterada...) encolheria de volta pra QUADRO_POR_RAIA.
  const [limiteRaia, setLimiteRaia] = useState<Record<number, number | "todos">>({});
  const [carregandoRaia, setCarregandoRaia] = useState<number | null>(null);
  // Último id baixado de cada raia na leitura sequencial (carga inicial + "carregar mais"). É o cursor do
  // próximo "carregar mais"; cards que entram na raia por arraste não mexem nele.
  const cursorRaia = useRef<Record<number, number>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<DetalheSelecionado | null>(null);
  const [processando, setProcessando] = useState<Set<number>>(new Set());
  const [pedidoObservacao, setPedidoObservacao] = useState<PedidoObservacao | null>(null);
  const toast = useToast();
  const navigate = useNavigate();
  const recusaDeInicio = useRecusaDeInicio(() => navigate(ROTA_AJUSTAR_DESCRICOES));

  // ?atividade=:id (link de notificação, ver NotificacoesSino) abre o painel direto, sem
  // depender de a atividade estar na página/filtro atual. Mesma rota e mesmo mapeamento que
  // Aprovações usa pro "Ver atividade". Reage à URL pra funcionar com a tela já aberta.
  const atividadeParam = searchParams.get("atividade");
  useEffect(() => {
    const id = Number(atividadeParam);
    if (!atividadeParam || !Number.isFinite(id)) return;
    axios
      .get<{ atividade: AtividadeDetalheRow }>(`/api/atividades/${id}/detalhe`)
      .then(({ data: { atividade: a } }) =>
        setDetalhe({
          ...a,
          titulo: `Proposta ${a.codpro} · Projeto ${a.numprj ?? "—"}`,
          bloqueadoApontamento: a.bloqueadoApontamentoEfetivo,
          bloqueadoExcedente: a.bloqueadoExcedenteEfetivo,
        })
      )
      .catch((err) => toast.mostrar(err.response?.data?.error ?? "Não foi possível abrir esta atividade", "destructive"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atividadeParam]);

  function fecharDetalhe() {
    setDetalhe(null);
    // Tira o ?atividade= pra um F5 não reabrir o painel; os filtros ficam.
    if (searchParams.has("atividade")) {
      const params = new URLSearchParams(searchParams);
      params.delete("atividade");
      setSearchParams(params, { replace: true });
    }
  }

  function atualizarFiltros(patch: FiltrosPatch) {
    const mudouFiltro =
      patch.busca !== undefined ||
      patch.depexe !== undefined ||
      patch.colunaId !== undefined ||
      patch.pripro !== undefined ||
      patch.codfor !== undefined ||
      patch.atrasada !== undefined ||
      patch.situacao !== undefined;
    const proximo = {
      visao: patch.visao ?? visao,
      busca: patch.busca ?? busca,
      depexe: patch.depexe ?? depexe,
      colunaId: patch.colunaId ?? colunaId,
      pripro: patch.pripro ?? pripro,
      codfor: patch.codfor ?? codfor,
      atrasada: patch.atrasada ?? atrasada,
      situacao: patch.situacao !== undefined ? patch.situacao : situacao,
      page: patch.page ?? (mudouFiltro ? 1 : page),
    };
    setVisaoState(proximo.visao);
    setBuscaState(proximo.busca);
    setDepexeState(proximo.depexe);
    setColunaIdState(proximo.colunaId);
    setPriproState(proximo.pripro);
    setCodforState(proximo.codfor);
    setAtrasadaState(proximo.atrasada);
    setSituacaoState(proximo.situacao);
    setPageState(proximo.page);

    const params = new URLSearchParams();
    // A visão só vai para a URL quando não é a padrão do usuário (sem o parâmetro, a tela abre na padrão).
    if (proximo.visao !== visaoPadrao) params.set("visao", proximo.visao);
    if (proximo.busca) params.set("busca", proximo.busca);
    if (proximo.depexe) params.set("depexe", proximo.depexe);
    // "Todas as situações" vai como `colunaId=` vazio quando há padrão: sem o parâmetro, um F5 voltaria ao padrão.
    if (proximo.colunaId || colunaIdPadrao.current) params.set("colunaId", proximo.colunaId);
    if (proximo.pripro) params.set("pripro", proximo.pripro);
    if (proximo.codfor) params.set("codfor", proximo.codfor);
    if (proximo.atrasada) params.set("atrasada", "true");
    if (proximo.situacao) params.set("situacao", proximo.situacao);
    if (proximo.page > 1) params.set("page", String(proximo.page));
    setSearchParams(params, { replace: true });
    // Outro recorte, outras raias: o que foi expandido antes não vale mais.
    if (mudouFiltro) setLimiteRaia({});
  }

  // Clicar num KPI vira o único critério de "situação" da lista/quadro; clicar de novo
  // desliga. Também zera "só atrasadas" e as situações (raias) marcadas pra não ficarem
  // contraditórios (ex.: KPI "concluídas" + "atrasada" ou + raias "A Fazer"/"Em Andamento"
  // nunca bateria com nenhuma linha). Desligar o KPI devolve as situações padrão.
  function clicarKpi(tipo: SituacaoKpi) {
    if (situacao === tipo) {
      desligarKpi();
      return;
    }
    atualizarFiltros({ situacao: tipo, atrasada: false, colunaId: "" });
  }

  function desligarKpi() {
    atualizarFiltros({ situacao: null, colunaId: colunaIdPadrao.current });
  }

  function parametrosDosFiltros() {
    return {
      busca: buscaDebounced || undefined,
      depexe: depexe || undefined,
      colunaId: colunaId || undefined,
      pripro: pripro || undefined,
      codfor: codfor || undefined,
      atrasada: atrasada || undefined,
      situacao: situacao || undefined,
      // Só o Quadro corta por raia; as outras visões desenham o conjunto inteiro.
      porRaia: visao === "quadro" ? QUADRO_POR_RAIA : undefined,
      limites:
        visao === "quadro"
          ? Object.entries(limiteRaia)
              .map(([raia, quantidade]) => `${raia}:${quantidade}`)
              .join(",") || undefined
          : undefined,
      // Nenhuma visão pagina no servidor: a Lista agrupa por proposta + consultor e
      // pagina por GRUPO, então precisa do conjunto completo — paginar por atividade
      // partiria um grupo ao meio entre duas páginas. As demais visões sempre
      // precisaram do conjunto inteiro.
    };
  }

  // Atualiza SÓ as linhas que uma ação acabou de mudar (iniciar, parar, mover, salvar nota), em vez de
  // recarregar o quadro todo: o servidor devolve as linhas pedidas (já sujeitas aos filtros atuais) e os KPIs.
  // Entram também as irmãs do mesmo item que estão na tela — `itemAlocado`/`itemRealizado` somam todas as
  // atividades do item, então mudam junto — e a atividade que foi pausada para esta iniciar. Quem deixou de
  // atender aos filtros sai da lista (não vem na resposta). Falhou? Cai no carregamento completo.
  async function atualizarLinhas(idsAlterados: Array<number | null | undefined>) {
    const ids = new Set(idsAlterados.filter((id): id is number => id != null));
    const chavesDoItem = new Set(
      atividades.filter((a) => ids.has(a.id)).map((a) => `${a.codemp}-${a.codpro}-${a.seqite}`)
    );
    for (const a of atividades) {
      if (chavesDoItem.has(`${a.codemp}-${a.codpro}-${a.seqite}`)) ids.add(a.id);
    }
    try {
      const { data } = await axios.get("/api/atividades", {
        params: { ...parametrosDosFiltros(), ids: [...ids].join(",") },
      });
      setAtividades((atual) => [...atual.filter((a) => !ids.has(a.id)), ...data.rows].sort((a, b) => a.id - b.id));
      setTotal(data.total);
      setTotaisPorRaia(data.totaisPorRaia ?? {});
      setKpis(data.kpis);
      setErro(null);
    } catch {
      carregar();
    }
  }

  // "Carregar mais" de uma raia do Quadro: as próximas `quantidade` depois do cursor da raia, ou todas as que
  // faltam. Soma ao que já está na tela e guarda o novo tamanho em `limiteRaia` pros recarregamentos.
  async function carregarMaisDaRaia(colunaId: number, quantidade: number | "todos") {
    if (carregandoRaia !== null) return;
    setCarregandoRaia(colunaId);
    try {
      const { data } = await axios.get("/api/atividades", {
        params: {
          ...parametrosDosFiltros(),
          porRaia: undefined,
          limites: undefined,
          raia: colunaId,
          depois: cursorRaia.current[colunaId] ?? 0,
          limite: quantidade === "todos" ? undefined : quantidade,
        },
      });
      const novas: AtividadeKanban[] = data.rows;
      const idsNovos = new Set(novas.map((a) => a.id));
      setAtividades((atual) => [...atual.filter((a) => !idsNovos.has(a.id)), ...novas].sort((a, b) => a.id - b.id));
      setTotaisPorRaia(data.totaisPorRaia ?? {});
      cursorRaia.current[colunaId] = novas.reduce((maior, a) => Math.max(maior, a.id), cursorRaia.current[colunaId] ?? 0);
      setLimiteRaia((atual) => {
        const anterior = atual[colunaId] ?? QUADRO_POR_RAIA;
        return { ...atual, [colunaId]: quantidade === "todos" || anterior === "todos" ? "todos" : anterior + quantidade };
      });
    } catch (err: any) {
      toast.mostrar(err.response?.data?.error ?? "Não foi possível carregar mais atividades", "destructive");
    } finally {
      setCarregandoRaia(null);
    }
  }

  function carregar() {
    setLoading(true);
    axios
      .get("/api/atividades", { params: parametrosDosFiltros() })
      .then(({ data }) => {
        setAtividades(data.rows);
        setTotal(data.total);
        setTotaisPorRaia(data.totaisPorRaia ?? {});
        const cursores: Record<number, number> = {};
        for (const a of data.rows as AtividadeKanban[]) {
          if (a.colunaId != null) cursores[a.colunaId] = Math.max(cursores[a.colunaId] ?? 0, a.id);
        }
        cursorRaia.current = cursores;
        setKpis(data.kpis);
        setErro(null);
      })
      .catch((err) => setErro(err.response?.data?.error ?? "Falha ao carregar atividades"))
      .finally(() => setLoading(false));
  }

  function carregarIndicadores() {
    axios.get("/api/atividades/indicadores").then(({ data }) => setIndicadores(data));
  }

  // Padrão de cada filtro (estrela, 03/11/2026), salvo por usuário. Vale mais que o padrão "esperto" da tela (eu como consultor, raias
  // A Fazer + Em Andamento) e menos que a URL (link compartilhado, F5, voltar de um detalhe). Aplicado uma vez, antes da 1ª consulta.
  // Os setters vão direto no estado (não em atualizarFiltros, que lê o render atual: várias chamadas seguidas desfariam umas às outras).
  const lista = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean).map(Number);
  const [daUrlPadroes] = useState(() =>
    (
      [
        ["depexe", "depexe"],
        ["colunaId", "colunaId"],
        ["colunaId", "situacao"],
        ["pripro", "pripro"],
        ["codfor", "codfor"],
        ["atrasada", "atrasada"],
      ] as const
    )
      .filter(([, chave]) => searchParams.has(chave))
      .map(([campo]) => campo)
  );
  const padroes = usePadroesTela({
    tela: "projetos.atividades",
    opcoesProntas,
    opcoesFalharam,
    daUrl: daUrlPadroes,
    campos: {
      depexe: {
        rotulo: "Departamento",
        atual: lista(depexe),
        aplicar: (v: number[]) => setDepexeState(v.join(",")),
        validar: regras.lista("number", departamentos.map((o) => o.value)),
      },
      colunaId: {
        rotulo: "Situação",
        atual: lista(colunaId),
        aplicar: (v: number[]) => setColunaIdState(v.join(",")),
        validar: regras.lista("number", colunas.map((c) => c.id)),
      },
      pripro: {
        rotulo: "Prioridade",
        atual: lista(pripro),
        aplicar: (v: number[]) => setPriproState(v.join(",")),
        validar: regras.lista("number", prioridades.map((o) => o.value)),
      },
      codfor: {
        rotulo: "Consultor",
        atual: lista(codfor),
        aplicar: (v: number[]) => setCodforState(v.join(",")),
        validar: regras.lista("number", consultores.map((o) => o.value)),
      },
      atrasada: { rotulo: "Só atrasadas", atual: atrasada, aplicar: setAtrasadaState, validar: regras.booleano(), semOpcoes: true },
    },
  });

  useEffect(() => {
    Promise.all([axios.get("/api/atividades/quadro-colunas"), axios.get("/api/atividades/opcoes-filtro")])
      .then(([colunasRes, opcoesRes]) => {
        setColunas(colunasRes.data.colunas);
        setDepartamentos(opcoesRes.data.departamentos);
        setPrioridades(opcoesRes.data.prioridades);
        setConsultores(opcoesRes.data.consultores);
        const colunasRecebidas: ColunaKanban[] = colunasRes.data.colunas;
        colunaIdPadrao.current = colunasRecebidas
          .filter((c) => c.nome === RAIA_A_FAZER || c.nome === RAIA_EM_ANDAMENTO)
          .map((c) => c.id)
          .join(",");
        // Um único atualizarFiltros: ele lê o estado do render atual, então duas chamadas seguidas desfariam a primeira.
        const patch: FiltrosPatch = {};
        const padrao: number[] = opcoesRes.data.consultorPadrao ?? [];
        if (!urlTinhaCodfor.current && padrao.length > 0) patch.codfor = padrao.join(",");
        if (!urlTinhaSituacao.current && colunaIdPadrao.current) patch.colunaId = colunaIdPadrao.current;
        if (Object.keys(patch).length > 0) atualizarFiltros(patch);
        setOpcoesProntas(true);
      })
      .catch(() => setOpcoesFalharam(true))
      // `finally`, não `then`: se as opções falharem o padrão não vem, mas a lista ainda
      // tem que carregar — segurar pra sempre deixaria a tela vazia por causa de um filtro.
      .finally(() => setPadraoResolvido(true));
    carregarIndicadores();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!padraoResolvido || !padroes.pronto) return;
    carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [padraoResolvido, padroes.pronto, visao, buscaDebounced, depexe, colunaId, pripro, codfor, atrasada, situacao, page]);

  // O VigiaFimDeJornada vive no AppShell e não compartilha estado com esta tela. Quando
  // ele prorroga ou encerra uma sessão, o card aqui ainda está com o `sessaoLimite`
  // antigo — e o cronômetro fica congelado no limite vencido mesmo depois do consultor
  // confirmar que ia trabalhar mais. Este ouvinte é o que destrava.
  //
  // `iniciarAtividade` (Kanban e Lista) também dispara este mesmo evento ao iniciar com
  // sucesso — e é aí que o bug aparecia: com `[]` de dependência, o efeito assina o
  // listener UMA vez só, na montagem, e a função `recarregar` fechava sobre o `carregar`
  // daquele primeiro render — que por sua vez tinha fechado sobre `codfor` (e os demais
  // filtros) como estavam ANTES do padrão "só eu" ser aplicado (ele chega depois, via
  // GET /opcoes-filtro, assíncrono). Resultado: o chip do filtro e a URL mostravam o
  // consultor certo, mas cada início de atividade recarregava com os filtros de quando a
  // tela abriu, sem o `codfor`, e sobrescrevia a lista com a de todo mundo.
  //
  // Refs "ao vivo" em vez de por no array de dependências: `carregar`/`carregarIndicadores`
  // são funções simples, recriadas a cada render (não memoizadas), então guardar a mais
  // recente aqui e reassinar o listener sempre que o filtro mudar teria o mesmo efeito com
  // mais churn de addEventListener/removeEventListener — e, principal motivo, deixaria a
  // correção refém de alguém lembrar de incluir todo filtro novo nas duas listas de
  // dependência (a desta e a do efeito de cima) pra sempre ficarem em sincronia.
  const carregarRef = useRef(carregar);
  carregarRef.current = carregar;
  const carregarIndicadoresRef = useRef(carregarIndicadores);
  carregarIndicadoresRef.current = carregarIndicadores;
  // `iniciarAtividade` dispara o mesmo evento (pro vigia consultar na hora) mas já atualiza a própria
  // linha; sem este sinal o ouvinte abaixo recarregaria o quadro inteiro por cima, desfazendo o ganho.
  const eventoDestaTela = useRef(false);
  useEffect(() => {
    function recarregar() {
      if (eventoDestaTela.current) return;
      carregarRef.current();
      carregarIndicadoresRef.current();
    }
    window.addEventListener(EVENTO_SESSAO_ALTERADA, recarregar);
    return () => window.removeEventListener(EVENTO_SESSAO_ALTERADA, recarregar);
  }, []);

  // Baixa imediata da sessão que atingiu o limite (teto de horas ou fim do expediente).
  // Sem isto o card fica visivelmente correndo além do que vai contar até a varredura
  // passar, de 5 em 5 minutos — a varredura continua existindo como rede de segurança pra
  // quem fechou o navegador, e grava exatamente o mesmo instante.
  //
  // UM efeito pra todas as atividades, e não um por card: com N cards vencidos, um por
  // card dispararia N requisições concorrentes e cada `carregar()` remontaria a lista no
  // meio das outras. O tique é de 30s porque o instante gravado não depende de quando a
  // baixa sai — só a percepção na tela.
  const encerramentosDisparados = useRef<Set<string>>(new Set());
  useEffect(() => {
    // SÓ teto de horas. O limite de expediente passou a ser tratado pelo VigiaFimDeJornada,
    // que pergunta antes de encerrar; se este efeito continuasse pegando expediente,
    // encerraria a sessão sem esperar a resposta, competindo com o vigia.
    const vencidas = () =>
      atividades.filter(
        (a) =>
          a.sessaoAtualInicio &&
          a.sessaoLimite &&
          a.sessaoLimiteMotivo === "teto_atingido" &&
          new Date(a.sessaoLimite).getTime() <= Date.now()
      );

    async function encerrarVencidas() {
      for (const a of vencidas()) {
        // Chave inclui o início da sessão: uma sessão NOVA na mesma atividade precisa
        // poder ser encerrada de novo mais tarde.
        const chave = `${a.id}-${a.sessaoAtualInicio}`;
        if (encerramentosDisparados.current.has(chave)) continue;
        encerramentosDisparados.current.add(chave);
        try {
          const { data } = await axios.post(`/api/atividades/${a.id}/encerrar-automatico`);
          if (data?.encerrada) {
            toast.mostrar(`Proposta ${a.codpro}: ${data.mensagem}`, "warning");
            carregar();
            carregarIndicadores();
          }
        } catch {
          // 409 = o servidor recalculou e ainda não venceu (relógio do navegador
          // adiantado). Libera a chave pra tentar de novo no próximo tique.
          encerramentosDisparados.current.delete(chave);
        }
      }
    }

    encerrarVencidas();
    const intervalo = setInterval(encerrarVencidas, 30_000);
    return () => clearInterval(intervalo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atividades]);

  async function executarMovimentacao(
    atividadeId: number,
    novaColunaId: number,
    observacao: string | null,
    daEmAndamento?: DescricaoDaEmAndamento
  ) {
    const anterior = atividades;
    const alvo = atividades.find((a) => a.id === atividadeId);
    setAtividades((atual) => atual.map((a) => (a.id === atividadeId ? { ...a, colunaId: novaColunaId } : a)));
    try {
      const { data } = await axios.patch(`/api/atividades/${atividadeId}/mover`, {
        colunaId: novaColunaId,
        observacao: observacao || undefined,
        ...daEmAndamento,
      });
      if (alvo?.coluna?.nome === RAIA_EM_ANDAMENTO && !alvo.souOExecutor) toast.mostrar(AVISO_DESCRICAO_DO_CONSULTOR, "neutral");
      // Regra de 1 atividade em andamento por consultor: arrastar um card pra "Em Andamento"
      // com outro já lá pausa o outro automaticamente — mesmo aviso que o botão Iniciar já
      // mostra (ver iniciarAtividade), pra não sumir uma atividade sem explicação.
      const avisoPausadas = mensagemDePausadas(data?.pausadas, alvo?.codpro ?? atividadeId);
      if (avisoPausadas) toast.mostrar(avisoPausadas, "warning");
      // Só vem preenchido quando o card ENTROU em execução perto do teto (ver
      // avaliarEntradaEmExecucao) — arrastar pra qualquer outra raia nunca avisa.
      if (data?.aviso) toast.mostrar(data.aviso, "warning");
      // Saiu de execução DEPOIS do limite: o servidor cortou o fim no teto/expediente e o
      // tempo além disso não foi registrado — sem este aviso ele sumiria sem explicação.
      if (data?.fimCortado) toast.mostrar(data.fimCortado, "warning");
      atualizarLinhas([atividadeId, ...((data?.pausadas ?? []) as { id: number }[]).map((p) => p.id)]);
      carregarIndicadores();
    } catch (err: any) {
      setAtividades(anterior);
      if (
        recusaDeInicio.tratarRecusa(err, (extras) => executarMovimentacao(atividadeId, novaColunaId, observacao, extras), `Proposta ${alvo?.codpro ?? atividadeId}`)
      )
        return;
      // Teto estourado volta 409 e é o caso mais provável aqui — o toast dá mais destaque
      // que a faixa de erro do topo, que passa despercebida depois de arrastar um card.
      const mensagem = err.response?.data?.error ?? "Falha ao mover atividade";
      if (err.response?.status === 409 || err.response?.data?.codigo === "descricao_invalida") toast.mostrar(mensagem, "destructive");
      else setErro(mensagem);
    }
  }

  function pedidoDe(atividadeId: number, tipo: PedidoObservacao["tipo"], novaColunaId?: number): PedidoObservacao {
    const alvo = atividades.find((a) => a.id === atividadeId);
    return {
      atividadeId,
      novaColunaId,
      tipo,
      titulo: `Proposta ${alvo?.codpro ?? atividadeId}`,
      descricaoAtividade: alvo?.descricaoAtividade ?? null,
      itemDescricao: alvo?.itemDescricao ?? null,
      interna: alvo?.interna ?? false,
      nota: alvo?.notaEmAndamento ?? null,
    };
  }

  // Sair de "Em Andamento" (mover pra qualquer outra coluna) exige que o consultor diga o que
  // fez antes de mover de verdade — ver PedidoObservacao/resolverPedidoObservacao. Quem não é
  // o dono move direto, sem descrever por ele.
  function moverAtividade(atividadeId: number, novaColunaId: number) {
    const alvo = atividades.find((a) => a.id === atividadeId);
    if (alvo?.coluna?.nome === RAIA_EM_ANDAMENTO && alvo.colunaId !== novaColunaId && alvo.souOExecutor) {
      setPedidoObservacao(pedidoDe(atividadeId, "mover", novaColunaId));
      return;
    }
    executarMovimentacao(atividadeId, novaColunaId, null);
  }

  async function iniciarAtividade(atividadeId: number, daEmAndamento?: DescricaoDaEmAndamento) {
    const colunaEmAndamento = colunas.find((c) => c.nome === RAIA_EM_ANDAMENTO) ?? null;
    const alvo = atividades.find((a) => a.id === atividadeId);
    const anterior = atividades;
    setProcessando((atual) => new Set(atual).add(atividadeId));
    // Otimista: já mostra o card em "Em Andamento" com o cronômetro começando agora;
    // se o servidor recusar (409/403) ou pausar outra atividade, `carregar()` corrige
    // tudo de qualquer forma — o rollback abaixo só cobre erro de rede/servidor fora do ar.
    if (colunaEmAndamento) {
      setAtividades((atual) =>
        atual.map((a) =>
          a.id === atividadeId
            ? { ...a, colunaId: colunaEmAndamento.id, coluna: colunaEmAndamento, sessaoAtualInicio: new Date().toISOString() }
            : a
        )
      );
    }
    try {
      const { data } = await axios.post(`/api/atividades/${atividadeId}/start`, daEmAndamento);
      const avisoPausadas = mensagemDePausadas(data.pausadas, alvo?.codpro ?? atividadeId);
      if (avisoPausadas) toast.mostrar(avisoPausadas, "warning");
      // Teto de horas perto do fim: a atividade iniciou, mas o consultor precisa saber
      // agora — descobrir só na hora de confirmar o apontamento seria tarde.
      if (data.aviso) toast.mostrar(data.aviso, "warning");
      // Iniciar fora do expediente cria uma sessao cujo limite ja nasce vencido: o vigia
      // precisa consultar AGORA pra abrir o alerta, em vez de so no proximo tique de 30s.
      eventoDestaTela.current = true;
      try {
        avisarSessaoAlterada();
      } finally {
        eventoDestaTela.current = false;
      }
      atualizarLinhas([atividadeId, ...((data.pausadas ?? []) as { id: number }[]).map((p) => p.id)]);
      carregarIndicadores();
    } catch (err: any) {
      setAtividades(anterior);
      if (!recusaDeInicio.tratarRecusa(err, (extras) => iniciarAtividade(atividadeId, extras), `Proposta ${alvo?.codpro ?? atividadeId}`)) {
        toast.mostrar(err.response?.data?.error ?? "Falha ao iniciar atividade", "destructive");
      }
    } finally {
      setProcessando((atual) => {
        const proximo = new Set(atual);
        proximo.delete(atividadeId);
        return proximo;
      });
    }
  }

  async function executarParada(atividadeId: number, observacao: string | null) {
    const souOExecutor = atividades.find((a) => a.id === atividadeId)?.souOExecutor ?? true;
    const colunaAFazer = colunas.find((c) => c.nome === RAIA_A_FAZER) ?? null;
    const anterior = atividades;
    setProcessando((atual) => new Set(atual).add(atividadeId));
    if (colunaAFazer) {
      setAtividades((atual) =>
        atual.map((a) =>
          a.id === atividadeId ? { ...a, colunaId: colunaAFazer.id, coluna: colunaAFazer, sessaoAtualInicio: null } : a
        )
      );
    }
    try {
      const { data } = await axios.post(`/api/atividades/${atividadeId}/stop`, { observacao: observacao || undefined });
      // Parou depois do limite: o servidor cortou o fim no teto/expediente. Avisar é o que
      // impede o consultor de achar que o tempo todo foi registrado.
      if (data?.fimCortado) toast.mostrar(data.fimCortado, "warning");
      if (!souOExecutor) toast.mostrar(AVISO_DESCRICAO_DO_CONSULTOR, "neutral");
      atualizarLinhas([atividadeId]);
      carregarIndicadores();
    } catch (err: any) {
      setAtividades(anterior);
      toast.mostrar(err.response?.data?.error ?? "Falha ao parar atividade", "destructive");
    } finally {
      setProcessando((atual) => {
        const proximo = new Set(atual);
        proximo.delete(atividadeId);
        return proximo;
      });
    }
  }

  // "Parar" só existe quando a atividade já está em "Em Andamento" (podeParar). O dono sempre
  // descreve antes de parar de verdade; gestor/admin para direto.
  function pararAtividade(atividadeId: number) {
    const alvo = atividades.find((a) => a.id === atividadeId);
    if (alvo && !alvo.souOExecutor) {
      executarParada(atividadeId, null);
      return;
    }
    setPedidoObservacao(pedidoDe(atividadeId, "parar"));
  }

  // Salva um rascunho do que está sendo feito SEM parar o cronômetro (28/08/2026) — mesmo
  // modal do "Parar", pergunta e rótulo de fechar diferentes (ver resolverPedidoObservacao e
  // o render do modal mais abaixo).
  function editarNotaEmAndamento(atividadeId: number) {
    setPedidoObservacao(pedidoDe(atividadeId, "nota"));
  }

  async function executarSalvarNota(atividadeId: number, texto: string) {
    setProcessando((atual) => new Set(atual).add(atividadeId));
    try {
      await axios.patch(`/api/atividades/${atividadeId}/observacao`, { observacao: texto });
      // Recarrega pra já vir com o texto fresco do servidor — reabrir o lápis (mesmo depois
      // de F5) precisa mostrar o que acabou de ser salvo, não a descrição genérica.
      atualizarLinhas([atividadeId]);
    } catch (err: any) {
      toast.mostrar(err.response?.data?.error ?? "Falha ao salvar a observação", "destructive");
    } finally {
      setProcessando((atual) => {
        const proximo = new Set(atual);
        proximo.delete(atividadeId);
        return proximo;
      });
    }
  }

  function resolverPedidoObservacao(observacao: string) {
    if (!pedidoObservacao) return;
    const { atividadeId, novaColunaId, tipo } = pedidoObservacao;
    setPedidoObservacao(null);
    if (tipo === "mover" && novaColunaId != null) executarMovimentacao(atividadeId, novaColunaId, observacao);
    else if (tipo === "parar") executarParada(atividadeId, observacao);
    else if (tipo === "nota") executarSalvarNota(atividadeId, observacao);
  }

  function abrirDetalhe(atividadeId: number, info: DetalheInfo) {
    setDetalhe({ id: atividadeId, ...info });
  }

  // A visão aberta vira a padrão: grava e tira o `?visao=` da URL, que agora é redundante.
  async function tornarVisaoPadrao() {
    if (!(await salvarVisaoPadrao(visao)) || !searchParams.has("visao")) return;
    const params = new URLSearchParams(searchParams);
    params.delete("visao");
    setSearchParams(params, { replace: true });
  }

  const tabClass = (ativa: boolean) =>
    `rounded-md px-3 py-1.5 text-sm font-medium transition ${
      ativa ? "bg-primary text-primary-foreground" : "text-muted hover:bg-surface-2 hover:text-foreground"
    }`;

  const filtros: FiltrosAtividades = { busca, depexe, colunaId, pripro, codfor, atrasada };

  return (
    <div>
      <p className="mb-4 font-mono text-[10px] font-medium uppercase tracking-widest text-muted">
        Gestão de Projetos · Atividades
      </p>

      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold text-foreground">Atividades</h1>
          <p className="mt-1 text-sm text-muted">Acompanhe e movimente as atividades das propostas do seu time.</p>
        </div>
        <div className="flex items-center gap-1">
          <div className="flex flex-wrap gap-2 rounded-md border border-border p-1">
            <button onClick={() => atualizarFiltros({ visao: "quadro" })} className={tabClass(visao === "quadro")}>
              Quadro
            </button>
            <button onClick={() => atualizarFiltros({ visao: "lista" })} className={tabClass(visao === "lista")}>
              Lista
            </button>
            <button onClick={() => atualizarFiltros({ visao: "calendario" })} className={tabClass(visao === "calendario")}>
              Calendário
            </button>
            <button onClick={() => atualizarFiltros({ visao: "timeline" })} className={tabClass(visao === "timeline")}>
              Timeline
            </button>
            <button onClick={() => atualizarFiltros({ visao: "workload" })} className={tabClass(visao === "workload")}>
              Workload
            </button>
          </div>
          <EstrelaVisaoPadrao visao={visao} padrao={visaoPadrao} salvando={salvandoVisaoPadrao} onTornarPadrao={tornarVisaoPadrao} />
        </div>
      </div>

      <IndicadoresProjetos dados={indicadores} kpis={kpis} situacaoAtiva={situacao} onKpiClick={clicarKpi} loading={loading} />

      {erro && (
        <AvisoFechavel className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {erro}
        </AvisoFechavel>
      )}

      {visao === "lista" ? (
        <AtividadesTable
          rows={atividades}
          total={total}
          page={page}
          loading={loading}
          colunas={colunas}
          departamentos={departamentos}
          prioridades={prioridades}
          consultores={consultores}
          filtros={filtros}
          situacaoKpi={situacao}
          onFiltros={(patch) => atualizarFiltros(patch)}
          onPageChange={(novaPagina) => atualizarFiltros({ page: novaPagina })}
          onLimparKpi={desligarKpi}
          estrela={padroes.estrela}
          onMover={moverAtividade}
          onAbrirDetalhe={abrirDetalhe}
          onIniciar={iniciarAtividade}
          onParar={pararAtividade}
          onEditarNota={editarNotaEmAndamento}
          processando={processando}
        />
      ) : loading && atividades.length === 0 ? (
        <p className="text-sm text-muted">Carregando...</p>
      ) : visao === "quadro" ? (
        <div>
          <AtividadesFiltros
            colunas={colunas}
            departamentos={departamentos}
            prioridades={prioridades}
            consultores={consultores}
            filtros={filtros}
            situacaoKpi={situacao}
            onFiltros={(patch) => atualizarFiltros(patch)}
            onLimparKpi={desligarKpi}
            estrela={padroes.estrela}
          />
          <KanbanBoard
            colunas={colunas}
            atividades={atividades}
            onMover={moverAtividade}
            onAbrirDetalhe={abrirDetalhe}
            onIniciar={iniciarAtividade}
            onParar={pararAtividade}
            onEditarNota={editarNotaEmAndamento}
            processando={processando}
            totaisPorRaia={totaisPorRaia}
            onCarregarMais={carregarMaisDaRaia}
            carregandoRaia={carregandoRaia}
          />
        </div>
      ) : visao === "calendario" ? (
        <CalendarioAtividades atividades={atividades} onAbrirDetalhe={abrirDetalhe} />
      ) : visao === "timeline" ? (
        <TimelineAtividades atividades={atividades} onAbrirDetalhe={abrirDetalhe} />
      ) : (
        <WorkloadConsultores
          itens={indicadores?.porConsultor ?? []}
          porSituacao={indicadores?.porSituacao ?? []}
          porDepartamento={indicadores?.porDepartamento ?? []}
        />
      )}

      {detalhe && (
        <AtividadeDetalhe
          atividadeId={detalhe.id}
          titulo={detalhe.titulo}
          podeEditar={detalhe.podeEditar}
          dataPrevistaInicio={detalhe.dataPrevistaInicio}
          dataPrevistaFim={detalhe.dataPrevistaFim}
          codemp={detalhe.codemp}
          codpro={detalhe.codpro}
          itemDescricao={detalhe.itemDescricao}
          itemQtdhor={detalhe.itemQtdhor}
          itemAlocado={detalhe.itemAlocado}
          itemRealizado={detalhe.itemRealizado}
          horasRealizadas={detalhe.horasRealizadas}
          estruturaNome={detalhe.estruturaNome}
          estruturaPercentual={detalhe.estruturaPercentual}
          estruturaAtividadeId={detalhe.estruturaAtividadeId}
          depexeLabel={detalhe.depexeLabel}
          podeVerCronograma={detalhe.podeVerCronograma}
          qtdhorPrevisto={detalhe.qtdhorPrevisto}
          horasExcedentes={detalhe.horasExcedentes}
          podeAutorizarExcedente={detalhe.podeAutorizarExcedente}
          souOExecutor={detalhe.souOExecutor}
          bloqueadoApontamento={detalhe.bloqueadoApontamento}
          bloqueadoExcedente={detalhe.bloqueadoExcedente}
          // Mudar o excedente muda o teto do card, então a lista/quadro recarrega.
          onExcedenteAlterado={carregar}
          onClose={fecharDetalhe}
        />
      )}

      {pedidoObservacao && (
        <ModalObservacaoAtividade
          titulo={pedidoObservacao.titulo}
          descricaoAtividade={pedidoObservacao.descricaoAtividade}
          itemDescricao={pedidoObservacao.itemDescricao}
          interna={pedidoObservacao.interna}
          nota={pedidoObservacao.nota}
          onConfirmar={resolverPedidoObservacao}
          // Cancelar não para, não move e não salva nada.
          onCancelar={() => setPedidoObservacao(null)}
          {...(pedidoObservacao.tipo === "nota" ? { pergunta: "O que está sendo feito?" } : {})}
        />
      )}

      {recusaDeInicio.modais}
    </div>
  );
}
