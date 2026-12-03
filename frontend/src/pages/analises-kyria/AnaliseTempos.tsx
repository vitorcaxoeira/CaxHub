import { useMemo, useState } from "react";
import { ListaServidor, type LinhaDetalhe } from "../../components/colunas/ListaServidor";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { AcoesHoras, colunaHoras, linhasPorTime, pct } from "../bonificacao/BonificacaoHorasKyria";
import { cn } from "../../lib/cn";
import { ModalComprovanteHoras, type PedidoDeComprovante } from "../bonificacao/ModalComprovanteHoras";
import { classeFiltro, competenciaPadrao, fmtCompetencia, fmtHorasMinutos, useConsultores } from "../bonificacao/comum";

// Análises Kyria › Análise de Tempos (02/12/2026): uma linha por consultor ligado ao Kyria, CLT ou PJ, com as horas apontadas no mês, as horas
// no Kyria, o tempo ocioso e o %. CLT: horas trabalhadas do ponto + créditos do banco de horas; PJ: horas apontadas no CaxHub. Os links de comprovante
// (trabalhadas, banco e Kyria) só valem para o CLT. Mesmos totalizadores e recursos de Horas Kyria x Trabalhadas (lista do kit, detalhe por
// time e área, impressão, PDF e CSV). Backend: GET /analises-kyria/tempos (routes/analisesKyria.ts).

export interface LinhaTempos {
  codemp: number;
  codfor: number;
  codusu: number | null;
  consultor: string;
  vinculo: "CLT" | "PJ";
  departamento: string;
  contaHabilitada: "Sim" | "Não";
  minutosPonto: number | null;
  saldoBanco: number | null;
  minutosExtras: number | null;
  minutosApontados: number | null;
  minutosKyria: number | null;
  minutosOcioso: number | null;
  percentual: number | null;
  motivo: string | null;
  porTime: { time: string; minutos: number; porArea: { area: string; minutos: number }[] }[];
}

export const COLUNAS: DefColuna<LinhaTempos, AcoesHoras>[] = [
  {
    nome: "consultor",
    titulo: "Consultor",
    fixa: true,
    largura: 280,
    texto: (l) => `${l.codfor} ${l.consultor}`,
    resumos: ["contagem"],
    render: (l) => (
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-foreground">
          <span className="font-mono text-muted">{l.codfor}</span> · {l.consultor}
        </div>
        {l.motivo && <div className="truncate text-[11px] text-warning">{l.motivo}</div>}
      </div>
    ),
  },
  {
    nome: "vinculo",
    titulo: "Vínculo",
    centro: true,
    largura: 90,
    dica: "CLT pelo cadastro do HCM; os demais são PJ",
    classe: "text-sm text-muted",
    texto: (l) => l.vinculo,
    render: (l) => l.vinculo,
  },
  { nome: "departamento", titulo: "Departamento", largura: 150, dica: "Departamento executor do consultor no Senior", classe: "text-sm text-muted", texto: (l) => l.departamento, render: (l) => l.departamento },
  {
    nome: "contaHabilitada",
    titulo: "Conta habilitada",
    centro: true,
    largura: 130,
    dica: "Conta do consultor habilitada no Senior (USU_VBI00Cons.conhab = 1): libera o consultor nas telas de projeto.",
    texto: (l) => l.contaHabilitada,
    render: (l) => (
      <span className={cn("inline-block rounded px-2 py-0.5 text-[11.5px] font-medium", l.contaHabilitada === "Sim" ? "bg-success/15 text-success" : "bg-muted/15 text-muted")}>
        {l.contaHabilitada}
      </span>
    ),
  },
  colunaHoras<LinhaTempos>("minutosApontados", "Horas apontadas", 130, "CLT: horas trabalhadas do ponto + créditos do banco de horas. PJ: horas apontadas no CaxHub"),
  colunaHoras<LinhaTempos>("minutosKyria", "Horas Kyria", 110, "Horas apontadas no Kyria no mês", "kyria", true),
  colunaHoras<LinhaTempos>("minutosOcioso", "Ocioso", 100, "Horas apontadas − horas Kyria (negativo: o Kyria passou das apontadas)"),
  { nome: "percentual", titulo: "%", direita: true, largura: 80, dica: "Horas Kyria ÷ horas apontadas", classe: "font-mono text-sm font-semibold tabular-nums text-primary", render: (l) => pct(l.percentual) },
  { ...colunaHoras<LinhaTempos>("minutosPonto", "Horas trabalhadas", 130, "Horas trabalhadas do ponto (HCM), só CLT", "ponto", true), ocultaPorPadrao: true },
  {
    ...colunaHoras<LinhaTempos>("saldoBanco", "Banco de horas", 120, "Créditos do banco de horas no mês, só CLT (atraso, saída e falta não descontam). Clique para ver todos os lançamentos e o saldo", "banco", true),
    ocultaPorPadrao: true,
  },
  { ...colunaHoras<LinhaTempos>("minutosExtras", "Extras", 100, "Créditos do banco de horas no mês (CLT); atraso, saída e falta não descontam"), ocultaPorPadrao: true },
  { nome: "motivo", titulo: "Observação", largura: 260, ocultaPorPadrao: true, classe: "text-sm text-warning", texto: (l) => l.motivo, render: (l) => l.motivo ?? "" },
];

