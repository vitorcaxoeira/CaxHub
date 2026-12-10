import { data, horas, inteiro, moeda, simNao, tabela, texto } from "./campos";
import { fmtDec } from "../formato";

// Linhas do detalhe de origem do Treinamento (GET /rh/treinamento/detalhe): certificações (situação de hoje), provas (tentativas do período) e
// participações nos treinamentos (cursos com início no período, com custo das horas e valor do curso rateado).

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

export interface ParticipacaoDeOrigem {
  id: number;
  curso: string;
  modalidade: string;
  colaborador: string | null;
  horas: number;
  valorHora: number | null;
  custoHoras: number;
  valorCurso: number;
  investimento: number;
  pendente: boolean;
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
  participacoes: tabela<ParticipacaoDeOrigem>("rh.treinamento.origem.participacoes", [
    texto<ParticipacaoDeOrigem>("curso", "Treinamento", 280, { fixa: true, resumos: ["contagem"] }),
    texto<ParticipacaoDeOrigem>("modalidade", "Modalidade", 110),
    texto<ParticipacaoDeOrigem>("colaborador", "Participante", 220, { render: (l) => l.colaborador ?? "sem participante" }),
    horas<ParticipacaoDeOrigem>("horas", "Horas", 90, { resumos: ["soma"] }),
    moeda<ParticipacaoDeOrigem>("valorHora", "Valor/hora", 110),
    moeda<ParticipacaoDeOrigem>("custoHoras", "Custo das horas", 140, { resumos: ["soma"] }),
    moeda<ParticipacaoDeOrigem>("valorCurso", "Valor do curso (rateio)", 170, { resumos: ["soma"] }),
    moeda<ParticipacaoDeOrigem>("investimento", "Investimento", 140, { resumos: ["soma"] }),
    simNao<ParticipacaoDeOrigem>("pendente", "Falta preencher", 130, { dica: "Sem horas ou sem valor/hora: entra com custo zero até completar" }),
  ]),
};
