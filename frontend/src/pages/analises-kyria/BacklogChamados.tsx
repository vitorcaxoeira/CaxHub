import { useFiltrosChamados } from "../../components/analisesKyria/FiltrosChamados";
import { API_CHAMADOS, CabecalhoChamados, CorpoChamados, useConsultaChamados } from "../../components/analisesKyria/comum";
import { ListaServidor } from "../../components/colunas/ListaServidor";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { GradeKpis, Kpi, Painel } from "../../components/rh/blocos";
import { fmtDec, fmtHoras, fmtInt, fmtPct } from "../../components/rh/formato";
import { BarrasHEmpilhadas, Colunas, GradeDePaineis, type CorSerie } from "../../components/rh/graficos";

// Análises Kyria › Backlog e Resolução (16/12/2026): quanto entra e quanto sai, quanto tempo leva para resolver e o que está parado hoje.

interface Backlog {
  meses: number[];
  kpis: {
    resolvidos: number;
    resolvidosAnterior: number;
    variacaoResolvidos: number | null;
    medianaDias: number | null;
    medianaDiasAnterior: number | null;
    ate3Pct: number | null;
    ate3PctAnterior: number | null;
    emAberto: number;
    emAbertoMais30: number;
    inicioHoras: number | null;
    reabertosPct: number | null;
    nativosComHistorico: number;
  };
  fluxo: { mes: number; rotulo: string; abertos: number; resolvidos: number; saldo: number; mediana: number | null; media: number | null; p90: number | null }[];
  categorias: string[];
  porIdade: { rotulo: string; valores: number[] }[];
  carga: { rotulo: string; ate30: number; mais30: number; urgentesAltas: number }[];
}

/** Linha da lista "mais antigos" (GET /backlog/antigos, lista do kit com "Mais campos"). */
interface LinhaAntigo {
  id: string;
  chamado: string;
  titulo: string;
  time: string;
  modulo: string;
  processo: string;
  servico: string;
  situacao: string;
  prioridade: string;
  cliente: string;
  responsavel: string;
  idadeDias: number;
}

const texto = (nome: keyof LinhaAntigo, titulo: string, extra: Partial<DefColuna<LinhaAntigo>> = {}): DefColuna<LinhaAntigo> => ({
  nome,
  titulo,
  largura: 150,
  classe: "text-sm",
  texto: (l) => String(l[nome] ?? ""),
  render: (l) => String(l[nome] ?? ""),
  ...extra,
});

const COLUNAS_ANTIGOS: DefColuna<LinhaAntigo>[] = [
  texto("chamado", "Chamado", { fixa: true, largura: 120, classe: "font-mono text-sm" }),
  { nome: "idadeDias", titulo: "Idade (dias)", direita: true, largura: 110, classe: "tabular-nums text-sm", render: (l) => fmtInt(l.idadeDias) },
  texto("titulo", "Título", { largura: 320 }),
  texto("situacao", "Situação"),
  texto("responsavel", "Responsável"),
  texto("cliente", "Cliente"),
  texto("time", "Time"),
  texto("prioridade", "Prioridade", { largura: 110 }),
  texto("modulo", "Módulo", { ocultaPorPadrao: true }),
  texto("processo", "Processo", { ocultaPorPadrao: true }),
  texto("servico", "Natureza", { ocultaPorPadrao: true }),
];

const CORES_CATEGORIA: CorSerie[] = ["muted", "warning", "primary", "foreground"];

