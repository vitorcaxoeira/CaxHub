import { useState } from "react";
import { GradeKpis, Kpi, PaginaRh, Painel } from "../../components/rh/blocos";
import { BarrasH, Colunas, GradeDePaineis, MatrizCalor, Rosca } from "../../components/rh/graficos";
import { fmtData, fmtDec, fmtInt, fmtPct } from "../../components/rh/formato";
import { LEGENDA_FAIXAS, tomTurnover } from "../../components/rh/formulaTurnover";
import { CelulaDoTurnover, ModalDetalheTurnover } from "../../components/rh/ModalDetalheTurnover";
import { MesDoTurnover, TabelaTurnoverMensal } from "../../components/rh/TabelaTurnoverMensal";
import { RespostaBase, useRh } from "../../components/rh/useRh";

interface ResumoDeTurnover {
  admissoes: number;
  desligamentos: number;
  headcountMedio: number;
  turnover: number | null;
}

interface Turnover extends RespostaBase {
  periodo: { meses: number };
  kpis: {
    turnover: number | null;
    turnoverMensalMedio: number | null;
    taxaDesligamento: number | null;
    taxaDesligamentoVoluntario: number | null;
    taxaDesligamentoPelaEmpresa: number | null;
    headcountInicio: number;
    headcountFim: number;
    headcountMedio: number;
    admissoes: number;
    desligamentos: number;
    retencao90: { retencao: number | null; base: number };
    retencao180: { retencao: number | null; base: number };
    retencao365: { retencao: number | null; base: number };
  };
  ano: ResumoDeTurnover & { ano: number; ate: string };
  mesAtual: ResumoDeTurnover & { rotulo: string };
  meses: (MesDoTurnover & { desligamentosVoluntarios: number; desligamentosPelaEmpresa: number })[];
  porLocal: {
    rotulo: string;
    headcountMedio: number;
    admissoes: number;
    desligamentos: number;
    turnover: number | null;
    meses: { mes: string; rotulo: string; admissoes: number; desligamentos: number; turnover: number | null }[];
  }[];
  desligamentosPorTempoDeCasa: { rotulo: string; qtd: number }[];
  desligamentosPorCausa: { rotulo: string; qtd: number }[];
  desligamentosPorIniciativa: { rotulo: string; qtd: number }[];
  desligamentosPorCentroCusto: { rotulo: string; qtd: number }[];
}

const movimento = (m: { admissoes: number; desligamentos: number; headcountMedio: number }) =>
  `${fmtInt(m.admissoes)} adm. · ${fmtInt(m.desligamentos)} desl. · HC médio ${fmtDec(m.headcountMedio)}`;

// Referências para a cor do KPI de retenção: não são metas do cliente, só um semáforo para quem abre a tela sem contexto.
function tomRetencao(v: number | null) {
  if (v == null) return "neutro" as const;
  return v >= 90 ? ("bom" as const) : v >= 75 ? ("atencao" as const) : ("ruim" as const);
}

const dicaMovimento = (m: { admissoes: number; desligamentos: number }) => `${fmtInt(m.admissoes)} adm. · ${fmtInt(m.desligamentos)} desl.`;

