import axios from "axios";
import { useEffect, useState } from "react";
import type { Tone } from "../../components/ui/badges";

// Peças compartilhadas das telas do menu Treinamento (Certificações, Badges, Importar da Senior). Backend: routes/treinamento.ts.

export { classeFiltro, fmtData, fmtDataHora, mensagemDe, Selo } from "../projetos/descontos/comum";

/** Valor do filtro de bloco para as trilhas fora da matriz de badges (mesmo valor em backend/src/routes/treinamento.ts). */
export const SEM_BLOCO = "__sem_bloco__";

/** Chips de bloco da matriz de badges ("" = todos). `semBloco` acrescenta o chip das trilhas que não estão em nenhum badge. */
export function FiltroBlocos({ blocos, valor, onChange, semBloco = false }: { blocos: string[]; valor: string; onChange: (b: string) => void; semBloco?: boolean }) {
  if (blocos.length < 2 && !semBloco) return null;
  const opcoes = ["", ...blocos, ...(semBloco ? [SEM_BLOCO] : [])];
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      {opcoes.map((b) => (
        <button
          key={b || "todos"}
          type="button"
          onClick={() => onChange(b)}
          aria-pressed={valor === b}
          className={`rounded-full border px-3 py-1 text-sm transition ${valor === b ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted hover:bg-surface-2"}`}
        >
          {b === "" ? "Todos os blocos" : b === SEM_BLOCO ? "Sem bloco" : b}
        </button>
      ))}
    </div>
  );
}

export type SituacaoCertificacao = "vigente" | "vencendo" | "vencida" | "equivalencia" | "reprovada" | "nao_concluida";

/** Mesmos rótulos de SITUACAO_CERTIFICACAO_ROTULO (backend/src/domain/treinamento/relatorioSenior.ts). */
export const SITUACOES: { codigo: SituacaoCertificacao; rotulo: string; tone: Tone }[] = [
  { codigo: "vigente", rotulo: "Vigente", tone: "success" },
  { codigo: "vencendo", rotulo: "Vence em breve", tone: "warning" },
  { codigo: "vencida", rotulo: "Vencida", tone: "destructive" },
  { codigo: "equivalencia", rotulo: "Por equivalência", tone: "neutral" },
  { codigo: "reprovada", rotulo: "Reprovada", tone: "destructive" },
  { codigo: "nao_concluida", rotulo: "Não concluída", tone: "neutral" },
];

export const toneDaSituacao = (rotuloOuCodigo: string | null | undefined): Tone =>
  SITUACOES.find((s) => s.codigo === rotuloOuCodigo || s.rotulo === rotuloOuCodigo)?.tone ?? "neutral";

export interface OpcaoSimples {
  id: number;
  nome: string;
}

/** Lista simples de um GET (alunos, trilhas): vazia enquanto carrega ou se falhar (o filtro some, a tela segue). */
export function useLista<T>(url: string, recarga = 0): T[] {
  const [lista, setLista] = useState<T[]>([]);
  useEffect(() => {
    let vivo = true;
    axios
      .get<T[]>(url)
      .then((r) => vivo && setLista(r.data))
      .catch(() => vivo && setLista([]));
    return () => {
      vivo = false;
    };
  }, [url, recarga]);
  return lista;
}

/** Marca de quem é de categoria eSocial ignorada (Pessoas › Configurações) nos seletores de colaborador: aparece, mas marcado. */
export const marcaCategoriaIgnorada = (ignorado?: boolean) => (ignorado ? " · categoria ignorada" : "");

/** `acoes`: à direita da linha "Treinamento" (ex.: o botão de atualizar, como no Contas a Receber). */
export function Cabecalho({ titulo, children, acoes }: { titulo: string; children: React.ReactNode; acoes?: React.ReactNode }) {
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Treinamento</p>
        {acoes}
      </div>
      <div className="mb-4">
        <h1 className="font-display text-2xl font-bold text-foreground">{titulo}</h1>
        <p className="mt-1 text-sm text-muted">{children}</p>
      </div>
    </>
  );
}
