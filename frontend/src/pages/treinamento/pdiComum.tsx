import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { Tone } from "../../components/ui/badges";
import { cn } from "../../lib/cn";
import { fmtData, fmtDataHora, Selo } from "./comum";

// Peças do PDI compartilhadas por Meu PDI e PDIs da equipe. Backend: routes/treinamentoPdi.ts (dados em domain/treinamento/pdiDados.ts).

export type PrazoSituacao = "concluida" | "cancelada" | "atrasada" | "no_prazo" | "sem_prazo";

export interface AcaoPdi {
  id: string;
  descricao: string;
  prazo: string | null;
  situacao: string;
  situacaoRotulo: string;
  prazoSituacao: PrazoSituacao;
  percentual: number | null;
  atualizadoEmSenior: string | null;
  horas: number;
  sessoes: number;
  primeiraSessao: string | null;
  ultimaSessao: string | null;
}

export interface ObjetivoPdi {
  id: string;
  descricao: string;
  criterioSucesso: string | null;
  competencia: string | null;
  prazo: string | null;
  situacao: string;
  situacaoRotulo: string;
  prazoSituacao: PrazoSituacao;
  percentual: number | null;
  criadoPorNome: string | null;
  horas: number;
  acoes: AcaoPdi[];
}

export interface SessaoPdi {
  id: number;
  acaoId: string;
  acao: string;
  objetivo: string;
  inicio: string;
  fim: string | null;
  horas: number | null;
  motivoParada: string | null;
  observacao: string | null;
  ajustada: boolean;
}

export const ABERTA = (s: string) => s === "NOT_STARTED" || s === "IN_PROGRESS";

const TONE: Record<string, Tone> = { DONE: "success", IN_PROGRESS: "warning", NOT_STARTED: "neutral", CANCELLED: "neutral" };

export const fmtHorasDec = (h: number | null | undefined) => {
  if (h == null) return "—";
  const min = Math.round(h * 60);
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
};

export const MOTIVO_PARADA: Record<string, string> = {
  manual: "Parada pela pessoa",
  pagina_fechada: "Página fechada",
  fim_do_dia: "Virada do dia",
  ajuste: "Ajustada",
};

/** Barra de andamento (% da Senior X), ocupando a largura da coluna. `grande` para o objetivo; a ação usa a fina. */
function Progresso({ valor, grande = false }: { valor: number | null; grande?: boolean }) {
  const v = Math.max(0, Math.min(100, valor ?? 0));
  return (
    <div className="flex w-full items-center gap-2" title={`${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% na Senior X`}>
      <div className={cn("flex-1 overflow-hidden rounded-full", grande ? "h-2 bg-border" : "h-1.5 bg-surface-2")}>
        <div className={cn("h-full rounded-full", v >= 100 ? "bg-success" : "bg-primary")} style={{ width: `${v}%` }} />
      </div>
      <span className={cn("w-10 text-right font-mono tabular-nums", grande ? "text-sm font-semibold text-foreground" : "text-[11px] text-muted")}>
        {valor == null ? "—" : `${Math.round(v)}%`}
      </span>
    </div>
  );
}

function Prazo({ prazo, situacao }: { prazo: string | null; situacao: PrazoSituacao }) {
  if (!prazo) return <span className="text-muted">sem prazo</span>;
  return <span className={situacao === "atrasada" ? "font-medium text-destructive" : "text-muted"}>{situacao === "atrasada" ? `atrasada (${fmtData(prazo)})` : fmtData(prazo)}</span>;
}

// A descrição da ação vem da Senior com quebras de linha (tipo, link do curso, texto): mantém as linhas e transforma só http(s):// em link.
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
function TextoComLinks({ texto }: { texto: string }) {
  const partes = texto.split(URL_RE);
  return (
    <>
      {partes.map((p, i) =>
        i % 2 === 1 ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        )
      )}
    </>
  );
}

/** Faixa à esquerda do objetivo, na cor do selo da situação (em andamento = laranja, concluído = verde, não iniciado/cancelado = cinza). */
const FAIXA: Record<string, string> = { IN_PROGRESS: "bg-warning", NOT_STARTED: "bg-muted/40", DONE: "bg-success", CANCELLED: "bg-muted/40" };

