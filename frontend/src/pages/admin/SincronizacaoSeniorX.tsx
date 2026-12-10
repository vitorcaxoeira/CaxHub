import axios from "axios";
import { useEffect, useState } from "react";
import { DropdownMenu } from "../../components/ui/DropdownMenu";
import type { ColunaLocal } from "../../components/colunas/aplicarLocal";
import { TabelaLocal } from "../../components/colunas/TabelaLocal";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { Skeleton } from "../../components/ui/Skeleton";
import { formatarDuracao } from "../../utils/duracao";
import { AvisoFechavel } from "../../components/ui/AvisoFechavel";

// Painel de administração dos jobs Senior X -> CaxHub (Recrutamento e Seleção). Mesmo kit e mesmo espírito de SincronizacaoKyria.tsx, com duas
// diferenças: (1) cada job usa um LOGIN diferente (usuário de RH ou chave de aplicação) e a tela mostra e testa os dois; (2) não há leituras nem
// "Ver dados" nesta primeira entrega.
type Modo = "usuario" | "chave";

interface JobSeniorX {
  jobName: string;
  displayName: string;
  path: string;
  modo: Modo;
  modoConfigurado: boolean;
  ordemExecucao: number;
  ativo: boolean;
  totalRegistros: number;
  ultimaSincronizacao: string | null;
  ultimoStatus: string | null;
  ultimaMensagem: string | null;
  ultimaDuracaoMs: number | null;
  proximaExecucao: string;
  emAndamento: boolean;
}

interface Conexao {
  baseUrl: string;
  gatewayUrl: string;
  clientIdConfigurado: boolean;
  usuario: { configurado: boolean; login: string | null };
  chave: { configurado: boolean; tenant: string | null };
}

interface ListaSyncSeniorX {
  sincronizandoTodos: boolean;
  conexao: Conexao;
  jobs: JobSeniorX[];
}

interface ResultadoTeste {
  ok: boolean;
  mensagem?: string;
  expiraEmDias?: number;
}

const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const numberFormatter = new Intl.NumberFormat("pt-BR");
const ROTULO_MODO: Record<Modo, string> = { usuario: "Usuário de RH", chave: "Chave de aplicação" };

function formatTempoAtras(iso: string | null): string {
  if (!iso) return "nunca sincronizada";
  const diffMin = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMin < 1) return "agora mesmo";
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `há ${diffH} h`;
  const diffDias = Math.floor(diffH / 24);
  return `há ${diffDias} dia${diffDias === 1 ? "" : "s"}`;
}

type StatusJob = "rodando" | "ok" | "erro" | "sem execução";

function statusDoJob(j: JobSeniorX): StatusJob {
  if (j.emAndamento) return "rodando";
  if (j.ultimoStatus === "success") return "ok";
  if (j.ultimoStatus) return "erro";
  return "sem execução";
}

// Colunas que o funil e a ordem enxergam (a lista é pequena e vem inteira do servidor: o filtro roda na tela, como nas demais listas).
const COLUNAS_LOCAIS: ColunaLocal[] = [
  { nome: "ordemExecucao", tipo: "inteiro", obrigatoria: true },
  { nome: "displayName", tipo: "texto", obrigatoria: true },
  { nome: "ativo", tipo: "booleano", obrigatoria: true },
  { nome: "modoRotulo", tipo: "texto", obrigatoria: true },
  { nome: "path", tipo: "texto" },
  { nome: "totalRegistros", tipo: "inteiro", obrigatoria: true },
  { nome: "ultimaSincronizacao", tipo: "data" },
  { nome: "ultimaDuracaoMs", tipo: "inteiro" },
  { nome: "proximaExecucao", tipo: "data", obrigatoria: true },
  { nome: "status", tipo: "texto", obrigatoria: true },
];

// "status" e "modoRotulo" são calculados; o resto lê o campo de mesmo nome.
const lerJob = (j: JobSeniorX, coluna: string): unknown =>
  coluna === "status" ? statusDoJob(j) : coluna === "modoRotulo" ? ROTULO_MODO[j.modo] : (j as unknown as Record<string, unknown>)[coluna];

interface AcoesJob {
  alternarAtivo: (job: JobSeniorX) => void;
  disparar: (job: JobSeniorX) => void;
  disparando: string | null;
  sincronizandoTodos: boolean;
}

const TOM_STATUS_JOB: Record<StatusJob, string> = {
  rodando: "bg-warning/15 text-warning",
  ok: "bg-success/15 text-success",
  erro: "bg-destructive/15 text-destructive",
  "sem execução": "bg-muted/15 text-muted",
};
const ROTULO_STATUS_JOB: Record<StatusJob, string> = { rodando: "rodando...", ok: "ok", erro: "erro", "sem execução": "—" };

