import { cargo, centroCusto, data, inteiro, moeda, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem das Rescisões (GET /rh/rescisoes/detalhe): rescisões calculadas e as verbas delas.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
}
interface Rescisao extends Pessoa {
  admissao: string | null;
  demissao: string;
  causa: string;
  iniciativa: string;
  diasDeCasa: number | null;
  cargo: string;
  posto: string;
  proventos: number;
  descontos: number;
  liquido: number;
  saldoFgts: number;
}
interface Verba extends Pessoa {
  demissao: string;
  grupoEvento: string;
  evento: string;
  valor: number;
}

export const TIPOS_RESCISOES = {
  rescisoes: tabela<Rescisao>("rh.rescisoes.origem", [
    ...pessoa<Rescisao>(),
    data<Rescisao>("admissao", "Admissão"),
    data<Rescisao>("demissao", "Demissão"),
    inteiro<Rescisao>("diasDeCasa", "Dias de casa", 110, { resumos: ["media", "minimo", "maximo"] }),
    texto<Rescisao>("causa", "Causa", 230),
    texto<Rescisao>("iniciativa", "Quem decidiu", 160),
    moeda<Rescisao>("proventos", "Proventos"),
    moeda<Rescisao>("descontos", "Descontos"),
    moeda<Rescisao>("liquido", "Líquido"),
    moeda<Rescisao>("saldoFgts", "Saldo de FGTS"),
    centroCusto<Rescisao>(),
    cargo<Rescisao>(),
    texto<Rescisao>("posto", "Posto", 180, { ocultaPorPadrao: true }),
  ]),
  verbasRescisao: tabela<Verba>(
    "rh.rescisoes.origem.verbas",
    [...pessoa<Verba>(), data<Verba>("demissao", "Demissão"), texto<Verba>("evento", "Evento", 240), moeda<Verba>("valor", "Valor"), texto<Verba>("grupoEvento", "Tipo de evento", 160), centroCusto<Verba>()],
    true,
  ),
};
