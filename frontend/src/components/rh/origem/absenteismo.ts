import { cargo, centroCusto, data, horas, pessoa, tabela, texto } from "./campos";

// Linhas do detalhe de origem do Absenteísmo (GET /rh/absenteismo/detalhe): as situações do ponto por pessoa e dia.

interface DiaDePonto {
  numcad: number;
  nome: string | null;
  tipo: string;
  data: string;
  diaDaSemana: string;
  situacao: string;
  classificacao: string;
  horas: number;
  centroCusto: string;
  cargo: string;
}

export const TIPOS_ABSENTEISMO = {
  diasDePonto: tabela<DiaDePonto>(
    "rh.absenteismo.origem",
    [
      ...pessoa<DiaDePonto>(),
      data<DiaDePonto>("data", "Data"),
      texto<DiaDePonto>("diaDaSemana", "Dia", 90),
      texto<DiaDePonto>("situacao", "Situação", 230),
      texto<DiaDePonto>("classificacao", "Classificação", 200),
      horas<DiaDePonto>("horas", "Horas"),
      centroCusto<DiaDePonto>(),
      cargo<DiaDePonto>({ ocultaPorPadrao: true }),
      texto<DiaDePonto>("tipo", "Tipo", 110, { ocultaPorPadrao: true }),
    ],
    true,
  ),
};
