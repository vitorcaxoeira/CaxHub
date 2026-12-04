import { TabelaLocal } from "../colunas/TabelaLocal";
import type { ColunaLocal } from "../colunas/aplicarLocal";
import type { DefColuna } from "../colunas/useColunasConfiguraveis";
import { LinkOrigem } from "./blocos";
import { fmtDec, fmtInt, fmtPct } from "./formato";

// A tabela mensal do turnover, nas colunas da aba "Turnover" da planilha do DHO.

export interface MesDoTurnover {
  mes: string;
  rotulo: string;
  headcountInicio: number;
  admissoes: number;
  desligamentos: number;
  headcountFim: number;
  headcountMedio: number;
  turnover: number | null;
}

/** Abre os dados de origem de um mês; a linha de total (sem mês) abre o período. */
type AbrirMes = ((mes: string) => void) | undefined;

const DEFS: DefColuna<MesDoTurnover, AbrirMes>[] = [
  { nome: "mes", titulo: "Mês", fixa: true, largura: 100, render: (l, abrir) => (abrir ? <LinkOrigem onClick={() => abrir(l.mes)}>{l.rotulo}</LinkOrigem> : l.rotulo) },
  { nome: "headcountInicio", titulo: "Colab. início", direita: true, largura: 120, classe: "tabular-nums", render: (l) => fmtInt(l.headcountInicio) },
  { nome: "admissoes", titulo: "Admissões", direita: true, largura: 110, classe: "tabular-nums", render: (l) => fmtInt(l.admissoes) },
  { nome: "desligamentos", titulo: "Desligamentos", direita: true, largura: 130, classe: "tabular-nums", render: (l) => fmtInt(l.desligamentos) },
  { nome: "headcountFim", titulo: "Colab. final", direita: true, largura: 110, classe: "tabular-nums", render: (l) => fmtInt(l.headcountFim) },
  { nome: "headcountMedio", titulo: "HC médio", direita: true, largura: 110, classe: "tabular-nums", formatarResumo: (v) => fmtDec(v), render: (l) => fmtDec(l.headcountMedio) },
  { nome: "turnover", titulo: "% Turnover", direita: true, largura: 120, classe: "tabular-nums", formatarResumo: (v) => fmtPct(v, 2), avisoResumo: "o total do período está na linha de total", render: (l) => fmtPct(l.turnover, 2) },
];

const COLUNAS: ColunaLocal[] = [
  { nome: "mes", tipo: "texto", obrigatoria: true },
  { nome: "headcountInicio", tipo: "inteiro" },
  { nome: "admissoes", tipo: "inteiro" },
  { nome: "desligamentos", tipo: "inteiro" },
  { nome: "headcountFim", tipo: "inteiro" },
  { nome: "headcountMedio", tipo: "decimal" },
  { nome: "turnover", tipo: "decimal" },
];

export function TabelaTurnoverMensal({ meses, total, aoAbrir }: { meses: MesDoTurnover[]; total: MesDoTurnover; aoAbrir?: AbrirMes }) {
  return (
    <TabelaLocal<MesDoTurnover, AbrirMes>
      ctx={aoAbrir}
      chave="rh.turnover.mensal"
      defs={DEFS}
      colunas={COLUNAS}
      linhas={meses}
      chaveLinha={(l) => l.mes}
      vazio="Sem meses no período."
      linhaDeTotal={total}
    />
  );
}
