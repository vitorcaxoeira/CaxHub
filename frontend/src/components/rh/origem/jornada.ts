import { centroCusto, data, horas, inteiro, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem da Conformidade de Jornada (GET /rh/jornada/detalhe): dias marcados, pessoas e a escala 12x36.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
}
interface Dia extends Pessoa {
  data: string;
  marcacoes: string;
  qtdMarcacoes: number;
  horas: number | null;
  eventos: string;
  qtdEventos: number;
}
interface ComOcorrencia extends Pessoa {
  dias: number;
  e1: number;
  e2: number;
  e3: number;
  e4: number;
  e5: number;
  e6: number;
  total: number;
}
interface Em12x36 extends Pessoa {
  escala: string | null;
}

export const TIPOS_JORNADA = {
  diasDeJornada: tabela<Dia>(
    "rh.jornada.origem",
    [
      ...pessoa<Dia>(),
      data<Dia>("data", "Data"),
      texto<Dia>("marcacoes", "Marcações", 240, { classe: "tabular-nums" }),
      inteiro<Dia>("qtdMarcacoes", "Batidas", 90),
      horas<Dia>("horas", "Horas"),
      inteiro<Dia>("qtdEventos", "Ocorrências", 110),
      texto<Dia>("eventos", "Regras quebradas", 320, { quebra: true }),
      centroCusto<Dia>(),
    ],
    true,
  ),
  pessoasComOcorrencia: tabela<ComOcorrencia>("rh.jornada.origem.pessoas", [
    ...pessoa<ComOcorrencia>(),
    inteiro<ComOcorrencia>("dias", "Dias", 80),
    inteiro<ComOcorrencia>("e1", "Jornada", 90),
    inteiro<ComOcorrencia>("e2", "Intraj.", 90),
    inteiro<ComOcorrencia>("e3", "HE 12x36", 100),
    inteiro<ComOcorrencia>("e4", "Interj.", 90),
    inteiro<ComOcorrencia>("e5", "12x36", 80),
    inteiro<ComOcorrencia>("e6", "DSR", 80),
    inteiro<ComOcorrencia>("total", "Total", 90),
    centroCusto<ComOcorrencia>(),
  ]),
  escala12x36: tabela<Em12x36>("rh.jornada.origem.escala", [...pessoa<Em12x36>(), texto<Em12x36>("escala", "Escala", 260), centroCusto<Em12x36>()]),
};
