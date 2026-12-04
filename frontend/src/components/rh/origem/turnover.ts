import { cargo, centroCusto, data, inteiro, pessoa, simNao, tabela, texto } from "./campos";

// Linhas do detalhe de origem do Turnover (GET /rh/turnover/detalhe): as pessoas da conta e as coortes de retenção.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
  cargo: string;
  admissao: string | null;
  desligamento: string | null;
}
interface DaConta extends Pessoa {
  causa: string | null;
  iniciativa: string | null;
  diasDeCasa: number | null;
  noInicio: boolean;
  noFim: boolean;
  admitido: boolean;
  desligado: boolean;
}
interface DaCoorte extends Pessoa {
  marco: string;
  retido: boolean;
}

export const TIPOS_TURNOVER = {
  pessoasTurnover: tabela<DaConta>("rh.turnover.origem", [
    ...pessoa<DaConta>(),
    data<DaConta>("admissao", "Admissão"),
    data<DaConta>("desligamento", "Desligamento", 120),
    simNao<DaConta>("noInicio", "No início"),
    simNao<DaConta>("noFim", "No fim"),
    simNao<DaConta>("admitido", "Admitido"),
    simNao<DaConta>("desligado", "Desligado"),
    texto<DaConta>("causa", "Causa", 220),
    texto<DaConta>("iniciativa", "Quem decidiu", 160),
    inteiro<DaConta>("diasDeCasa", "Dias de casa", 110, { resumos: ["media", "minimo", "maximo"] }),
    centroCusto<DaConta>(),
    cargo<DaConta>(),
  ]),
  coorte: tabela<DaCoorte>("rh.turnover.origem.coorte", [
    ...pessoa<DaCoorte>(),
    data<DaCoorte>("admissao", "Admissão"),
    data<DaCoorte>("marco", "Marco"),
    simNao<DaCoorte>("retido", "Continuava", 110),
    data<DaCoorte>("desligamento", "Desligamento", 120),
    centroCusto<DaCoorte>(),
    cargo<DaCoorte>(),
  ]),
};
