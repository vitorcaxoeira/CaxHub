import { fmtMesAno } from "../formato";
import { centroCusto, moeda, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem da Folha (GET /rh/folha/detalhe): verbas, pessoas da competência e a ponte.

interface Pessoa {
  numcad: number;
  nome: string | null;
  centroCusto: string;
}
interface Verba extends Pessoa {
  comp: string;
  calculo: string;
  evento: string;
  tipo: string;
  valor: number;
}
interface PessoaDaFolha extends Pessoa {
  bruto: number;
  descontos: number;
  liquido: number;
}
interface Ponte extends Pessoa {
  anterior: number | null;
  atual: number | null;
  valor: number;
}

export const TIPOS_FOLHA = {
  verbas: tabela<Verba>(
    "rh.folha.origem.verbas",
    [
      ...pessoa<Verba>(),
      texto<Verba>("comp", "Competência", 120, { render: (l) => fmtMesAno(l.comp) }),
      texto<Verba>("evento", "Evento", 230),
      texto<Verba>("tipo", "Tipo", 130),
      moeda<Verba>("valor", "Valor"),
      texto<Verba>("calculo", "Cálculo", 130),
      centroCusto<Verba>(),
    ],
    true,
  ),
  pessoasFolha: tabela<PessoaDaFolha>(
    "rh.folha.origem.pessoas",
    [...pessoa<PessoaDaFolha>(), moeda<PessoaDaFolha>("bruto", "Bruto"), moeda<PessoaDaFolha>("descontos", "Descontos"), moeda<PessoaDaFolha>("liquido", "Líquido"), centroCusto<PessoaDaFolha>()],
    true,
  ),
  ponte: tabela<Ponte>(
    "rh.folha.origem.ponte",
    [...pessoa<Ponte>(), moeda<Ponte>("anterior", "Bruto anterior"), moeda<Ponte>("atual", "Bruto atual"), moeda<Ponte>("valor", "Entra na ponte"), centroCusto<Ponte>()],
    true,
  ),
};
