import { ReactNode, useState } from "react";
import { TabelaLocal } from "../colunas/TabelaLocal";
import type { ColunaLocal } from "../colunas/aplicarLocal";
import type { DefColuna } from "../colunas/useColunasConfiguraveis";
import { Modal } from "../ui/Modal";
import { Skeleton } from "../ui/Skeleton";
import { Aviso } from "./blocos";
import { fmtDec, fmtHoras, fmtInt, fmtMoedaCentavos, fmtPct } from "./formato";
import { RespostaBase, useRh } from "./useRh";

// GET /rh/<tela>/detalhe: os dados que deram origem a um indicador das telas de Pessoas, com o filtro da tela. A tela de origem não muda.
// Cada tela passa as tabelas dos seus tipos de linha (components/rh/origem/<tela>.ts), e a resposta diz qual deles veio; quem não vê o
// individual recebe as linhas agrupadas, sem nomes, e o modal usa as colunas fixas do agrupado.

/** Qual número foi clicado. `grupo` é o rótulo da barra ou da fatia, como a tela mostra. */
export interface PedidoDeOrigem {
  indicador: string;
  grupo?: string;
  mes?: string;
}

export interface GrupoSemNome {
  rotulo: string;
  qtd: number;
}

/** Como o número recalculado aparece (o backend diz). */
export type FormatoDoValor = "int" | "dec" | "anos" | "moeda" | "horas" | "pct" | "pct2" | "dias";

const FORMATOS: Record<FormatoDoValor, (v: number) => string> = {
  int: fmtInt,
  dec: (v) => fmtDec(v),
  anos: (v) => `${fmtDec(v)} anos`,
  moeda: fmtMoedaCentavos,
  horas: fmtHoras,
  pct: (v) => fmtPct(v),
  pct2: (v) => fmtPct(v, 2),
  dias: (v) => `${fmtDec(v)} dias`,
};

interface Origem extends RespostaBase {
  tipoLinha: string;
  formato: FormatoDoValor;
  titulo: string;
  subtitulo: string;
  valor: number | null;
  conta: { rotulo: string; conta: string }[];
  nota: string;
  linhas: unknown[] | null;
  agrupado: GrupoSemNome[] | null;
}

export interface TipoDeLinha<T> {
  /** Chave da arrumação das colunas (`rh.<tela>.origem...`). */
  chave: string;
  defs: DefColuna<T>[];
  colunas: ColunaLocal[];
  /** Listas de milhares de linhas (ponto, folha): paginadas no navegador. */
  paginar?: boolean;
}

/** A tabela de um tipo de linha, já com as colunas dela. */
export type TabelaDeOrigem = (linhas: unknown[]) => ReactNode;

const VAZIO = "Nenhum registro por trás deste número.";

export function tabelaDeOrigem<T>(t: TipoDeLinha<T>): TabelaDeOrigem {
  return (linhas) => (
    <TabelaLocal<T>
      key={t.chave}
      chave={t.chave}
      defs={t.defs}
      colunas={t.colunas}
      linhas={linhas as T[]}
      chaveLinha={(_, i) => String(i)}
      vazio={VAZIO}
      alturaMax="max-h-[45vh]"
      paginacao={t.paginar ? { inicial: 50 } : undefined}
    />
  );
}

const DEFS_AGRUPADO: DefColuna<GrupoSemNome>[] = [
  { nome: "rotulo", titulo: "Centro de custo", fixa: true, largura: 280, texto: (l) => l.rotulo, render: (l) => l.rotulo },
  { nome: "qtd", titulo: "Registros", direita: true, largura: 110, classe: "tabular-nums", resumos: ["soma"], render: (l) => fmtInt(l.qtd) },
];
const COLUNAS_AGRUPADO: ColunaLocal[] = [
  { nome: "rotulo", tipo: "texto" },
  { nome: "qtd", tipo: "inteiro" },
];
const SEM_LINHAS: never[] = [];

/** Rótulo de uma barra ou fatia que abre detalhe: "Demais (grupos com menos de 3)" junta grupos pequenos e não abre nada. */
export const grupoAbre = (rotulo: string) => !rotulo.startsWith("Demais (");

/** O estado do modal numa tela: o que foi clicado, as ações dos cliques e o fechamento. */
export function usePedidoDeOrigem() {
  const [pedido, setPedido] = useState<PedidoDeOrigem | null>(null);
  const abrir = (p: PedidoDeOrigem) => () => setPedido(p);
  /** Para barras e fatias: o rótulo clicado é o grupo; "Demais" não abre. */
  const porGrupo = (indicador: string) => (i: { rotulo: string }) => (grupoAbre(i.rotulo) ? abrir({ indicador, grupo: i.rotulo }) : undefined);
  return { pedido, abrir, porGrupo, fechar: () => setPedido(null) };
}

function endereco(tela: string, p: PedidoDeOrigem): string {
  const q = new URLSearchParams({ indicador: p.indicador });
  if (p.grupo != null) q.set("grupo", p.grupo);
  if (p.mes) q.set("mes", p.mes);
  return `${tela}/detalhe?${q.toString()}`;
}

export function ModalOrigemRh({ tela, pedido, tipos, onClose }: { tela: string; pedido: PedidoDeOrigem; tipos: Record<string, TabelaDeOrigem>; onClose: () => void }) {
  const { dados: d, carregando, erro } = useRh<Origem>(endereco(tela, pedido));
  // Enquanto não chega a resposta, o título é o do pedido: o modal não pisca sem nome.
  const titulo = d?.titulo ?? pedido.grupo ?? "Dados de origem";

  return (
    <Modal open onClose={onClose} fecharPorFora={false} title={titulo} subtitulo={d?.subtitulo} className="max-w-7xl">
      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {!d && carregando && <Skeleton className="h-64" />}
      {d && (
        <div className="space-y-3">
          <div className="rounded-md border border-border bg-surface-2 p-3 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-foreground">Como chegamos ao número</span>
              <span className="font-display text-lg font-bold tabular-nums text-foreground">{d.valor == null ? "—" : FORMATOS[d.formato](d.valor)}</span>
            </p>
            <dl className="mt-2 max-h-32 space-y-1 overflow-y-auto">
              {d.conta.map((p) => (
                <div key={p.rotulo} className="flex flex-wrap gap-x-2">
                  <dt className="min-w-40 text-muted">{p.rotulo}</dt>
                  <dd className="tabular-nums text-foreground">= {p.conta}</dd>
                </div>
              ))}
            </dl>
            {d.nota && <p className="mt-2 text-xs text-muted">{d.nota}</p>}
          </div>
          {d.agrupado ? (
            <>
              <Aviso tom="info">Sem nomes: os registros aparecem agrupados por centro de custo, e os grupos pequenos juntos em "Demais".</Aviso>
              <TabelaLocal<GrupoSemNome>
                chave={`rh.${tela}.origem.agrupado`}
                defs={DEFS_AGRUPADO}
                colunas={COLUNAS_AGRUPADO}
                linhas={d.agrupado}
                chaveLinha={(l) => l.rotulo}
                vazio="Nada para mostrar."
                alturaMax="max-h-[45vh]"
              />
            </>
          ) : (
            tipos[d.tipoLinha]?.(d.linhas ?? SEM_LINHAS)
          )}
        </div>
      )}
    </Modal>
  );
}
