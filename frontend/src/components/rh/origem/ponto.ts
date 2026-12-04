import { cargo, centroCusto, data, horas, inteiro, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem de Horas Extras e Banco (GET /rh/ponto/detalhe): lançamentos do ponto, pessoas e saldos do banco.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
  cargo: string;
}
interface Lancamento extends Pessoa {
  data: string;
  diaDaSemana: string;
  situacao: string;
  familia: string;
  horas: number;
}
interface ComExtra extends Pessoa {
  dias: number;
  horas: number;
}
interface Saldo extends Pessoa {
  saldo: number;
  ate90: number;
  de91a180: number;
  acima180: number;
}

export const TIPOS_PONTO = {
  lancamentos: tabela<Lancamento>(
    "rh.ponto.origem",
    [
      ...pessoa<Lancamento>(),
      data<Lancamento>("data", "Data"),
      texto<Lancamento>("diaDaSemana", "Dia", 90),
      texto<Lancamento>("situacao", "Situação", 230),
      texto<Lancamento>("familia", "Destino", 150),
      horas<Lancamento>("horas", "Horas"),
      centroCusto<Lancamento>(),
      cargo<Lancamento>({ ocultaPorPadrao: true }),
    ],
    true,
  ),
  pessoasComExtra: tabela<ComExtra>("rh.ponto.origem.pessoas", [
    ...pessoa<ComExtra>(),
    inteiro<ComExtra>("dias", "Dias com extra", 120),
    horas<ComExtra>("horas", "Horas extras", 120),
    centroCusto<ComExtra>(),
    cargo<ComExtra>(),
  ]),
  saldos: tabela<Saldo>("rh.ponto.origem.saldos", [
    ...pessoa<Saldo>(),
    horas<Saldo>("saldo", "Saldo"),
    horas<Saldo>("ate90", "Até 90 dias", 120),
    horas<Saldo>("de91a180", "91 a 180 dias", 120),
    horas<Saldo>("acima180", "Mais de 180 dias", 140),
    centroCusto<Saldo>(),
    cargo<Saldo>(),
  ]),
};
