import { Link } from "react-router-dom";
import { Aviso, GradeKpis, Kpi, PaginaRh, Painel, Tabela } from "../../components/rh/blocos";
import { BarrasH, Colunas, GradeDePaineis, Rosca } from "../../components/rh/graficos";
import { fmtData, fmtDataHora, fmtHoras, fmtInt, fmtMoeda, fmtMoedaCentavos, fmtPct } from "../../components/rh/formato";
import { ModalOrigemRh, usePedidoDeOrigem } from "../../components/rh/ModalOrigemRh";
import { TIPOS_TREINAMENTO } from "../../components/rh/origem/treinamento";
import { RespostaBase, useRh } from "../../components/rh/useRh";

// Pessoas › Treinamento: indicadores de certificação da Universidade Corporativa Senior (relatório importado pelo DHO em Treinamento › Importar)
// no lugar das abas Treinamento, Gráfico TR e Apresentação TR da planilha "Indicadores DHO". A situação é a de hoje; as provas contam pela data
// no período. O bloco "Treinamentos e investimento" vem dos cursos cadastrados em Treinamento › Treinamentos (tabela "Custo Real" da planilha).
// O bloco "PDI" vem do PDI da Senior X (espelho diário) e das horas de estudo do Start/Stop de Treinamento › Meu PDI. Os números abrem os dados de
// origem em modal.

interface Item {
  rotulo: string;
  valor: number;
}

interface Vencendo {
  id: number;
  aluno: string;
  colaborador: string | null;
  trilha: string;
  validade: string | null;
  diasParaVencer: number | null;
}

interface RespostaTreinamento extends RespostaBase {
  sincronizadoEm: string | null;
  importadoEm: string | null;
  kpis: {
    validas: number;
    vencendo: number;
    vencidas: number;
    pessoasCertificadas: number;
    realizadas: number;
    aprovadas: number;
    reprovadas: number;
    taxaAprovacao: number | null;
    semVinculo: number;
    treinamentos: number;
    presenciais: number;
    online: number;
    horasTreinamento: number;
    valorCursos: number;
    custoHoras: number;
    investimento: number;
    participacoesPendentes: number;
  };
  pdi: {
    horas: number;
    sessoes: number;
    pessoasEstudaram: number;
    pessoasComPdi: number;
    acoesAbertas: number;
    acoesAtrasadas: number;
    acoesConcluidas: number;
  };
  horasPdiPorMes: { mes: string; rotulo: string; valor: number }[];
  horasPdiPorPessoa: Item[];
  porModalidade: Item[];
  investimentoPorCurso: Item[];
  horasPorPessoa: Item[];
  porSituacao: Item[];
  porMes: { mes: string; rotulo: string; aprovadas: number; reprovadas: number }[];
  vencimentosPorMes: { mes: string; rotulo: string; valor: number }[];
  porPessoa: Item[];
  porTrilha: Item[];
  vencendo: Vencendo[];
}