export function AnaliseTempos() {
  const consultores = useConsultores();
  const [competencia, setCompetencia] = useState(competenciaPadrao());
  const [codfor, setCodfor] = useState("");
  const [vinculo, setVinculo] = useState("");
  // Padrão: só quem tem atendente no Kyria (o que a lista mostrava até aqui). "Não" lista os consultores sem esse vínculo.
  const [atendenteKyria, setAtendenteKyria] = useState("sim");
  // Os times de cada consultor começam recolhidos; clicar na linha abre/fecha uma, e o botão abre/fecha todas as da página.
  const [chaves, setChaves] = useState<string[]>([]);
  const [abertas, setAbertas] = useState<ReadonlySet<string>>(new Set());
  const [comprovante, setComprovante] = useState<PedidoDeComprovante | null>(null);
  const todasAbertas = chaves.length > 0 && chaves.every((c) => abertas.has(c));
  const alternar = (_l: LinhaTempos, chave: string) =>
    setAbertas((a) => {
      const n = new Set(a);
      if (n.has(chave)) n.delete(chave);
      else n.add(chave);
      return n;
    });
  const alternarTodas = () => setAbertas(todasAbertas ? new Set() : new Set(chaves));

  // Título do relatório impresso/PDF, com a competência.
  const tituloRelatorio = `Análise de Tempos ${fmtCompetencia(competencia)}`;

  const params = useMemo(
    () => ({
      competencia: /^\d{4}-\d{2}$/.test(competencia) ? competencia : undefined,
      codfor: codfor || undefined,
      vinculo: vinculo || undefined,
      atendenteKyria,
    }),
    [competencia, codfor, vinculo, atendenteKyria]
  );

  // Competência da lista (campo vazio = o servidor usa o mês anterior, o mesmo padrão da Horas Kyria x Trabalhadas).
  const competenciaDaLista = params.competencia ?? competenciaPadrao();
  const acoes = useMemo<AcoesHoras>(
    () => ({
      abrir: (l, tipo, minutosNaTela) => setComprovante({ tipo, codemp: l.codemp, codfor: l.codfor, consultor: l.consultor, competencia: competenciaDaLista, minutosNaTela }),
    }),
    [competenciaDaLista]
  );

  return (
    <div>
      <p className="mb-2 font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Análises Kyria</p>
      <div className="mb-4">
        <h1 className="font-display text-2xl font-bold text-foreground">Análise de Tempos</h1>
        <p className="mt-1 text-sm text-muted">
          Tempo apontado no mês comparado com o tempo no Kyria, por consultor ligado ao Kyria. Para CLT, o apontado é o ponto (HCM) mais os créditos do banco de horas; para PJ, o
          que foi apontado no CaxHub. O ocioso é o apontado menos o Kyria, e o % é o Kyria sobre o apontado. Clique na linha (ou em "Expandir todos") para ver os times e as áreas
          dos chamados sob cada consultor.
        </p>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input type="month" aria-label="Competência" className={classeFiltro} value={competencia} onChange={(e) => setCompetencia(e.target.value)} />
        <select aria-label="Vínculo" className={classeFiltro} value={vinculo} onChange={(e) => setVinculo(e.target.value)}>
          <option value="">Todos os vínculos</option>
          <option value="CLT">CLT</option>
          <option value="PJ">PJ</option>
        </select>
        <select aria-label="Atendente no Kyria" className={classeFiltro} value={atendenteKyria} onChange={(e) => setAtendenteKyria(e.target.value)}>
          <option value="sim">Atendente no Kyria: Sim</option>
          <option value="nao">Atendente no Kyria: Não</option>
        </select>
        {consultores.length > 1 && (
          <select aria-label="Consultor" className={classeFiltro} value={codfor} onChange={(e) => setCodfor(e.target.value)}>
            <option value="">Todos os consultores</option>
            {consultores.map((c) => (
              <option key={c.codfor} value={c.codfor}>
                {c.nome}
              </option>
            ))}
          </select>
        )}
      </div>

      <ListaServidor<LinhaTempos, AcoesHoras>
        ctx={acoes}
        chave="analises-kyria.tempos"
        url="/api/analises-kyria/tempos"
        params={params}
        defs={COLUNAS}
        chaveLinha={(l) => `${l.codemp}-${l.codfor}`}
        rotulo="consultores"
        vazio="Nenhum consultor ligado ao Kyria com este filtro."
        pageSize={25}
        exportavel="analises-kyria-tempos"
        imprimir={{ titulo: tituloRelatorio }}
        pdf={{ titulo: tituloRelatorio, arquivo: "analise-de-tempos" }}
        // O relatório segue a tela: os times saem sob os consultores que estavam abertos.
        paramsRelatorio={() => ({ detalhe: [...abertas].filter((c) => chaves.includes(c)).join(",") })}
        topo={() => (
          <button
            type="button"
            onClick={alternarTodas}
            disabled={chaves.length === 0}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
          >
            {todasAbertas ? "Contrair todos" : "Expandir todos"}
          </button>
        )}
        linhasDetalhe={(l: LinhaTempos): LinhaDetalhe[] => linhasPorTime(l)}
        abertas={abertas}
        onAlternarAberta={alternar}
        aoCarregar={(d) => setChaves(d.itens.map((l: LinhaTempos) => `${l.codemp}-${l.codfor}`))}
        rodape={(d) => {
          const apontado = d?.totais?.minutosApontados ?? 0;
          const kyria = d?.totais?.minutosKyria ?? 0;
          return (
            <div className="flex flex-wrap gap-x-8 gap-y-1 border-t border-border bg-surface px-5 py-3">
              {(
                [
                  ["Horas trabalhadas (filtro atual)", fmtHorasMinutos(d?.totais?.minutosPonto ?? 0)],
                  ["Extras", fmtHorasMinutos(d?.totais?.minutosExtras ?? 0)],
                  ["Horas apontadas", fmtHorasMinutos(apontado)],
                  ["Horas Kyria", fmtHorasMinutos(kyria)],
                  ["Ocioso", fmtHorasMinutos(d?.totais?.minutosOcioso ?? 0)],
                  ["%", pct(apontado > 0 ? (kyria * 100) / apontado : null)],
                ] as const
              ).map(([rotulo, valor]) => (
                <div key={rotulo}>
                  <p className="text-[10.5px] text-muted">{rotulo}</p>
                  <p className="font-mono text-sm font-semibold tabular-nums text-foreground">{valor}</p>
                </div>
              ))}
            </div>
          );
        }}
      />
      {comprovante && <ModalComprovanteHoras pedido={comprovante} onFechar={() => setComprovante(null)} />}
    </div>
  );
}
