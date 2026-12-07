import { TabelaLocal } from "../colunas/TabelaLocal";
import type { ColunaLocal } from "../colunas/aplicarLocal";
import type { DefColuna } from "../colunas/useColunasConfiguraveis";
import { Modal } from "../ui/Modal";
import { Skeleton } from "../ui/Skeleton";
import { Aviso } from "./blocos";
import { fmtData, fmtHoras, fmtInt } from "./formato";
import { RespostaBase, useRh } from "./useRh";

// GET /rh/absenteismo/detalhe: os dias por trás de uma linha de "Quem mais se ausentou", com o mesmo filtro da tela.

export interface PessoaDoRanking {
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
}

interface DiaAusencia {
  data: string;
  diaDaSemana: string;
  situacao: string;
  classificacao: string;
  horas: number;
}

interface Detalhe extends RespostaBase {
  periodo: { de: string; ate: string };
  totalDias: number;
  totalHoras: number;
  dias: DiaAusencia[];
}

const DEFS: DefColuna<DiaAusencia>[] = [
  { nome: "data", titulo: "Data", fixa: true, largura: 110, classe: "tabular-nums", render: (l) => fmtData(l.data) },
  { nome: "diaDaSemana", titulo: "Dia", largura: 100, render: (l) => l.diaDaSemana },
  { nome: "situacao", titulo: "Situação do ponto", largura: 240, texto: (l) => l.situacao, render: (l) => l.situacao },
  { nome: "classificacao", titulo: "Classificação", largura: 180, render: (l) => l.classificacao },
  { nome: "horas", titulo: "Horas", direita: true, largura: 100, classe: "tabular-nums", formatarResumo: (v) => fmtHoras(v), render: (l) => fmtHoras(l.horas) },
];

const COLUNAS: ColunaLocal[] = [
  { nome: "data", tipo: "data", utc: true },
  { nome: "diaDaSemana", tipo: "texto" },
  { nome: "situacao", tipo: "texto" },
  { nome: "classificacao", tipo: "texto" },
  { nome: "horas", tipo: "decimal", horas: true },
];

const SEM_DIAS: DiaAusencia[] = [];

export function ModalDetalheAusencia({ pessoa, onClose }: { pessoa: PessoaDoRanking; onClose: () => void }) {
  // Um parâmetro só para a pessoa: o filtro da tela vai na mesma query e já usa o nome `tipcol`.
  const { dados: d, carregando, erro } = useRh<Detalhe>(`absenteismo/detalhe?pessoa=${pessoa.numemp}:${pessoa.tipcol}:${pessoa.numcad}`);
  const subtitulo = d ? `${fmtData(d.periodo.de)} a ${fmtData(d.periodo.ate)} · ${fmtInt(d.totalDias)} dia${d.totalDias === 1 ? "" : "s"} com ausência · ${fmtHoras(d.totalHoras)}` : undefined;

  return (
    <Modal open onClose={onClose} fecharPorFora={false} title={pessoa.nome ?? `Matrícula ${pessoa.numcad}`} subtitulo={subtitulo} className="max-w-4xl">
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {!d && carregando && <Skeleton className="h-64" />}
      {d && (
        <TabelaLocal<DiaAusencia>
          chave="rh.absenteismo.detalhe"
          defs={DEFS}
          colunas={COLUNAS}
          linhas={d.dias ?? SEM_DIAS}
          chaveLinha={(l, i) => `${l.data}-${l.situacao}-${i}`}
          vazio="Nenhum dia com ausência no período."
          alturaMax="max-h-[55vh]"
        />
      )}
    </Modal>
  );
}