/** A Senior manda a descrição com linhas em branco entre tipo, link e texto: fica uma linha por item. */
const semLinhasVazias = (t: string) =>
  t
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");

/** Colunas do cartão (objetivo e ações): conteúdo | Estudo | Andamento | Situação (+ botão na ação). */
const GRADE = "md:grid-cols-[minmax(0,1fr)_96px_minmax(180px,260px)_150px]";

const rotuloSecao = "font-mono text-[10px] font-medium uppercase tracking-widest text-muted";

/**
 * Um objetivo do PDI, recolhível como na Senior X: o cabeçalho (destacado) abre e fecha as ações de desenvolvimento. A tela pode controlar o
 * estado (`aberto` + `onAlternar`); sem isso ele começa fechado. `acaoExtra` desenha o botão (Iniciar/Parar) na linha da ação.
 */
export function CartaoObjetivo({
  o,
  acaoExtra,
  destaque,
  aberto: abertoControlado,
  onAlternar,
}: {
  o: ObjetivoPdi;
  acaoExtra?: (a: AcaoPdi) => React.ReactNode;
  destaque?: string | null;
  aberto?: boolean;
  onAlternar?: () => void;
}) {
  const [abertoInterno, setAbertoInterno] = useState(false);
  const aberto = abertoControlado ?? abertoInterno;
  const alternar = onAlternar ?? (() => setAbertoInterno((v) => !v));
  const acoesAbertas = o.acoes.filter((a) => ABERTA(a.situacao)).length;
  const estudando = destaque != null && o.acoes.some((a) => a.id === destaque);
  return (
    <section className={cn("relative overflow-hidden rounded-lg border bg-surface pl-1 shadow-sm", estudando ? "border-primary/50" : "border-border")}>
      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", FAIXA[o.situacao] ?? "bg-muted/40")} />
      {/* Cabeçalho e ações usam a MESMA grade (GRADE), com o mesmo recuo lateral: Estudo, Andamento e Situação ficam na mesma coluna nas duas partes. */}
      <button
        type="button"
        onClick={alternar}
        aria-expanded={aberto}
        title={aberto ? "Recolher as ações" : "Ver as ações de desenvolvimento"}
        className={cn(
          "grid w-full grid-cols-1 items-center gap-x-6 gap-y-3 px-4 py-4 text-left transition hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          GRADE,
          aberto && "border-b border-border bg-surface-2"
        )}
      >
        <div className="flex min-w-0 items-start gap-3">
          <ChevronDown className={cn("mt-0.5 h-5 w-5 shrink-0 text-muted transition-transform motion-reduce:transition-none", !aberto && "-rotate-90")} aria-hidden />
          <div className="min-w-0">
            <h3 className="text-base font-semibold leading-snug text-foreground">{o.descricao}</h3>
            <p className="mt-1 text-[12.5px] text-muted">
              Prazo <Prazo prazo={o.prazo} situacao={o.prazoSituacao} />
              {o.criadoPorNome && <> · criado por {o.criadoPorNome}</>}
              {o.competencia && <> · {o.competencia}</>}
              {" · "}
              {o.acoes.length} {o.acoes.length === 1 ? "ação" : "ações"}
              {acoesAbertas > 0 && acoesAbertas !== o.acoes.length && <>, {acoesAbertas} em aberto</>}
              {estudando && <span className="font-medium text-primary"> · estudando agora</span>}
            </p>
          </div>
        </div>
        <div className="md:text-right" title="Horas de estudo registradas no CaxHub">
          <p className={rotuloSecao}>Estudo</p>
          <p className="font-mono text-sm font-semibold tabular-nums text-foreground">{fmtHorasDec(o.horas)}</p>
        </div>
        <div>
          <p className={rotuloSecao}>Andamento</p>
          <Progresso valor={o.percentual} grande />
        </div>
        <div className="flex md:justify-end">
          <Selo texto={o.situacaoRotulo} tone={TONE[o.situacao] ?? "neutral"} />
        </div>
      </button>

      {aberto && (
        <div className="pb-2">
          {o.criterioSucesso && (
            <div className="px-4 pt-3 md:pl-12">
              <p className={rotuloSecao}>Critério de sucesso</p>
              <p className="mt-0.5 whitespace-pre-line text-sm text-foreground">{o.criterioSucesso}</p>
            </div>
          )}
          {o.acoes.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted md:pl-12">Sem ações cadastradas na Senior X.</p>
          ) : (
            <>
              <div className={cn("hidden gap-x-6 border-b border-border px-4 pb-2 pt-3 md:grid", GRADE, rotuloSecao)}>
                <span className="md:pl-8">Ações de desenvolvimento</span>
                <span className="text-right">Estudo</span>
                <span>Andamento</span>
                <span className="text-right">Situação</span>
              </div>
              <ul className="divide-y divide-border">
                {o.acoes.map((a) => (
                  <li key={a.id} className={cn("grid grid-cols-1 items-center gap-x-6 gap-y-2 px-4 py-3", GRADE, destaque === a.id && "bg-primary/5")}>
                    <div className="min-w-0 md:pl-8">
                      <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">
                        <TextoComLinks texto={semLinhasVazias(a.descricao)} />
                      </p>
                      <p className="mt-1 text-[11.5px] text-muted">
                        Prazo <Prazo prazo={a.prazo} situacao={a.prazoSituacao} />
                        {a.sessoes > 0 && (
                          <>
                            {" "}
                            · {a.sessoes} {a.sessoes === 1 ? "sessão" : "sessões"}, a 1ª em {fmtDataHora(a.primeiraSessao ?? "")}
                          </>
                        )}
                        {destaque === a.id && <span className="font-medium text-primary"> · estudando agora</span>}
                      </p>
                    </div>
                    <span className="font-mono text-sm tabular-nums text-foreground md:text-right" title="Horas de estudo registradas no CaxHub">
                      {fmtHorasDec(a.horas)}
                    </span>
                    <Progresso valor={a.percentual} />
                    {/* Situação em cima do botão (Iniciar/Parar), na mesma coluna da situação do objetivo. */}
                    <div className="flex flex-col items-start gap-2 md:items-end">
                      <Selo texto={a.situacaoRotulo} tone={TONE[a.situacao] ?? "neutral"} />
                      {acaoExtra?.(a)}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Tabela de sessões de estudo; `acoes` desenha botões por linha (ajustar/excluir, na visão do gestor). */
export function TabelaSessoes({ sessoes, acoes, vazio }: { sessoes: SessaoPdi[]; acoes?: (s: SessaoPdi) => React.ReactNode; vazio: string }) {
  if (sessoes.length === 0) return <p className="text-sm text-muted">{vazio}</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-surface-2 text-left text-[11px] uppercase tracking-wide text-muted">
            <th className="px-3 py-2 font-medium">Início</th>
            <th className="px-3 py-2 font-medium">Fim</th>
            <th className="px-3 py-2 text-right font-medium">Horas</th>
            <th className="px-3 py-2 font-medium">Ação</th>
            <th className="px-3 py-2 font-medium">Como terminou</th>
            {acoes && <th className="px-3 py-2" />}
          </tr>
        </thead>
        <tbody>
          {sessoes.map((s) => (
            <tr key={s.id} className="border-t border-border align-top">
              <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">{fmtDataHora(s.inicio)}</td>
              <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">{s.fim ? fmtDataHora(s.fim) : <span className="text-primary">em andamento</span>}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtHorasDec(s.horas)}</td>
              <td className="px-3 py-2">
                <div className="text-foreground">{s.acao}</div>
                <div className="text-[11px] text-muted">{s.objetivo}</div>
                {s.observacao && <div className="text-[11px] text-muted">“{s.observacao}”</div>}
              </td>
              <td className="px-3 py-2 text-muted">
                {s.motivoParada ? MOTIVO_PARADA[s.motivoParada] ?? s.motivoParada : "—"}
                {s.ajustada && s.motivoParada !== "ajuste" && <div className="text-[11px] text-warning">ajustada pelo gestor</div>}
              </td>
              {acoes && <td className="whitespace-nowrap px-3 py-2 text-right">{acoes(s)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