export function Treinamento() {
  const { dados: d, carregando, erro } = useRh<RespostaTreinamento>("treinamento");
  const { pedido, abrir, porGrupo, fechar } = usePedidoDeOrigem();
  const k = d?.kpis;

  return (
    <PaginaRh
      titulo="Treinamento"
      pergunta="Quantas certificações a equipe tem válidas, quantas vencem em breve e como vão as provas?"
      resposta={d}
      carregando={carregando}
      erro={erro}
    >
      {d && k && (
        <>
          {d.importadoEm ? (
            <Aviso tom="info">
              Certificações da Universidade Corporativa Senior
              {d.sincronizadoEm ? `, relatório emitido em ${fmtDataHora(d.sincronizadoEm)}` : ""} (importado em {fmtDataHora(d.importadoEm)}). A situação é a de
              hoje; as provas contam pela data da tentativa no período.{" "}
              <Link to="/treinamento/importar" className="font-medium text-primary underline underline-offset-2">
                Importar relatório novo
              </Link>
            </Aviso>
          ) : (
            <Aviso tom="alerta">
              Nenhum relatório da Universidade Corporativa importado ainda.{" "}
              <Link to="/treinamento/importar" className="font-medium text-primary underline underline-offset-2">
                Importar agora
              </Link>
            </Aviso>
          )}
          {k.semVinculo > 0 && (
            <Aviso tom="alerta">
              {k.semVinculo === 1 ? "1 aluno" : `${k.semVinculo} alunos`} da Universidade sem vínculo com o cadastro do HCM: ficam de fora quando há filtro de pessoa.{" "}
              <Link to="/treinamento/importar" className="font-medium text-primary underline underline-offset-2">
                Vincular
              </Link>
            </Aviso>
          )}

          <GradeKpis colunas={4}>
            <Kpi
              rotulo="Certificações válidas"
              valor={fmtInt(k.validas)}
              sub={`${fmtInt(k.pessoasCertificadas)} pessoas certificadas`}
              onClick={abrir({ indicador: "validas" })}
              bomQuando="subir"
              ajuda="Trilhas certificadas hoje: vigentes, que vencem em até 60 dias e liberadas por equivalência."
            />
            <Kpi
              rotulo="Vencem em até 60 dias"
              valor={fmtInt(k.vencendo)}
              tom={k.vencendo ? "atencao" : "neutro"}
              onClick={abrir({ indicador: "vencendo" })}
              ajuda="Certificações vigentes com validade nos próximos 60 dias: precisam de reciclagem na Universidade Corporativa."
            />
            <Kpi
              rotulo="Vencidas"
              valor={fmtInt(k.vencidas)}
              onClick={abrir({ indicador: "vencidas" })}
              ajuda="Trilhas que já tiveram aprovação e passaram da validade sem renovar."
            />
            <Kpi
              rotulo="Taxa de aprovação"
              valor={fmtPct(k.taxaAprovacao)}
              sub={k.realizadas ? `${fmtInt(k.aprovadas)} aprovadas de ${fmtInt(k.realizadas)} provas` : "nenhuma prova no período"}
              onClick={abrir({ indicador: "taxa" })}
              bomQuando="subir"
              ajuda="Provas aprovadas ÷ provas realizadas (aprovadas + reprovadas) no período, como a planilha do DHO calculava."
            />
            <Kpi rotulo="Certificações realizadas" valor={fmtInt(k.realizadas)} onClick={abrir({ indicador: "realizadas" })} ajuda="Tentativas de prova aprovadas ou reprovadas no período." />
            <Kpi rotulo="Certificações aprovadas" valor={fmtInt(k.aprovadas)} onClick={abrir({ indicador: "aprovadas" })} bomQuando="subir" ajuda="Tentativas aprovadas no período." />
            <Kpi rotulo="Reprovadas" valor={fmtInt(k.reprovadas)} ajuda="Tentativas reprovadas por nota no período." />
            <Kpi rotulo="Pessoas certificadas" valor={fmtInt(k.pessoasCertificadas)} onClick={abrir({ indicador: "pessoas" })} bomQuando="subir" ajuda="Pessoas com ao menos uma certificação válida hoje." />
          </GradeKpis>

          <Painel
            titulo="Certificações: aprovadas × reprovadas por mês"
            descricao="Clique no mês para ver as provas"
            ajuda="Tentativas de prova pela data de realização (o gráfico 'Certificações: aprovadas x reprovadas' da planilha do DHO, agora mês a mês)."
          >
            <Colunas
              pontos={d.porMes.map((m) => ({ rotulo: m.rotulo, valores: [m.aprovadas, m.reprovadas] }))}
              series={[
                { nome: "Aprovadas", cor: "success" },
                { nome: "Reprovadas", cor: "destructive" },
              ]}
              aoClicar={(i) => {
                const m = d.porMes[i];
                return m.aprovadas + m.reprovadas ? abrir({ indicador: "mes", mes: m.mes }) : undefined;
              }}
            />
          </Painel>

          <GradeDePaineis colunas={2}>
            <Painel titulo="Certificações por situação" descricao="Situação de hoje, todas as trilhas do relatório">
              <Rosca itens={d.porSituacao} aoClicar={porGrupo("situacao")} vazio="Nenhuma certificação importada." />
            </Painel>
            <Painel titulo="Vencimentos nos próximos 12 meses" descricao="Certificações vigentes, pelo mês da validade · clique para ver" ajuda="Planeje a reciclagem: cada barra é o que vence naquele mês.">
              <BarrasH
                itens={d.vencimentosPorMes.map((m) => ({ rotulo: m.rotulo, valor: m.valor, cor: "warning" }))}
                linhasVisiveis={12}
                aoClicar={(i) => (i.valor ? porGrupo("vencimentoMes")(i) : undefined)}
                vazio="Nada vence nos próximos 12 meses."
              />
            </Painel>
            <Painel titulo="Certificações válidas por pessoa" descricao="Clique para ver as trilhas da pessoa">
              <BarrasH itens={d.porPessoa} aoClicar={porGrupo("pessoa")} vazio="Ninguém com certificação válida." />
            </Painel>
            <Painel titulo="Top 15 trilhas com mais pessoas certificadas" descricao="Cobertura da equipe por trilha · clique para ver quem tem">
              <BarrasH itens={d.porTrilha} aoClicar={porGrupo("trilha")} vazio="Nenhuma trilha com certificação válida." />
            </Painel>
          </GradeDePaineis>

          <Painel
            titulo="Vencem em até 60 dias"
            descricao="Quem precisa reciclar, pela data de vencimento"
            acao={
              <Link to="/treinamento/certificacoes" className="text-[12.5px] font-medium text-primary hover:underline">
                Ver todas as certificações
              </Link>
            }
          >
            <Tabela<Vencendo>
              chave="rh.treinamento.vencendo"
              linhas={d.vencendo}
              vazio="Nenhuma certificação vence nos próximos 60 dias."
              colunas={[
                { nome: "validade", titulo: "Validade", tipo: "data", render: (l) => fmtData(l.validade) },
                { nome: "diasParaVencer", titulo: "Faltam (dias)", tipo: "inteiro", alinhar: "dir", render: (l) => fmtInt(l.diasParaVencer) },
                { nome: "aluno", titulo: "Pessoa", tipo: "texto", valor: (l) => l.colaborador ?? l.aluno, render: (l) => l.colaborador ?? `${l.aluno} (sem vínculo)` },
                { nome: "trilha", titulo: "Trilha", tipo: "texto", render: (l) => l.trilha },
              ]}
            />
          </Painel>

          <h2 className="mt-2 font-display text-lg font-semibold text-foreground">Treinamentos e investimento</h2>
          {k.participacoesPendentes > 0 && (
            <Aviso tom="alerta">
              {k.participacoesPendentes === 1 ? "1 participação" : `${k.participacoesPendentes} participações`} sem horas ou sem valor/hora: entram com custo zero até completar.{" "}
              <Link to="/treinamento/treinamentos" className="font-medium text-primary underline underline-offset-2">
                Completar
              </Link>
            </Aviso>
          )}
          <GradeKpis colunas={4}>
            <Kpi
              rotulo="Treinamentos realizados"
              valor={fmtInt(k.treinamentos)}
              sub={`${fmtInt(k.presenciais)} presenciais · ${fmtInt(k.online)} online`}
              onClick={abrir({ indicador: "treinamentos" })}
              ajuda="Cursos cadastrados em Treinamento › Treinamentos com início no período (sem data, pelo ano do curso)."
            />
            <Kpi rotulo="Horas de treinamento" valor={fmtHoras(k.horasTreinamento)} onClick={abrir({ indicador: "horasTreinamento" })} ajuda="Soma das horas de cada participante nos cursos do período." />
            <Kpi
              rotulo="Investimento real"
              valor={fmtMoeda(k.investimento)}
              sub={`cursos ${fmtMoeda(k.valorCursos)} + horas ${fmtMoeda(k.custoHoras)}`}
              onClick={abrir({ indicador: "investimento" })}
              ajuda="Custo das horas + valor dos cursos, como a tabela Custo Real da planilha do DHO. Com filtro de pessoa, o valor do curso entra rateado entre os participantes."
            />
            <Kpi
              rotulo="Custo das horas"
              valor={fmtMoedaCentavos(k.custoHoras)}
              onClick={abrir({ indicador: "custoHoras" })}
              ajuda="Soma de horas × valor/hora de cada participante. O valor/hora informado pelo DHO vale por cima do sugerido (contrato PJ ou salário do HCM)."
            />
          </GradeKpis>
          <GradeDePaineis colunas={2}>
            <Painel titulo="Treinamentos por modalidade" descricao="Cursos do período · clique para ver">
              <Rosca itens={d.porModalidade} aoClicar={porGrupo("modalidade")} vazio="Nenhum treinamento no período." />
            </Painel>
            <Painel titulo="Investimento por treinamento" descricao="Top 15 · custo das horas + valor do curso · clique para ver">
              <BarrasH itens={d.investimentoPorCurso} formato={fmtMoeda} aoClicar={porGrupo("curso")} vazio="Nenhum investimento no período." />
            </Painel>
            <Painel titulo="Horas de treinamento por pessoa" descricao="Top 15 · clique para ver os cursos da pessoa">
              <BarrasH itens={d.horasPorPessoa} formato={fmtHoras} aoClicar={porGrupo("pessoaTreinamento")} vazio="Ninguém com horas de treinamento no período." />
            </Painel>
          </GradeDePaineis>

          <h2 className="mt-2 font-display text-lg font-semibold text-foreground">PDI e horas de estudo</h2>
          <GradeKpis colunas={4}>
            <Kpi
              rotulo="Horas de estudo do PDI"
              valor={fmtHoras(d.pdi.horas)}
              sub={`${fmtInt(d.pdi.sessoes)} sessões · ${fmtInt(d.pdi.pessoasEstudaram)} pessoas`}
              onClick={abrir({ indicador: "horasPdi" })}
              bomQuando="subir"
              ajuda="Soma das sessões de estudo (Start/Stop em Treinamento › Meu PDI) que começaram no período, pelo dia de Brasília."
            />
            <Kpi
              rotulo="Pessoas com PDI em aberto"
              valor={fmtInt(d.pdi.pessoasComPdi)}
              sub={`${fmtInt(d.pdi.acoesAbertas)} ações abertas`}
              onClick={abrir({ indicador: "pessoasComPdi" })}
              ajuda="Pessoas com ao menos uma ação do PDI não iniciada ou em andamento hoje, na Senior X."
            />
            <Kpi
              rotulo="Ações do PDI atrasadas"
              valor={fmtInt(d.pdi.acoesAtrasadas)}
              tom={d.pdi.acoesAtrasadas ? "atencao" : "neutro"}
              onClick={abrir({ indicador: "acoesPdiAtrasadas" })}
              ajuda="Ações abertas com prazo antes de hoje."
            />
            <Kpi
              rotulo="Ações do PDI concluídas"
              valor={fmtInt(d.pdi.acoesConcluidas)}
              onClick={abrir({ indicador: "acoesPdiConcluidas" })}
              bomQuando="subir"
              ajuda="Ações concluídas na Senior X com a última atualização no período (a Senior X não informa a data de conclusão)."
            />
          </GradeKpis>
          <GradeDePaineis colunas={2}>
            <Painel titulo="Horas de estudo do PDI por mês" descricao="Sessões do Start/Stop · clique no mês para ver">
              <Colunas
                pontos={d.horasPdiPorMes.map((m) => ({ rotulo: m.rotulo, valores: [m.valor] }))}
                series={[{ nome: "Horas", cor: "primary" }]}
                formato={fmtHoras}
                aoClicar={(i) => (d.horasPdiPorMes[i].valor ? abrir({ indicador: "mesPdi", mes: d.horasPdiPorMes[i].mes }) : undefined)}
              />
            </Painel>
            <Painel titulo="Horas de estudo do PDI por pessoa" descricao="Top 15 no período · clique para ver as sessões">
              <BarrasH itens={d.horasPdiPorPessoa} formato={fmtHoras} aoClicar={porGrupo("pessoaPdi")} vazio="Ninguém registrou estudo do PDI no período." />
            </Painel>
          </GradeDePaineis>

          {pedido && <ModalOrigemRh tela="treinamento" pedido={pedido} tipos={TIPOS_TREINAMENTO} onClose={fechar} />}
        </>
      )}
    </PaginaRh>
  );
}
