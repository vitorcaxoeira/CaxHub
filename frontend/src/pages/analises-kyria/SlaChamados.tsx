import { useState } from "react";
import { useFiltrosChamados } from "../../components/analisesKyria/FiltrosChamados";
import { CabecalhoChamados, CorpoChamados, useConsultaChamados } from "../../components/analisesKyria/comum";
import { Aviso, GradeKpis, Kpi, Painel, Tabela } from "../../components/rh/blocos";
import { fmtHoras, fmtInt, fmtPct } from "../../components/rh/formato";
import { BarrasHEmpilhadas, Colunas, GradeDePaineis } from "../../components/rh/graficos";
import { SelectFiltro } from "../../components/ui/ControlesFiltro";
import { cn } from "../../lib/cn";

// Análises Kyria › SLA de Chamados (16/12/2026): prazos do termo de suporte em horas úteis, só para chamados abertos direto no Kyria (os
// migrados não têm histórico de status). As regras são as da Configuração de SLA, pela vigência na data de abertura.

interface Sla {
  meses: number[];
  kpis: {
    concluidos: number;
    noPrazo: number;
    noPrazoPct: number | null;
    posicionamentoPct: number | null;
    estouroMedioHoras: number | null;
    abertosEstourados: number;
    emRisco: number;
  };
  porMes: { mes: number; rotulo: string; noPrazo: number; fora: number; noPrazoPct: number | null }[];
  porPrioridade: {
    prioridade: string;
    prazoSolucao: number | null;
    prazoInicio: number | null;
    concluidos: number;
    noPrazoPct: number | null;
    medianaHoras: number | null;
    estouroMedioHoras: number | null;
  }[];
  porDimensao: { rotulo: string; noPrazo: number; fora: number; noPrazoPct: number }[];
  alerta: {
    chamado: string;
    titulo: string;
    prioridade: string;
    mede: string;
    cliente: string;
    responsavel: string;
    horasUteis: number;
    prazoHoras: number;
    situacao: string;
  }[];
  cobertura: { semHistorico: number; semRegra: number };
}

const DIMENSOES = [
  { valor: "modulo", rotulo: "Módulo" },
  { valor: "cliente", rotulo: "Cliente" },
  { valor: "time", rotulo: "Time" },
  { valor: "responsavel", rotulo: "Responsável" },
  { valor: "servico", rotulo: "Serviço" },
];

const SERIES_PRAZO = [
  { nome: "No prazo", cor: "success" as const },
  { nome: "Fora do prazo", cor: "destructive" as const },
];