const COLUNAS_JOBS: DefColuna<JobSeniorX, AcoesJob>[] = [
  { nome: "ordemExecucao", titulo: "Ordem", direita: true, largura: 70, classe: "font-mono text-sm tabular-nums text-muted", render: (j) => j.ordemExecucao },
  { nome: "displayName", titulo: "Tabela", fixa: true, largura: 210, classe: "text-sm font-semibold text-foreground", texto: (j) => j.displayName, render: (j) => j.displayName },
  {
    nome: "ativo",
    titulo: "Ativa",
    largura: 80,
    formatarValor: (v) => (v === true || v === "true" ? "Sim" : "Não"),
    render: (j, a) => (
      <button
        type="button"
        role="switch"
        aria-checked={j.ativo}
        aria-label={`${j.ativo ? "Desativar" : "Ativar"} ${j.displayName}`}
        onClick={() => a.alternarAtivo(j)}
        className={`relative h-5 w-9 rounded-full transition ${j.ativo ? "bg-success" : "bg-muted/40"}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${j.ativo ? "left-[18px]" : "left-0.5"}`} />
      </button>
    ),
  },
  {
    nome: "modoRotulo",
    titulo: "Login",
    largura: 170,
    classe: "text-[12.5px] text-foreground",
    texto: (j) => ROTULO_MODO[j.modo],
    render: (j) => (
      <>
        {ROTULO_MODO[j.modo]}
        {!j.modoConfigurado && <p className="mt-0.5 text-[11px] text-destructive">não configurado no .env</p>}
      </>
    ),
  },
  { nome: "path", titulo: "Consultas", largura: 380, quebra: true, classe: "break-words font-mono text-[12px] text-muted", title: (j) => j.path, texto: (j) => j.path, render: (j) => j.path },
  { nome: "totalRegistros", titulo: "Registros", direita: true, largura: 100, classe: "font-mono text-sm tabular-nums text-muted", render: (j) => numberFormatter.format(j.totalRegistros) },
  {
    nome: "ultimaSincronizacao",
    titulo: "Última sincronização",
    largura: 260,
    classe: "text-[12.5px] text-muted",
    render: (j) => (
      <>
        {j.ultimaSincronizacao ? dateTimeFormatter.format(new Date(j.ultimaSincronizacao)) : "Nunca"}
        {j.ultimaMensagem && (
          <p className={`mt-0.5 max-w-[190px] truncate text-[11px] ${j.ultimoStatus === "error" ? "text-destructive" : "text-muted"}`} title={j.ultimaMensagem}>
            {j.ultimaMensagem}
          </p>
        )}
      </>
    ),
  },
  {
    nome: "ultimaDuracaoMs",
    titulo: "Duração",
    direita: true,
    largura: 100,
    classe: "font-mono text-[12.5px] tabular-nums text-muted",
    formatarValor: (v) => formatarDuracao(Number(v)),
    render: (j) => (j.ultimaDuracaoMs != null ? formatarDuracao(j.ultimaDuracaoMs) : "—"),
  },
  { nome: "proximaExecucao", titulo: "Próxima execução", largura: 150, classe: "text-[12.5px] text-muted", render: (j) => dateTimeFormatter.format(new Date(j.proximaExecucao)) },
  {
    nome: "status",
    titulo: "Status",
    direita: true,
    largura: 110,
    render: (j) => {
      const st = statusDoJob(j);
      return <span className={`inline-block rounded px-2 py-1 font-mono text-[10.5px] font-medium uppercase tracking-wide ${TOM_STATUS_JOB[st]}`}>{ROTULO_STATUS_JOB[st]}</span>;
    },
  },
  {
    nome: "acoes",
    titulo: "Ações",
    direita: true,
    semOrdenar: true,
    largura: 80,
    classe: "font-sans",
    render: (j, a) => (
      <div className="flex justify-end">
        <DropdownMenu placement="bottom-end">
          <DropdownMenu.Trigger>
            <button
              aria-label={`Ações de ${j.displayName}`}
              title="Ações"
              className="rounded-md px-2 py-1 text-lg leading-none text-muted transition hover:bg-surface-2 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              ⋯
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content className="w-56 p-0 py-1">
            <DropdownMenu.Item
              onSelect={() => a.disparar(j)}
              disabled={!j.ativo || !j.modoConfigurado || j.emAndamento || a.disparando !== null || a.sincronizandoTodos}
              title={!j.ativo ? "Tabela desativada: ative para sincronizar" : !j.modoConfigurado ? "Configure o login no .env" : undefined}
              className="rounded-none px-3 py-2"
            >
              {a.disparando === j.jobName ? "Iniciando..." : "Sincronizar agora"}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu>
      </div>
    ),
  },
];

