import type { Campo } from "./campos";
import { data, inteiro, tabela, texto } from "./campos";

// Linhas do detalhe de origem do Recrutamento (GET /rh/recrutamento/detalhe): vagas da Senior X com o complemento do DHO.

export interface VagaDeOrigem {
  codigo: number;
  titulo: string;
  situacaoRotulo: string;
  motivo: string;
  departamento: string;
  filial: string | null;
  solicitante: string | null;
  recrutador: string | null;
  abertaEm: string | null;
  concluidaEm: string | null;
  dias: number | null;
  propostasFeitas: number | null;
  propostasAceitas: number | null;
  indicacaoInterna: boolean | null;
  preenchidaInternamente: boolean | null;
  admitidoNome: string | null;
  admitidoEm: string | null;
  permanencia: string | null;
}

/** Sim / Não / — (não informado): o simNao do kit mostra "—" também para o "não". */
function simNaoInformado(nome: "indicacaoInterna" | "preenchidaInternamente", titulo: string): Campo<VagaDeOrigem> {
  return {
    def: { nome, titulo, largura: 110, centro: true, render: (l) => (l[nome] == null ? "—" : l[nome] ? "Sim" : "Não") },
    coluna: { nome, tipo: "booleano" },
  };
}

export const TIPOS_RECRUTAMENTO = {
  vagas: tabela<VagaDeOrigem>("rh.recrutamento.origem", [
    inteiro<VagaDeOrigem>("codigo", "Código", 90, { resumos: ["contagem"], render: (l) => l.codigo }),
    texto<VagaDeOrigem>("titulo", "Vaga", 260, { fixa: true }),
    texto<VagaDeOrigem>("situacaoRotulo", "Situação", 120),
    texto<VagaDeOrigem>("motivo", "Motivo", 150),
    data<VagaDeOrigem>("abertaEm", "Aberta em"),
    data<VagaDeOrigem>("concluidaEm", "Concluída em"),
    inteiro<VagaDeOrigem>("dias", "Dias", 80, { resumos: ["media", "minimo", "maximo"] }),
    inteiro<VagaDeOrigem>("propostasFeitas", "Propostas feitas", 120, { resumos: ["soma"] }),
    inteiro<VagaDeOrigem>("propostasAceitas", "Propostas aceitas", 120, { resumos: ["soma"] }),
    simNaoInformado("indicacaoInterna", "Indicação interna"),
    simNaoInformado("preenchidaInternamente", "Interna"),
    texto<VagaDeOrigem>("admitidoNome", "Admitido", 220),
    data<VagaDeOrigem>("admitidoEm", "Admissão"),
    texto<VagaDeOrigem>("permanencia", "Permanece 3m", 130),
    texto<VagaDeOrigem>("departamento", "Departamento", 200),
    texto<VagaDeOrigem>("filial", "Filial", 160, { ocultaPorPadrao: true }),
    texto<VagaDeOrigem>("solicitante", "Solicitante", 200, { ocultaPorPadrao: true }),
    texto<VagaDeOrigem>("recrutador", "Recrutador", 200, { ocultaPorPadrao: true }),
  ]),
};