export function BacklogChamados() {
  const filtros = useFiltrosChamados("analises-kyria.chamados-backlog");
  const { dados, erro, carregando } = useConsultaChamados<Backlog>("backlog", filtros.params, filtros.pronto);
  const anterior = filtros.ano - 1;
  const sinal = (v: number) => (v > 0 ? `+${fmtInt(v)}` : fmtInt(v));

  return (
    <div className="space-y-5">
      <CabecalhoChamados titulo="Backlog e Resolução">
        Resolvidos e tempo de resolução seguem o período escolhido; o que está em aberto é o retrato de hoje.
      </CabecalhoChamados>
      {filtros.barra}
      <CorpoChamados carregando={carregando} erro={erro} temDados={!!dados}>
        {dados && (
          <>
            <GradeKpis>
              <Kpi
                rotulo="Resolvidos no período"
                valor={fmtInt(dados.kpis.resolvidos)}
                variacao={dados.kpis.variacaoResolvidos}
                bomQuando="subir"
                vsRotulo={`vs ${anterior}`}
              />
              <Kpi rotulo="Mediana de resolução (dias)" valor={fmtDec(dados.kpis.medianaDias)} sub={`${anterior}: ${fmtDec(dados.kpis.medianaDiasAnterior)}`} />
              <Kpi rotulo="Resolvidos em até 3 dias" valor={fmtPct(dados.kpis.ate3Pct)} sub={`${anterior}: ${fmtPct(dados.kpis.ate3PctAnterior)}`} />
              <Kpi rotulo="Em aberto hoje" valor={fmtInt(dados.kpis.emAberto)} />
              <Kpi rotulo="Em aberto há mais de 30 dias" valor={fmtInt(dados.kpis.emAbertoMais30)} tom={dados.kpis.emAbertoMais30 ? "atencao" : "neutro"} />
              <Kpi
                rotulo="Tempo até iniciar (mediana)"
                valor={fmtHoras(dados.kpis.inicioHoras)}
                sub="horas corridas"
                ajuda="Da abertura até a primeira passagem para um status de atendimento, nos chamados abertos direto no Kyria."
              />
              <Kpi
                rotulo="Reabertos"
                valor={fmtPct(dados.kpis.reabertosPct)}
                sub={`de ${fmtInt(dados.kpis.nativosComHistorico)} com histórico`}
                ajuda="Chamados abertos no período que saíram de um status encerrado para um em aberto."
              />
            </GradeKpis>

            <GradeDePaineis>
              <Painel titulo="Abertos x resolvidos" ajuda="Saldo = abertos menos resolvidos no mês. Acima de zero, o backlog cresceu.">
                <Colunas
                  pontos={dados.fluxo.map((m) => ({ rotulo: m.rotulo, valores: [m.abertos, m.resolvidos, m.saldo] }))}
                  series={[
                    { nome: "Abertos", cor: "muted" },
                    { nome: "Resolvidos", cor: "primary" },
                    { nome: "Saldo (eixo direito)", cor: "warning", tipo: "linha", eixoDireito: true, formato: sinal },
                  ]}
                  formatoDireito={sinal}
                />
              </Painel>
              <Painel
                titulo="Tempo de resolução (dias)"
                ajuda="Dias corridos da abertura ao fechamento, por mês de fechamento, sem cancelados. P90: 9 em cada 10 foram resolvidos até esse prazo."
              >
                <Colunas
                  pontos={dados.fluxo.map((m) => ({ rotulo: m.rotulo, valores: [m.mediana, m.media, m.p90] }))}
                  series={[
                    { nome: "Mediana", cor: "primary" },
                    { nome: "Média", cor: "warning" },
                    { nome: "P90", cor: "muted" },
                  ]}
                  formato={(v) => fmtDec(v)}
                  formatoEsquerdo={(v) => fmtDec(v)}
                />
              </Painel>
              <Painel titulo="Em aberto por idade" descricao="Idade em dias corridos desde a abertura.">
                <BarrasHEmpilhadas itens={dados.porIdade} series={dados.categorias.map((nome, i) => ({ nome, cor: CORES_CATEGORIA[i] }))} />
              </Painel>
              <Painel titulo="Carga por responsável" descricao="Chamados em aberto hoje.">
                <BarrasHEmpilhadas
                  itens={dados.carga.map((c) => ({
                    rotulo: c.rotulo,
                    valores: [c.ate30, c.mais30],
                    detalhe: c.urgentesAltas ? `${fmtInt(c.urgentesAltas)} urgente(s) ou alta(s)` : undefined,
                  }))}
                  series={[
                    { nome: "Até 30 dias", cor: "primary" },
                    { nome: "Mais de 30 dias", cor: "warning" },
                  ]}
                />
              </Painel>
            </GradeDePaineis>

            <Painel titulo="20 chamados em aberto mais antigos" corpoJusto>
              <ListaServidor<LinhaAntigo>
                chave="analises-kyria.backlog-antigos"
                url={`${API_CHAMADOS}/backlog/antigos`}
                params={filtros.params}
                defs={COLUNAS_ANTIGOS}
                chaveLinha={(l) => l.id}
                rotulo="chamados"
                vazio="Nenhum chamado em aberto."
                pageSize={25}
                camposRelacionados
                exportavel="chamados-mais-antigos"
                imprimir={{ titulo: "Chamados em aberto mais antigos" }}
                pdf={{ titulo: "Chamados em aberto mais antigos", arquivo: "chamados-mais-antigos" }}
              />
            </Painel>
          </>
        )}
      </CorpoChamados>
    </div>
  );
}