export function SlaChamados() {
  const filtros = useFiltrosChamados("analises-kyria.chamados-sla");
  const [dimensao, setDimensao] = useState("modulo");
  const { dados, erro, carregando } = useConsultaChamados<Sla>("sla", { ...filtros.params, dimensao }, filtros.pronto);
  const rotuloDimensao = DIMENSOES.find((d) => d.valor === dimensao)!.rotulo.toLowerCase();

  return (
    <div className="space-y-5">
      <CabecalhoChamados titulo="SLA de Chamados">
        Prazos do termo de suporte, em horas úteis, descontando o tempo aguardando o cliente. Vale para chamados abertos direto no Kyria (a partir de julho/2026).
      </CabecalhoChamados>
      {filtros.barra}
      <CorpoChamados carregando={carregando} erro={erro} temDados={!!dados}>
        {dados && (
          <>
            {dados.cobertura.semHistorico > 0 && (
              <Aviso tom="alerta">
                {fmtInt(dados.cobertura.semHistorico)} chamado(s) do período ainda sem histórico lido do Kyria: ficam fora até a próxima sincronização.
              </Aviso>
            )}
            {dados.cobertura.semRegra > 0 && (
              <Aviso tom="alerta">
                {fmtInt(dados.cobertura.semRegra)} chamado(s) do período foram abertos sem regra de SLA vigente (ver Configuração de SLA) e ficam fora.
              </Aviso>
            )}

            <GradeKpis colunas={3}>
              <Kpi rotulo="Concluídos no período" valor={fmtInt(dados.kpis.concluidos)} sub={`${fmtInt(dados.kpis.noPrazo)} no prazo`} />
              <Kpi rotulo="% no prazo" valor={fmtPct(dados.kpis.noPrazoPct)} />
              <Kpi rotulo="Posicionamento no prazo" valor={fmtPct(dados.kpis.posicionamentoPct)} sub="1º atendimento dentro do prazo de início" />
              <Kpi rotulo="Estouro médio" valor={fmtHoras(dados.kpis.estouroMedioHoras)} sub="horas úteis além do prazo" />
              <Kpi rotulo="Em aberto estourados" valor={fmtInt(dados.kpis.abertosEstourados)} tom={dados.kpis.abertosEstourados ? "ruim" : "neutro"} sub="hoje" />
              <Kpi rotulo="Em aberto em risco" valor={fmtInt(dados.kpis.emRisco)} tom={dados.kpis.emRisco ? "atencao" : "neutro"} sub="hoje" />
            </GradeKpis>

            <Painel titulo="Concluídos no prazo e fora, por mês de abertura">
              <Colunas
                pontos={dados.porMes.map((m) => ({ rotulo: m.rotulo, valores: [m.noPrazo, m.fora, m.noPrazoPct] }))}
                series={[...SERIES_PRAZO, { nome: "% no prazo", cor: "foreground", tipo: "linha", eixoDireito: true }]}
                empilhado
              />
            </Painel>

            <GradeDePaineis>
              <Painel
                titulo="Por prioridade"
                descricao="Prazos da regra vigente hoje, em horas úteis."
                ajuda="Requisição mede o tempo até o início do atendimento; os demais serviços medem o tempo até a solução. Chamados cancelados ficam fora."
              >
                <Tabela
                  linhas={dados.porPrioridade}
                  colunas={[
                    { titulo: "Prioridade", render: (l) => l.prioridade },
                    { titulo: "Solução", alinhar: "dir", render: (l) => fmtHoras(l.prazoSolucao) },
                    { titulo: "Início", alinhar: "dir", render: (l) => fmtHoras(l.prazoInicio) },
                    { titulo: "Concluídos", alinhar: "dir", render: (l) => fmtInt(l.concluidos) },
                    { titulo: "% no prazo", alinhar: "dir", render: (l) => fmtPct(l.noPrazoPct) },
                    { titulo: "Mediana", alinhar: "dir", render: (l) => fmtHoras(l.medianaHoras) },
                    { titulo: "Estouro médio", alinhar: "dir", render: (l) => fmtHoras(l.estouroMedioHoras) },
                  ]}
                />
              </Painel>
              <Painel
                titulo={`SLA por ${rotuloDimensao}`}
                descricao="Do pior para o melhor percentual no prazo."
                acao={
                  <SelectFiltro aria-label="Agrupar SLA por" className="w-40" value={dimensao} onChange={(e) => setDimensao(e.target.value)}>
                    {DIMENSOES.map((d) => (
                      <option key={d.valor} value={d.valor}>
                        {d.rotulo}
                      </option>
                    ))}
                  </SelectFiltro>
                }
              >
                <BarrasHEmpilhadas
                  itens={dados.porDimensao.map((d) => ({
                    rotulo: d.rotulo,
                    valores: [d.noPrazo, d.fora],
                    texto: fmtPct(d.noPrazoPct),
                    detalhe: `${fmtInt(d.noPrazo + d.fora)} concluído(s)`,
                  }))}
                  series={SERIES_PRAZO}
                />
              </Painel>
            </GradeDePaineis>

            <Painel titulo="Estourados e em risco (até 40)" descricao="Chamados em aberto hoje, do mais atrasado em relação ao prazo para o menos.">
              <Tabela
                chave="analises-kyria.sla-alerta"
                vazio="Nenhum chamado em aberto estourado ou em risco."
                linhas={dados.alerta}
                colunas={[
                  { titulo: "Chamado", nome: "chamado", tipo: "texto", render: (l) => <span className="font-mono">{l.chamado}</span> },
                  {
                    titulo: "Situação",
                    nome: "situacao",
                    tipo: "texto",
                    render: (l) => (
                      <span className={cn("font-medium", l.situacao === "Em aberto — estourado" ? "text-destructive" : "text-warning")}>
                        {l.situacao === "Em aberto — estourado" ? "Estourado" : "Em risco"}
                      </span>
                    ),
                  },
                  { titulo: "Horas úteis", nome: "horasUteis", tipo: "decimal", horas: true, alinhar: "dir", render: (l) => fmtHoras(l.horasUteis) },
                  { titulo: "Prazo", nome: "prazoHoras", tipo: "decimal", horas: true, alinhar: "dir", render: (l) => fmtHoras(l.prazoHoras) },
                  { titulo: "Título", nome: "titulo", tipo: "texto", render: (l) => <span title={l.titulo}>{l.titulo}</span> },
                  { titulo: "Cliente", nome: "cliente", tipo: "texto", render: (l) => l.cliente },
                  { titulo: "Responsável", nome: "responsavel", tipo: "texto", render: (l) => l.responsavel },
                  { titulo: "Prioridade", nome: "prioridade", tipo: "texto", render: (l) => l.prioridade },
                  { titulo: "Mede", nome: "mede", tipo: "texto", render: (l) => l.mede },
                ]}
              />
            </Painel>
          </>
        )}
      </CorpoChamados>
    </div>
  );
}
