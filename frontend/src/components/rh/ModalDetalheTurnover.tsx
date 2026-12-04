import { TabelaLocal } from "../colunas/TabelaLocal";
import type { ColunaLocal } from "../colunas/aplicarLocal";
import type { DefColuna } from "../colunas/useColunasConfiguraveis";
import { Modal } from "../ui/Modal";
import { Skeleton } from "../ui/Skeleton";
import { Aviso } from "./blocos";
import { fmtData } from "./formato";
import { FORMULA_TURNOVER, NumerosDoMes, passosDoTurnover } from "./formulaTurnover";
import { RespostaBase, useRh } from "./useRh";

// GET /rh/turnover/detalhe: a conta e as pessoas por trás de uma célula de "Turnover por local", com o mesmo filtro da tela.

export interface CelulaDoTurnover {
  local: string;
  mes: string;
}

interface Pessoa {
  numemp: number;
  tipcol: number;
  numcad: number;
  nome: string | null;
  admissao: string | null;
  desligamento: string | null;
  causa: string | null;
  noInicio: boolean;
  noFim: boolean;
  admitido: boolean;
  desligado: boolean;
}

interface Detalhe extends RespostaBase, NumerosDoMes {
  local: string;
  rotulo: string;
  inicio: string;
  fim: string;
  pessoas: Pessoa[];
}

const marca = (v: boolean) => (v ? "Sim" : "—");

const DEFS: DefColuna<Pessoa>[] = [
  { nome: "numcad", titulo: "Matrícula", direita: true, largura: 100, classe: "tabular-nums", resumos: ["contagem"], render: (l) => l.numcad },
  { nome: "nome", titulo: "Colaborador", fixa: true, largura: 240, texto: (l) => l.nome, render: (l) => l.nome ?? "—" },
  { nome: "admissao", titulo: "Admissão", largura: 110, classe: "tabular-nums", render: (l) => fmtData(l.admissao) },
  { nome: "desligamento", titulo: "Desligamento", largura: 120, classe: "tabular-nums", render: (l) => fmtData(l.desligamento) },
  { nome: "causa", titulo: "Causa do desligamento", largura: 220, texto: (l) => l.causa, render: (l) => l.causa ?? "—" },
  { nome: "noInicio", titulo: "No início", centro: true, largura: 100, render: (l) => marca(l.noInicio) },
  { nome: "noFim", titulo: "No fim", centro: true, largura: 90, render: (l) => marca(l.noFim) },
  { nome: "admitido", titulo: "Admitido", dica: "Admitido dentro do mês", centro: true, largura: 100, render: (l) => marca(l.admitido) },
  { nome: "desligado", titulo: "Desligado", dica: "Desligado dentro do mês", centro: true, largura: 100, render: (l) => marca(l.desligado) },
];

const COLUNAS: ColunaLocal[] = [
  { nome: "numcad", tipo: "inteiro" },
  { nome: "nome", tipo: "texto" },
  { nome: "admissao", tipo: "data", utc: true },
  { nome: "desligamento", tipo: "data", utc: true },
  { nome: "causa", tipo: "texto" },
  { nome: "noInicio", tipo: "booleano" },
  { nome: "noFim", tipo: "booleano" },
  { nome: "admitido", tipo: "booleano" },
  { nome: "desligado", tipo: "booleano" },
];

const SEM_PESSOAS: Pessoa[] = [];

export function ModalDetalheTurnover({ celula, onClose }: { celula: CelulaDoTurnover; onClose: () => void }) {
  // `nomeLocal`, e não `local`: o filtro da tela vai na mesma query e já usa esse nome.
  const { dados: d, carregando, erro } = useRh<Detalhe>(`turnover/detalhe?mes=${celula.mes}&nomeLocal=${encodeURIComponent(celula.local)}`);
  const subtitulo = d ? `${d.rotulo} · ${fmtData(d.inicio)} a ${fmtData(d.fim)}` : undefined;

  return (
    <Modal open onClose={onClose} fecharPorFora={false} title={celula.local} subtitulo={subtitulo} className="max-w-7xl">
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {!d && carregando && <Skeleton className="h-64" />}
      {d && (
        <div className="space-y-3">
          <div className="rounded-md border border-border bg-surface-2 p-3 text-sm">
            <p className="font-medium text-foreground">{FORMULA_TURNOVER}</p>
            <dl className="mt-2 space-y-1">
              {passosDoTurnover(d).map((p) => (
                <div key={p.rotulo} className="flex flex-wrap gap-x-2">
                  <dt className="min-w-32 text-muted">{p.rotulo}</dt>
                  <dd className="tabular-nums text-foreground">= {p.conta}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-muted">
              No início: admitido antes de {fmtData(d.inicio)} e ainda no quadro nessa data. No fim: admitido até {fmtData(d.fim)} e ainda no quadro depois dela. Admissões e desligamentos:
              os que aconteceram entre essas duas datas. Vale o local atual do cadastro.
            </p>
          </div>
          <TabelaLocal<Pessoa>
            chave="rh.turnover.detalhe"
            defs={DEFS}
            colunas={COLUNAS}
            linhas={d.pessoas ?? SEM_PESSOAS}
            chaveLinha={(l) => `${l.numemp}:${l.tipcol}:${l.numcad}`}
            vazio="Ninguém neste local no mês."
            alturaMax="max-h-[45vh]"
          />
        </div>
      )}
    </Modal>
  );
}
