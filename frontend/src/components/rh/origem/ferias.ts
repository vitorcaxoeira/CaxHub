import { centroCusto, data, dias, moeda, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem das Férias (GET /rh/ferias/detalhe): períodos aquisitivos em aberto e a programação.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
}
interface Periodo extends Pessoa {
  inicio: string;
  fim: string;
  limite: string;
  saldo: number;
  situacao: string;
  passivo: number | null;
}
interface Programada extends Pessoa {
  inicio: string;
  dias: number;
  abono: number;
}
interface NoPeriodo extends Programada {
  fim: string;
  diasNoPeriodo: number;
  tipo: string;
}

export const TIPOS_FERIAS = {
  periodos: tabela<Periodo>("rh.ferias.origem", [
    ...pessoa<Periodo>(),
    data<Periodo>("inicio", "Período de"),
    data<Periodo>("fim", "até"),
    data<Periodo>("limite", "Limite de concessão", 160),
    dias<Periodo>("saldo", "Saldo (dias)", 120),
    texto<Periodo>("situacao", "Situação", 200),
    moeda<Periodo>("passivo", "Passivo da dobra", 150),
    centroCusto<Periodo>(),
  ]),
  programacao: tabela<Programada>("rh.ferias.origem.programacao", [
    ...pessoa<Programada>(),
    data<Programada>("inicio", "Início"),
    dias<Programada>("dias", "Dias de gozo", 120),
    dias<Programada>("abono", "Abono"),
    centroCusto<Programada>(),
  ]),
  noPeriodo: tabela<NoPeriodo>("rh.ferias.origem.noPeriodo", [
    ...pessoa<NoPeriodo>(),
    data<NoPeriodo>("inicio", "Início"),
    data<NoPeriodo>("fim", "Fim"),
    dias<NoPeriodo>("dias", "Dias de gozo", 120),
    dias<NoPeriodo>("abono", "Abono"),
    dias<NoPeriodo>("diasNoPeriodo", "Dias no período", 140),
    texto<NoPeriodo>("tipo", "Tipo", 110),
    centroCusto<NoPeriodo>(),
  ]),
};