function CartaoConexao({
  titulo,
  configurado,
  detalhe,
  testando,
  resultado,
  onTestar,
}: {
  titulo: string;
  configurado: boolean;
  detalhe: string;
  testando: boolean;
  resultado: ResultadoTeste | null;
  onTestar: () => void;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface p-5">
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-[11.5px] text-muted">{titulo}</p>
        <span className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide ${configurado ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive"}`}>
          {configurado ? "configurado" : "não configurado"}
        </span>
      </div>
      <p className="truncate font-mono text-sm text-foreground" title={detalhe}>
        {detalhe}
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button
          onClick={onTestar}
          disabled={!configurado || testando}
          className="rounded-md border border-border px-3 py-1.5 text-sm font-semibold text-foreground transition hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {testando ? "Testando..." : "Testar login"}
        </button>
        {resultado && (
          <span className={`text-[12px] ${resultado.ok ? "text-success" : "text-destructive"}`}>
            {resultado.ok ? `Login ok (token vale ${resultado.expiraEmDias} dias)` : resultado.mensagem}
          </span>
        )}
      </div>
    </div>
  );
}

export function SincronizacaoSeniorX() {
  const [jobs, setJobs] = useState<JobSeniorX[]>([]);
  const [conexao, setConexao] = useState<Conexao | null>(null);
  const [sincronizandoTodos, setSincronizandoTodos] = useState(false);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [disparando, setDisparando] = useState<string | null>(null);
  const [iniciandoTodos, setIniciandoTodos] = useState(false);
  const [testando, setTestando] = useState<Modo | null>(null);
  const [testes, setTestes] = useState<Partial<Record<Modo, ResultadoTeste>>>({});

  function carregar() {
    axios
      .get<ListaSyncSeniorX>("/api/sync-seniorx")
      .then(({ data }) => {
        setJobs(data.jobs);
        setConexao(data.conexao);
        setSincronizandoTodos(data.sincronizandoTodos);
        setErro(null);
      })
      .catch((err) => setErro(err.response?.data?.error ?? "Falha ao carregar as tabelas da Senior X"))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    carregar();
    const intervalo = setInterval(carregar, 10000);
    return () => clearInterval(intervalo);
  }, []);

  async function disparar(job: JobSeniorX) {
    setDisparando(job.jobName);
    setErro(null);
    try {
      await axios.post(`/api/sync-seniorx/${job.jobName}/run`);
      carregar();
    } catch (err: any) {
      setErro(err.response?.data?.error ?? "Falha ao iniciar sincronização");
    } finally {
      setDisparando(null);
    }
  }

  async function alternarAtivo(job: JobSeniorX) {
    setErro(null);
    try {
      await axios.patch(`/api/sync-seniorx/${job.jobName}/ativo`, { ativo: !job.ativo });
      carregar();
    } catch (err: any) {
      setErro(err.response?.data?.error ?? "Falha ao alterar o estado da tabela");
    }
  }

  async function dispararTodos() {
    setIniciandoTodos(true);
    setErro(null);
    try {
      await axios.post("/api/sync-seniorx/run-all");
      carregar();
    } catch (err: any) {
      setErro(err.response?.data?.error ?? "Falha ao iniciar sincronização de todas as tabelas");
    } finally {
      setIniciandoTodos(false);
    }
  }

  async function testar(modo: Modo) {
    setTestando(modo);
    try {
      const { data } = await axios.post<ResultadoTeste>("/api/sync-seniorx/conexao/testar", { modo });
      setTestes((t) => ({ ...t, [modo]: data }));
    } catch (err: any) {
      setTestes((t) => ({ ...t, [modo]: { ok: false, mensagem: err.response?.data?.error ?? "Falha ao testar o login" } }));
    } finally {
      setTestando(null);
    }
  }

  const comErro = jobs.filter((j) => j.ultimoStatus === "error").length;
  const rodandoAgora = jobs.filter((j) => j.emAndamento).length;
  const maisDesatualizada = jobs.reduce<JobSeniorX | null>((pior, job) => {
    if (!pior) return job;
    const tempoJob = job.ultimaSincronizacao ? new Date(job.ultimaSincronizacao).getTime() : -Infinity;
    const tempoPior = pior.ultimaSincronizacao ? new Date(pior.ultimaSincronizacao).getTime() : -Infinity;
    return tempoJob < tempoPior ? job : pior;
  }, null);

  return (
    <div>
      <p className="mb-4 font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Administração · Integração Senior X</p>

      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-foreground">Integração Senior X</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Recrutamento e Seleção da Senior X (API privada). As vagas e o detalhe usam o login de um usuário de RH com colaborador vinculado; os
            indicadores e as requisições de pessoal usam a chave de aplicação. As credenciais ficam só no .env do servidor.
          </p>
        </div>
        <button
          onClick={dispararTodos}
          disabled={sincronizandoTodos || iniciandoTodos || jobs.some((j) => j.emAndamento)}
          className="flex-none rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {sincronizandoTodos || iniciandoTodos ? "Sincronizando todas..." : "Sincronizar Todas as Tabelas"}
        </button>
      </div>

      {conexao && (
        <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <CartaoConexao
            titulo="Usuário de RH (vagas e detalhe)"
            configurado={conexao.usuario.configurado}
            detalhe={conexao.usuario.configurado ? `login ${conexao.usuario.login}` : "defina SENIORX_USERNAME e SENIORX_PASSWORD"}
            testando={testando === "usuario"}
            resultado={testes.usuario ?? null}
            onTestar={() => testar("usuario")}
          />
          <CartaoConexao
            titulo="Chave de aplicação (indicadores e requisições)"
            configurado={conexao.chave.configurado}
            detalhe={conexao.chave.configurado ? `tenant ${conexao.chave.tenant}` : "defina SENIORX_TENANT, SENIORX_ACCESS_KEY e SENIORX_SECRET"}
            testando={testando === "chave"}
            resultado={testes.chave ?? null}
            onTestar={() => testar("chave")}
          />
        </div>
      )}
      {conexao && !conexao.clientIdConfigurado && (
        <AvisoFechavel className="mb-4 rounded-md border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning">
          SENIORX_CLIENT_ID não está definido: o login vai direto pela ponte da plataforma, caminho que não foi validado com este tenant.
        </AvisoFechavel>
      )}
      <p className="mb-6 text-[12px] text-muted">
        Depois de uma falha de login, o servidor não tenta de novo por 10 minutos: várias falhas seguidas bloqueiam o usuário na Senior X.
      </p>

      {loading && (
        <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-lg border border-border bg-surface p-5">
              <Skeleton className="mb-2 h-3.5 w-28" />
              <Skeleton className="h-7 w-14" />
            </div>
          ))}
        </div>
      )}

      {!loading && jobs.length > 0 && (
        <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-border bg-surface p-5">
            <p className="mb-2 text-[11.5px] text-muted">Total de tabelas</p>
            <span className="block font-mono text-2xl font-semibold tabular-nums text-foreground">{jobs.length}</span>
          </div>
          <div className="rounded-lg border border-border bg-surface p-5">
            <p className="mb-2 text-[11.5px] text-muted">Com erro</p>
            <span className={`block font-mono text-2xl font-semibold tabular-nums ${comErro > 0 ? "text-destructive" : "text-foreground"}`}>{comErro}</span>
          </div>
          <div className="rounded-lg border border-border bg-surface p-5">
            <p className="mb-2 text-[11.5px] text-muted">Sincronizando agora</p>
            <span className={`block font-mono text-2xl font-semibold tabular-nums ${rodandoAgora > 0 ? "text-warning" : "text-foreground"}`}>{rodandoAgora}</span>
          </div>
          <div className="rounded-lg border border-border bg-surface p-5">
            <p className="mb-2 text-[11.5px] text-muted">Mais desatualizada</p>
            <span className="block truncate font-mono text-lg font-semibold tabular-nums text-foreground" title={maisDesatualizada?.displayName}>
              {maisDesatualizada?.displayName ?? "—"}
            </span>
            <p className="mt-1 text-[11px] text-muted">{maisDesatualizada ? formatTempoAtras(maisDesatualizada.ultimaSincronizacao) : "—"}</p>
          </div>
        </div>
      )}

      {erro && <AvisoFechavel className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">{erro}</AvisoFechavel>}

      <TabelaLocal<JobSeniorX, AcoesJob>
        chave="admin.sincronizacao-seniorx"
        defs={COLUNAS_JOBS}
        colunas={COLUNAS_LOCAIS}
        linhas={jobs}
        ler={lerJob}
        chaveLinha={(j) => j.jobName}
        loading={loading}
        vazio="Nenhuma tabela cadastrada."
        ctx={{ alternarAtivo, disparar, disparando, sincronizandoTodos }}
      />
    </div>
  );
}
