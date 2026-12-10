import type { Tone } from "../../components/ui/badges";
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

function Progresso({ valor }: { valor: number | null }) {
  const v = Math.max(0, Math.min(100, valor ?? 0));
  return (
    <div className="flex items-center gap-2" title={`${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% na Senior X`}>
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full rounded-full bg-primary" style={{ width: `${v}%` }} />
      </div>
      <span className="w-10 text-right font-mono text-[11px] tabular-nums text-muted">{valor == null ? "—" : `${Math.round(v)}%`}</span>
    </div>
  );
}

function Prazo({ prazo, situacao }: { prazo: string | null; situacao: PrazoSituacao }) {
  if (!prazo) return <span className="text-muted">sem prazo</span>;
  return <span className={situacao === "atrasada" ? "font-medium text-destructive" : "text-muted"}>{situacao === "atrasada" ? `atrasada (${fmtData(prazo)})` : fmtData(prazo)}</span>;
}

/** Um objetivo do PDI com as ações. `acaoExtra` desenha o botão (Iniciar) na linha da ação, quando a tela tiver um. */
export function CartaoObjetivo({ o, acaoExtra, destaque }: { o: ObjetivoPdi; acaoExtra?: (a: AcaoPdi) => React.ReactNode; destaque?: string | null }) {
  return (
    <section className="rounded-lg border border-border bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{o.descricao}</h3>
          <p className="mt-0.5 text-[12px] text-muted">
            Prazo <Prazo prazo={o.prazo} situacao={o.prazoSituacao} />
            {o.criadoPorNome && <> · criado por {o.criadoPorNome}</>}
            {o.competencia && <> · {o.competencia}</>}
          </p>
          {o.criterioSucesso && <p className="mt-1 text-[12px] text-muted">Critério de sucesso: {o.criterioSucesso}</p>}
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-sm tabular-nums text-foreground" title="Horas de estudo registradas no CaxHub">
            {fmtHorasDec(o.horas)}
          </span>
          <Progresso valor={o.percentual} />
          <Selo texto={o.situacaoRotulo} tone={TONE[o.situacao] ?? "neutral"} />
        </div>
      </header>
      {o.acoes.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">Sem ações cadastradas na Senior X.</p>
      ) : (
        <ul className="divide-y divide-border">
          {o.acoes.map((a) => (
            <li key={a.id} className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 ${destaque === a.id ? "bg-primary/5" : ""}`}>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-foreground">{a.descricao}</p>
                <p className="text-[11px] text-muted">
                  <Prazo prazo={a.prazo} situacao={a.prazoSituacao} />
                  {a.sessoes > 0 && (
                    <>
                      {" "}
                      · {a.sessoes} {a.sessoes === 1 ? "sessão" : "sessões"}, a 1ª em {fmtDataHora(a.primeiraSessao ?? "")}
                    </>
                  )}
                </p>
              </div>
              <span className="w-16 text-right font-mono text-sm tabular-nums text-foreground" title="Horas de estudo registradas no CaxHub">
                {fmtHorasDec(a.horas)}
              </span>
              <Progresso valor={a.percentual} />
              <span className="w-28">
                <Selo texto={a.situacaoRotulo} tone={TONE[a.situacao] ?? "neutral"} />
              </span>
              {acaoExtra && <span className="w-24 text-right">{acaoExtra(a)}</span>}
            </li>
          ))}
        </ul>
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
