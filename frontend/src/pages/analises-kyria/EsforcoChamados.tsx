import { useFiltrosChamados } from "../../components/analisesKyria/FiltrosChamados";
import { CabecalhoChamados, CorpoChamados, useConsultaChamados } from "../../components/analisesKyria/comum";
import { GradeKpis, Kpi, Painel } from "../../components/rh/blocos";
import { fmtHoras, fmtVariacao } from "../../components/rh/formato";
import { BarrasH, Colunas, LegendaComparacao } from "../../components/rh/graficos";

// Análises Kyria › Esforço em Chamados (16/12/2026): horas apontadas no Kyria, pela data de início do apontamento. Os filtros valem sobre o
// chamado em que a hora foi apontada.

interface Esforco {
  meses: number[];
  kpis: { minutos: number; minutosAnterior: number; variacao: number | null };
  porMes: { mes: number; rotulo: string; atual: number; anterior: number }[];
  porPessoa: { rotulo: string; atual: number; anterior: number }[];
}

const emHoras = (minutos: number) => minutos / 60;

export function EsforcoChamados() {
  const filtros = useFiltrosChamados("analises-kyria.chamados-esforco");
  const { dados, erro, carregando } = useConsultaChamados<Esforco>("esforco", filtros.params, filtros.pronto);
  const anterior = filtros.ano - 1;

  return (
    <div className="space-y-5">
      <CabecalhoChamados titulo="Esforço em Chamados">Horas apontadas nos chamados do Kyria, comparadas com os mesmos meses do ano anterior.</CabecalhoChamados>
      {filtros.barra}
      <CorpoChamados carregando={carregando} erro={erro} temDados={!!dados}>
        {dados && (
          <>
            <GradeKpis>
              <Kpi
                rotulo={`Horas apontadas em ${filtros.ano}`}
                valor={fmtHoras(emHoras(dados.kpis.minutos))}
                sub={dados.kpis.variacao == null ? undefined : `${fmtVariacao(dados.kpis.variacao)} vs ${anterior}`}
              />
              <Kpi rotulo={`Mesmos meses de ${anterior}`} valor={fmtHoras(emHoras(dados.kpis.minutosAnterior))} />
            </GradeKpis>

            <Painel titulo="Horas por mês">
              <Colunas
                pontos={dados.porMes.map((m) => ({ rotulo: m.rotulo, valores: [emHoras(m.anterior), emHoras(m.atual)] }))}
                series={[
                  { nome: String(anterior), cor: "muted" },
                  { nome: String(filtros.ano), cor: "primary" },
                ]}
                formato={fmtHoras}
                formatoEsquerdo={fmtHoras}
              />
            </Painel>

            <Painel titulo="Horas por pessoa" descricao="Quem apontou ao menos 30 minutos no período ou no ano anterior." acao={<LegendaComparacao />} corpoJusto>
              <BarrasH linhasVisiveis={15} itens={dados.porPessoa.map((p) => ({ rotulo: p.rotulo, valor: emHoras(p.atual), anterior: emHoras(p.anterior) }))} formato={fmtHoras} />
            </Painel>
          </>
        )}
      </CorpoChamados>
    </div>
  );
}
