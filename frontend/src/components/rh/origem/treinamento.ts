import { data, inteiro, tabela, texto } from "./campos";
import { fmtDec } from "../formato";

// Linhas do detalhe de origem do Treinamento (GET /rh/treinamento/detalhe): certificações (situação de hoje) e provas (tentativas do período).

export interface CertificacaoDeOrigem {
  aluno: string;
  colaborador: string | null;
  trilha: string;
  situacao: string;
  validade: string | null;
  diasParaVencer: number | null;
  ultimaTentativaEm: string | null;
}

export interface ProvaDeOrigem {
  aluno: string;
  colaborador: string | null;
  trilha: string;
  prova: string;
  tentativa: number | null;
  nota: number | null;
  situacao: string;
  realizadaEm: string;
  resultado: string;
}

export const TIPOS_TREINAMENTO = {
  certificacoes: tabela<CertificacaoDeOrigem>("rh.treinamento.origem.certificacoes", [
    texto<CertificacaoDeOrigem>("aluno", "Aluno (Universidade)", 220, { fixa: true, resumos: ["contagem"] }),
    texto<CertificacaoDeOrigem>("colaborador", "Colaborador (HCM)", 220, { render: (l) => l.colaborador ?? "sem vínculo" }),
    texto<CertificacaoDeOrigem>("trilha", "Trilha", 280),
    texto<CertificacaoDeOrigem>("situacao", "Situação", 140),
    data<CertificacaoDeOrigem>("validade", "Validade"),
    inteiro<CertificacaoDeOrigem>("diasParaVencer", "Dias p/ vencer", 110, { resumos: ["minimo", "maximo"] }),
    data<CertificacaoDeOrigem>("ultimaTentativaEm", "Última prova"),
  ]),
  provas: tabela<ProvaDeOrigem>("rh.treinamento.origem.provas", [
    data<ProvaDeOrigem>("realizadaEm", "Realizada em"),
    texto<ProvaDeOrigem>("aluno", "Aluno (Universidade)", 220, { fixa: true, resumos: ["contagem"] }),
    texto<ProvaDeOrigem>("trilha", "Trilha", 260),
    texto<ProvaDeOrigem>("prova", "Prova", 260),
    inteiro<ProvaDeOrigem>("tentativa", "Tentativa", 90),
    inteiro<ProvaDeOrigem>("nota", "Nota", 80, { resumos: ["media", "minimo", "maximo"], render: (l) => (l.nota == null ? "—" : fmtDec(l.nota, 0)) }),
    texto<ProvaDeOrigem>("resultado", "Resultado", 120),
    texto<ProvaDeOrigem>("situacao", "Situação na Senior", 160, { ocultaPorPadrao: true }),
    texto<ProvaDeOrigem>("colaborador", "Colaborador (HCM)", 220, { ocultaPorPadrao: true }),
  ]),
};
