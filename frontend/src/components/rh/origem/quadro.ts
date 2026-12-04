import type { ColunaLocal } from "../../colunas/aplicarLocal";
import type { DefColuna } from "../../colunas/useColunasConfiguraveis";
import { fmtData, fmtDec, fmtInt } from "../formato";
import { tabelaDeOrigem } from "../ModalOrigemRh";

// Colunas do detalhe de origem do Quadro de Pessoal (GET /rh/quadro/detalhe): uma linha por colaborador.

export interface ColaboradorDeOrigem {
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
  tipo: string;
  situacao: string;
  admissao: string | null;
  desligamento: string | null;
  genero: string;
  idade: number | null;
  tempoCasa: number;
  escolaridade: string;
  centroCusto: string;
  cargo: string;
  local: string;
  posto: string;
  noFim?: boolean;
  admitido?: boolean;
  desligado?: boolean;
}

const marca = (v: boolean | undefined) => (v ? "Sim" : "—");

const BASE: DefColuna<ColaboradorDeOrigem>[] = [
  { nome: "numcad", titulo: "Matrícula", direita: true, largura: 100, classe: "tabular-nums", resumos: ["contagem"], render: (l) => l.numcad },
  { nome: "nome", titulo: "Colaborador", fixa: true, largura: 240, texto: (l) => l.nome, render: (l) => l.nome ?? "—" },
  { nome: "tipo", titulo: "Tipo", largura: 110, texto: (l) => l.tipo, render: (l) => l.tipo },
  { nome: "situacao", titulo: "Situação hoje", dica: "Situação atual do cadastro, não a do mês", largura: 140, texto: (l) => l.situacao, render: (l) => l.situacao },
  { nome: "admissao", titulo: "Admissão", largura: 110, classe: "tabular-nums", render: (l) => fmtData(l.admissao) },
  { nome: "desligamento", titulo: "Desligamento", largura: 120, classe: "tabular-nums", render: (l) => fmtData(l.desligamento) },
  { nome: "tempoCasa", titulo: "Tempo de casa (anos)", direita: true, largura: 120, classe: "tabular-nums", resumos: ["media"], render: (l) => fmtDec(l.tempoCasa, 2) },
  { nome: "idade", titulo: "Idade", direita: true, largura: 80, classe: "tabular-nums", resumos: ["media"], render: (l) => fmtInt(l.idade) },
  { nome: "genero", titulo: "Gênero", largura: 110, texto: (l) => l.genero, render: (l) => l.genero },
  { nome: "escolaridade", titulo: "Escolaridade", largura: 170, ocultaPorPadrao: true, texto: (l) => l.escolaridade, render: (l) => l.escolaridade },
  { nome: "centroCusto", titulo: "Centro de custo", largura: 180, texto: (l) => l.centroCusto, render: (l) => l.centroCusto },
  { nome: "cargo", titulo: "Cargo", largura: 200, texto: (l) => l.cargo, render: (l) => l.cargo },
  { nome: "local", titulo: "Local", largura: 180, texto: (l) => l.local, render: (l) => l.local },
  { nome: "posto", titulo: "Posto", largura: 180, ocultaPorPadrao: true, texto: (l) => l.posto, render: (l) => l.posto },
];

const COLUNAS_BASE: ColunaLocal[] = [
  { nome: "numcad", tipo: "inteiro" },
  { nome: "nome", tipo: "texto" },
  { nome: "tipo", tipo: "texto" },
  { nome: "situacao", tipo: "texto" },
  { nome: "admissao", tipo: "data", utc: true },
  { nome: "desligamento", tipo: "data", utc: true },
  { nome: "tempoCasa", tipo: "decimal" },
  { nome: "idade", tipo: "inteiro" },
  { nome: "genero", tipo: "texto" },
  { nome: "escolaridade", tipo: "texto" },
  { nome: "centroCusto", tipo: "texto" },
  { nome: "cargo", tipo: "texto" },
  { nome: "local", tipo: "texto" },
  { nome: "posto", tipo: "texto" },
];

export const DEFS_COLABORADOR = BASE;
export const COLUNAS_COLABORADOR = COLUNAS_BASE;

/** Um mês da evolução: as mesmas colunas e as marcas de quem estava no fim do mês, entrou ou saiu nele. */
export const DEFS_COLABORADOR_MES: DefColuna<ColaboradorDeOrigem>[] = [
  ...BASE.slice(0, 6),
  { nome: "noFim", titulo: "No fim do mês", centro: true, largura: 120, render: (l) => marca(l.noFim) },
  { nome: "admitido", titulo: "Admitido", dica: "Admitido dentro do mês", centro: true, largura: 100, render: (l) => marca(l.admitido) },
  { nome: "desligado", titulo: "Desligado", dica: "Desligado dentro do mês", centro: true, largura: 100, render: (l) => marca(l.desligado) },
  ...BASE.slice(6),
];
export const COLUNAS_COLABORADOR_MES: ColunaLocal[] = [
  ...COLUNAS_BASE.slice(0, 6),
  { nome: "noFim", tipo: "booleano" },
  { nome: "admitido", tipo: "booleano" },
  { nome: "desligado", tipo: "booleano" },
  ...COLUNAS_BASE.slice(6),
];

export const TIPOS_QUADRO = {
  colaboradores: tabelaDeOrigem<ColaboradorDeOrigem>({ chave: "rh.quadro.origem", defs: DEFS_COLABORADOR, colunas: COLUNAS_COLABORADOR }),
  colaboradoresMes: tabelaDeOrigem<ColaboradorDeOrigem>({ chave: "rh.quadro.origem.mes", defs: DEFS_COLABORADOR_MES, colunas: COLUNAS_COLABORADOR_MES }),
};
