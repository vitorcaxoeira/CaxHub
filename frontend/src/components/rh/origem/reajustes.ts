import { cargo, centroCusto, data, inteiro, moeda, percentual, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem dos Reajustes (GET /rh/reajustes/detalhe): alterações salariais e a fila de quem está sem aumento.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
  cargo: string;
}
interface Alteracao extends Pessoa {
  data: string;
  motivo: string;
  faixa: string;
  salarioAnterior: number;
  salario: number;
  percentual: number;
}
interface SemAumento extends Pessoa {
  admissao: string | null;
  ultimoAumento: string | null;
  dias: number | null;
  faixa: string;
  salario: number | null;
}

export const TIPOS_REAJUSTES = {
  alteracoes: tabela<Alteracao>("rh.reajustes.origem", [
    ...pessoa<Alteracao>(),
    data<Alteracao>("data", "Data"),
    texto<Alteracao>("motivo", "Motivo", 220),
    moeda<Alteracao>("salarioAnterior", "Salário anterior", 140),
    moeda<Alteracao>("salario", "Salário novo"),
    percentual<Alteracao>("percentual", "Percentual"),
    centroCusto<Alteracao>(),
    cargo<Alteracao>(),
    texto<Alteracao>("faixa", "Faixa", 130, { ocultaPorPadrao: true }),
  ]),
  semAumento: tabela<SemAumento>("rh.reajustes.origem.sem-aumento", [
    ...pessoa<SemAumento>(),
    data<SemAumento>("admissao", "Admissão"),
    data<SemAumento>("ultimoAumento", "Último aumento", 130),
    inteiro<SemAumento>("dias", "Dias desde então", 130, { resumos: ["media", "minimo", "maximo"] }),
    texto<SemAumento>("faixa", "Faixa", 150),
    moeda<SemAumento>("salario", "Salário atual", 130),
    centroCusto<SemAumento>(),
    cargo<SemAumento>(),
  ]),
};
