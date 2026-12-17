import { useState } from "react";
import { useFiltrosChamados } from "../../components/analisesKyria/FiltrosChamados";
import { API_CHAMADOS, CabecalhoChamados, CorpoChamados, useConsultaChamados } from "../../components/analisesKyria/comum";
import { ListaServidor } from "../../components/colunas/ListaServidor";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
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
  cobertura: { semHistorico: number; semRegra: number };
}

/** Linha da lista "Estourados e em risco" (GET /sla/alerta, lista do kit com "Mais campos"). */
interface LinhaAlerta {
  id: string;
  chamado: string;
  titulo: string;
  prioridade: string;
  mede: string;
  modulo: string;
  cliente: string;
  responsavel: string;
  horasUteis: number;
  prazoHoras: number;
  situacao: string;
}

const texto = (nome: keyof LinhaAlerta, titulo: string, extra: Partial<DefColuna<LinhaAlerta>> = {}): DefColuna<LinhaAlerta> => ({
  nome,
  titulo,
  largura: 150,
  classe: "text-sm",
  texto: (l) => String(l[nome] ?? ""),
  render: (l) => String(l[nome] ?? ""),
  ...extra,
});

const COLUNAS_ALERTA: DefColuna<LinhaAlerta>[] = [
  texto("chamado", "Chamado", { fixa: true, largura: 120, classe: "font-mono text-sm" }),
  {
    nome: "situacao",
    titulo: "Situação",
    largura: 130,
    classe: "text-sm",
    texto: (l) => l.situacao,
    render: (l) => (
      <span className={cn("font-medium", l.situacao === "Em aberto — estourado" ? "text-destructive" : "text-warning")}>
        {l.situacao === "Em aberto — estourado" ? "Estourado" : "Em risco"}
      </span>
    ),
  },
  { nome: "horasUteis", titulo: "Horas úteis", direita: true, largura: 120, classe: "tabular-nums text-sm", formatarResumo: (v) => fmtHoras(v), render: (l) => fmtHoras(l.horasUteis) },
  { nome: "prazoHoras", titulo: "Prazo", direita: true, largura: 100, classe: "tabular-nums text-sm", formatarResumo: (v) => fmtHoras(v), render: (l) => fmtHoras(l.prazoHoras) },
  texto("titulo", "Título", { largura: 320 }),
  texto("cliente", "Cliente"),
  texto("responsavel", "Responsável"),
  texto("prioridade", "Prioridade", { largura: 110 }),
  texto("mede", "Mede", { largura: 110 }),
  texto("modulo", "Módulo", { ocultaPorPadrao: true }),
];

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
              <ListaServidor<LinhaAlerta>
                chave="analises-kyria.sla-alerta"
                url={`${API_CHAMADOS}/sla/alerta`}
                params={filtros.params}
                defs={COLUNAS_ALERTA}
                chaveLinha={(l) => l.id}
                rotulo="chamados"
                vazio="Nenhum chamado em aberto estourado ou em risco."
                pageSize={50}
                camposRelacionados
                exportavel="chamados-estourados-e-em-risco"
                imprimir={{ titulo: "Chamados estourados e em risco" }}
                pdf={{ titulo: "Chamados estourados e em risco", arquivo: "chamados-estourados-e-em-risco" }}
              />
            </Painel>
          </>
        )}
      </CorpoChamados>
    </div>
  );
}