export function Turnover() {
  const { dados: d, carregando, erro } = useRh<Turnover>("turnover");
  const k = d?.kpis;
  const [celula, setCelula] = useState<CelulaDoTurnover | null>(null);
  // A escala de cor vai até o maior turnover MENSAL: o do período acumula vários meses e ficaria fora dela.
  const maiorMensal = Math.max(1, ...(d?.porLocal ?? []).flatMap((l) => l.meses.map((m) => m.turnover ?? 0)));

  return (
    <PaginaRh
      titulo="Turnover"
      pergunta="Quanto o quadro gira, quem fica depois de contratado e em que momento as pessoas saem?"
      resposta={d}
      carregando={carregando}
      erro={erro}
      escopoPadrao="Empregados e terceiros (padrão desta tela, como na planilha do DHO)."
    >
      {d && k && (
        <>
          <GradeKpis colunas={4}>
            <Kpi
              rotulo="Turnover do período"
              valor={fmtPct(k.turnover, 1)}
              tom={tomTurnover(k.turnover)}
              sub={`${fmtInt(d.periodo.meses)} ${d.periodo.meses === 1 ? "mês" : "meses"} no filtro`}
              ajuda={`((admissões + desligamentos) ÷ 2) ÷ headcount médio. Não é anualizado, então períodos de tamanhos diferentes não se comparam diretamente. ${LEGENDA_FAIXAS}`}
            />
            <Kpi
              rotulo={`Turnover de ${d.mesAtual.rotulo}`}
              valor={fmtPct(d.mesAtual.turnover, 1)}
              sub={movimento(d.mesAtual)}
              ajuda="Último mês já encerrado até a data final do filtro. Mesma fórmula do período."
            />
            <Kpi
              rotulo={`Turnover de ${d.ano.ano}`}
              valor={fmtPct(d.ano.turnover, 1)}
              tom={tomTurnover(d.ano.turnover)}
              sub={`até ${fmtData(d.ano.ate)} · ${movimento(d.ano)}`}
              ajuda={`Do dia 1º de janeiro até a data final do filtro. ${LEGENDA_FAIXAS}`}
            />
            <Kpi
              rotulo="Média mensal"
              valor={fmtPct(k.turnoverMensalMedio, 1)}
              sub={`${fmtInt(d.meses.filter((m) => m.turnover != null).length)} ${d.meses.filter((m) => m.turnover != null).length === 1 ? "mês" : "meses"} com headcount`}
              ajuda="Média simples do turnover de cada mês do período, como na planilha do DHO. O mês em andamento entra com o que já aconteceu nele."
            />
          </GradeKpis>

          <GradeKpis colunas={4}>
            <Kpi
              rotulo="Taxa de desligamento"
              valor={fmtPct(k.taxaDesligamento, 1)}
              sub={`${fmtPct(k.taxaDesligamentoVoluntario, 1)} voluntário · ${fmtPct(k.taxaDesligamentoPelaEmpresa, 1)} pela empresa`}
              ajuda="Desligamentos ÷ headcount médio. Voluntário = pedido de demissão e abandono; pela empresa = dispensa."
            />
            <Kpi rotulo="Headcount" valor={`${fmtInt(k.headcountInicio)} → ${fmtInt(k.headcountFim)}`} sub={`médio ${fmtDec(k.headcountMedio)}`} />
            <Kpi rotulo="Admissões" valor={fmtInt(k.admissoes)} tom="bom" />
            <Kpi rotulo="Desligamentos" valor={fmtInt(k.desligamentos)} tom={k.desligamentos > k.admissoes ? "ruim" : "neutro"} />
          </GradeKpis>

          <GradeKpis colunas={3}>
            <Kpi
              rotulo="Retenção aos 90 dias"
              valor={fmtPct(k.retencao90.retencao)}
              tom={tomRetencao(k.retencao90.retencao)}
              sub={`${fmtInt(k.retencao90.base)} admitidos observados`}
              ajuda="Dos admitidos nos últimos 24 meses, quantos ainda estavam ativos 90 dias depois. Só entram as admissões que já completaram os 90 dias."
            />
            <Kpi rotulo="Retenção aos 6 meses" valor={fmtPct(k.retencao180.retencao)} tom={tomRetencao(k.retencao180.retencao)} sub={`${fmtInt(k.retencao180.base)} admitidos observados`} />
            <Kpi rotulo="Retenção aos 12 meses" valor={fmtPct(k.retencao365.retencao)} tom={tomRetencao(k.retencao365.retencao)} sub={`${fmtInt(k.retencao365.base)} admitidos observados`} />
          </GradeKpis>

          <Painel titulo="Admissões × desligamentos" descricao="Entradas e saídas por mês, com o turnover do mês." ajuda="Turnover do mês = ((admissões + desligamentos) ÷ 2) ÷ headcount médio do mês (média entre o início e o fim).">
            <Colunas
              pontos={d.meses.map((m) => ({ rotulo: m.rotulo, valores: [m.admissoes, m.desligamentos, m.turnover] }))}
              series={[
                { nome: "Admissões", cor: "primary" },
                { nome: "Desligamentos", cor: "destructive" },
                { nome: "Turnover do mês", cor: "warning", tipo: "linha", eixoDireito: true },
              ]}
              formatoDireito={(v) => fmtPct(v, 1)}
            />
          </Painel>

          <Painel titulo="Turnover mês a mês" descricao="Os números de cada mês do período." ajuda="Turnover do mês = ((admissões + desligamentos) ÷ 2) ÷ HC médio, e o HC médio é a média entre o início e o fim do mês. A linha de total traz o início do primeiro mês, o fim do último e o turnover do período.">
            <TabelaTurnoverMensal
              meses={d.meses}
              total={{ mes: "", rotulo: "Total", headcountInicio: k.headcountInicio, admissoes: k.admissoes, desligamentos: k.desligamentos, headcountFim: k.headcountFim, headcountMedio: k.headcountMedio, turnover: k.turnover }}
            />
          </Painel>

          <Painel
            titulo="Turnover por local"
            descricao="Turnover de cada local de trabalho, mês a mês, e o do período. Clique em um mês para ver o cálculo e quem entrou nele."
            ajuda="((admissões + desligamentos) ÷ 2) ÷ headcount médio do local. Vale o local atual do cadastro de cada colaborador. O traço (—) indica mês sem ninguém no local. Passe o mouse na célula para ver admissões e desligamentos. A coluna Período não é anualizada."
          >
            <MatrizCalor
              colunas={[...d.meses.map((m) => m.rotulo), "Período"]}
              linhas={d.porLocal.map((l) => ({
                rotulo: l.rotulo,
                detalhe: `HC médio ${fmtDec(l.headcountMedio)}`,
                celulas: [...l.meses.map((m) => m.turnover), l.turnover],
                dicas: [...l.meses.map(dicaMovimento), dicaMovimento(l)],
              }))}
              formato={(v) => fmtPct(v, 1)}
              maximo={maiorMensal}
              colunasNeutras={[d.meses.length]}
              altoEhRuim
              tituloVazio="Sem headcount no mês"
              vazio="Sem colaboradores no período."
              aoClicar={(iLinha, iColuna) => {
                const local = d.porLocal[iLinha];
                const m = local.meses[iColuna]; // a coluna Período não tem mês
                if (!d.acesso.individual || !m || (m.turnover == null && !m.admissoes && !m.desligamentos)) return undefined;
                return () => setCelula({ local: local.rotulo, mes: m.mes });
              }}
            />
            {celula && <ModalDetalheTurnover celula={celula} onClose={() => setCelula(null)} />}
          </Painel>

          <GradeDePaineis>
            <Painel titulo="Em que momento as pessoas saem" descricao="Desligamentos do período por tempo de casa." ajuda="Tempo entre a admissão e a data do desligamento. Concentração em 'menos de 90 dias' aponta para seleção ou integração.">
              <BarrasH itens={d.desligamentosPorTempoDeCasa.map((x) => ({ rotulo: x.rotulo, valor: x.qtd, texto: fmtInt(x.qtd), cor: x.rotulo.startsWith("Menos de 90") ? "destructive" : "primary" }))} />
            </Painel>
            <Painel titulo="Quem decidiu a saída">
              <Rosca itens={d.desligamentosPorIniciativa.map((x) => ({ rotulo: x.rotulo, valor: x.qtd }))} centro={{ valor: fmtInt(k.desligamentos), rotulo: "desligamentos" }} />
            </Painel>
            <Painel titulo="Causas de desligamento">
              <BarrasH itens={d.desligamentosPorCausa.map((x) => ({ rotulo: x.rotulo, valor: x.qtd, texto: fmtInt(x.qtd) }))} />
            </Painel>
            <Painel titulo="Desligamentos por centro de custo">
              <BarrasH itens={d.desligamentosPorCentroCusto.map((x) => ({ rotulo: x.rotulo, valor: x.qtd, texto: fmtInt(x.qtd) }))} limite={10} />
            </Painel>
          </GradeDePaineis>
        </>
      )}
    </PaginaRh>
  );
}
