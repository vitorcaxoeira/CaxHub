import { useFiltrosChamados } from "../../components/analisesKyria/FiltrosChamados";
import { CabecalhoChamados, CorpoChamados, useConsultaChamados } from "../../components/analisesKyria/comum";
import { GradeKpis, Kpi, Painel } from "../../components/rh/blocos";
import { fmtDec, fmtInt } from "../../components/rh/formato";
import { BarrasH, Colunas, GradeDePaineis, LegendaComparacao, Rosca } from "../../components/rh/graficos";

// Análises Kyria › Abertura de Chamados (16/12/2026): o "Comparativo de Abertura de Chamados" do BI antigo sobre os chamados do Kyria.
// Cada número compara os meses escolhidos do ano com os MESMOS meses do ano anterior, pela data de abertura.

interface Par {
  rotulo: string;
  atual: number;
  anterior: number;
}

interface Abertura {
  meses: number[];
  kpis: { atual: number; anterior: number; variacao: number | null; abertosAgora: number };
  porMes: { mes: number; rotulo: string; atual: number; anterior: number; acumAtual: number; acumAnterior: number }[];
  porResponsavel: Par[];
  porModulo: Par[];
  porProcesso: Par[];
  porCliente: Par[];
  porServico: Par[];
  porSituacao: { rotulo: string; valor: number }[];
}

const barras = (lista: Par[]) => lista.map((p) => ({ rotulo: p.rotulo, valor: p.atual, anterior: p.anterior }));

const AJUDA_CAMPOS =
  "Módulo, Processo e Serviço (natureza) são campos preenchidos no chamado do Kyria. Chamado migrado do sistema anterior não tem esses campos e aparece como \"Não informado\".";

export function AberturaChamados() {
  const filtros = useFiltrosChamados("analises-kyria.chamados-abertura");
  const { dados, erro, carregando } = useConsultaChamados<Abertura>("abertura", filtros.params, filtros.pronto);
  const series = [
    { nome: String(filtros.ano - 1), cor: "muted" as const },
    { nome: String(filtros.ano), cor: "primary" as const },
  ];

  return (
    <div className="space-y-5">
      <CabecalhoChamados titulo="Abertura de Chamados">Quantos chamados foram abertos no Kyria, comparados com os mesmos meses do ano anterior.</CabecalhoChamados>
      {filtros.barra}
      <CorpoChamados carregando={carregando} erro={erro} temDados={!!dados}>
        {dados && (
          <>
            <GradeKpis>
              <Kpi rotulo={`Abertos em ${filtros.ano}`} valor={fmtInt(dados.kpis.atual)} variacao={dados.kpis.variacao} vsRotulo={`vs ${filtros.ano - 1}`} />
              <Kpi rotulo={`Mesmos meses de ${filtros.ano - 1}`} valor={fmtInt(dados.kpis.anterior)} />
              <Kpi
                rotulo="Média por mês"
                valor={fmtDec(dados.meses.length ? dados.kpis.atual / dados.meses.length : null)}
                sub={`${dados.meses.length} ${dados.meses.length === 1 ? "mês" : "meses"} no período`}
              />
              <Kpi rotulo="Em aberto hoje" valor={fmtInt(dados.kpis.abertosAgora)} sub="independe do período" />
            </GradeKpis>

            <GradeDePaineis>
              <Painel titulo="Abertura por mês">
                <Colunas pontos={dados.porMes.map((m) => ({ rotulo: m.rotulo, valores: [m.anterior, m.atual] }))} series={series} />
              </Painel>
              <Painel titulo="Acumulado no período">
                <Colunas pontos={dados.porMes.map((m) => ({ rotulo: m.rotulo, valores: [m.acumAnterior, m.acumAtual] }))} series={series} />
              </Painel>
              <Painel titulo="Por responsável" acao={<LegendaComparacao />} corpoJusto>
                <BarrasH itens={barras(dados.porResponsavel)} />
              </Painel>
              <Painel titulo="Por cliente" acao={<LegendaComparacao />} corpoJusto>
                <BarrasH itens={barras(dados.porCliente)} />
              </Painel>
              <Painel titulo="Por módulo" ajuda={AJUDA_CAMPOS} acao={<LegendaComparacao />} corpoJusto>
                <BarrasH itens={barras(dados.porModulo)} />
              </Painel>
              <Painel titulo="Por processo" ajuda={AJUDA_CAMPOS} acao={<LegendaComparacao />} corpoJusto>
                <BarrasH itens={barras(dados.porProcesso)} />
              </Painel>
              <Painel titulo="Por serviço" ajuda={AJUDA_CAMPOS} acao={<LegendaComparacao />} corpoJusto>
                <BarrasH itens={barras(dados.porServico)} />
              </Painel>
              <Painel titulo="Situação atual" descricao={`Dos chamados abertos em ${filtros.ano}, onde estão hoje.`}>
                <Rosca itens={dados.porSituacao} />
              </Painel>
            </GradeDePaineis>
          </>
        )}
      </CorpoChamados>
    </div>
  );
}
