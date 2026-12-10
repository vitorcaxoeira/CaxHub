import axios from "axios";
import { useState } from "react";
import { Chip } from "../eficiencia/comum";
import { useToast } from "../ui/Toast";
import { AtendimentoAvaliavelDto, AvaliacaoFormularioDto, AvaliacoesClientesDto, EstadoAvaliacao, dataBr, rotuloEstadoAvaliacao } from "../../lib/planoEvolucao";
import type { Tom } from "../../lib/eficiencia";
import { AvisoFechavel } from "../ui/AvisoFechavel";

// Requisito 6.2: Avaliação de Clientes por FORMULÁRIO. O gestor gera um link por atendimento e o envia ele mesmo ao cliente (o CaxHub não envia
// e-mail). A média é a soma de todas as notas ÷ (5 × formulários respondidos); o comentário aberto não entra na conta e serve à devolutiva.

const botaoSecundario =
  "rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-foreground transition hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
const campo =
  "w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

const tomDoEstado: Record<EstadoAvaliacao, Tom> = { gerado: "warn", respondido: "ok", cancelado: "off", expirado: "off" };
const nf2 = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const mensagemDe = (e: unknown, padrao: string) => (axios.isAxiosError(e) ? e.response?.data?.error ?? padrao : padrao);

interface Props {
  cicloId: number;
  participanteId: number;
  dados: AvaliacoesClientesDto;
  /** Só enquanto a apuração é rascunho: depois de apurar, a lista é só leitura. */
  editavel: boolean;
  /** Recarrega o detalhe da apuração (sem descartar o que o gestor digitou nos outros campos). */
  onAlterou: () => void;
}

export function AvaliacoesClientes({ cicloId, participanteId, dados, editavel, onAlterou }: Props) {
  const { mostrar } = useToast();
  const base = `/api/plano-evolucao/apuracoes/${cicloId}/${participanteId}/avaliacoes-clientes`;
  const [aberto, setAberto] = useState(false);
  const [atendimentos, setAtendimentos] = useState<AtendimentoAvaliavelDto[] | null>(null);
  const [escolhido, setEscolhido] = useState("");
  const [descricao, setDescricao] = useState("");
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [linkNovo, setLinkNovo] = useState<{ url: string; atendimento: string } | null>(null);

  async function abrirGerador() {
    setAberto(true);
    setErro(null);
    if (atendimentos) return;
    try {
      const { data } = await axios.get<{ atendimentos: AtendimentoAvaliavelDto[] }>(base);
      setAtendimentos(data.atendimentos);
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível carregar os atendimentos do consultor."));
    }
  }

  async function gerar() {
    const [codemp, codpro] = escolhido.split("/").map(Number);
    if (!codemp || !codpro || ocupado) return;
    setOcupado("gerar");
    setErro(null);
    try {
      const { data } = await axios.post<{ token: string; caminho: string; formulario: AvaliacaoFormularioDto }>(base, { codemp, codpro, descricao: descricao.trim() || undefined });
      setLinkNovo({ url: `${window.location.origin}${data.caminho}`, atendimento: data.formulario.cliente ?? `Proposta ${codpro}` });
      setEscolhido("");
      setDescricao("");
      onAlterou();
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível gerar o link."));
    } finally {
      setOcupado(null);
    }
  }

  async function copiar(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      mostrar("Link copiado. Envie ao cliente.", "success");
    } catch {
      mostrar("Não foi possível copiar: selecione o link e copie à mão.", "warning");
    }
  }

  async function cancelar(f: AvaliacaoFormularioDto) {
    if (ocupado) return;
    setOcupado(`cancelar-${f.id}`);
    setErro(null);
    try {
      await axios.post(`/api/plano-evolucao/avaliacoes-clientes/${f.id}/cancelar`);
      mostrar("Link cancelado.", "success");
      onAlterou();
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível cancelar."));
      onAlterou();
    } finally {
      setOcupado(null);
    }
  }

  const { resumo, formularios } = dados;
  const amostraOk = resumo.respostas >= 3;

  return (
    <div className="space-y-2.5">
      <p className="text-[12.5px] text-foreground" aria-live="polite">
        {resumo.respostas === 0 ? "Nenhuma avaliação respondida." : <>
          <b>{resumo.respostas}</b> respondida{resumo.respostas === 1 ? "" : "s"}
          {amostraOk && resumo.media != null ? <> · média de todas as notas <b className="font-mono tabular-nums">{nf2.format(resumo.media)}</b> (meta 8,00)</> : " · menos de 3: o requisito é considerado cumprido"}
        </>}
        {resumo.abertos > 0 && <span className="ml-2 text-warning">· {resumo.abertos} aguardando o cliente: espere a resposta ou cancele o link para apurar</span>}
      </p>

      {formularios.length > 0 && (
        <ul className="divide-y divide-border/60 rounded-md border border-border">
          {formularios.map((f) => (
            <li key={f.id} className="space-y-1 px-3 py-2 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{f.cliente ?? `Proposta ${f.codpro}`}</span>
                <span className="text-muted">proposta {f.codpro}{f.atendimento ? ` · ${f.atendimento}` : ""}</span>
                <Chip tom={tomDoEstado[f.estado]}>{rotuloEstadoAvaliacao[f.estado]}</Chip>
                <span className="ml-auto flex items-center gap-2 text-[12px] text-muted">
                  {f.estado === "gerado" ? `vale até ${dataBr(f.expiraEm)}` : f.respondidoEm ? `respondido em ${dataBr(f.respondidoEm)}` : null}
                  {editavel && f.estado === "gerado" && (
                    <button type="button" onClick={() => void cancelar(f)} disabled={ocupado != null} className="rounded px-1.5 py-0.5 text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                      Cancelar link
                    </button>
                  )}
                </span>
              </div>
              {f.notas && (
                <p className="text-[12.5px] text-muted">
                  Notas: <span className="font-mono tabular-nums text-foreground">{f.notas.join(" · ")}</span>
                  {f.comentario ? <span className="mt-0.5 block text-foreground">&ldquo;{f.comentario}&rdquo; <span className="text-muted">(não entra na média; use na devolutiva)</span></span> : null}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {linkNovo && (
        <div className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2" role="status">
          <p className="text-[12.5px] font-medium text-foreground">Link de {linkNovo.atendimento}: copie e envie ao cliente. Ele só aparece agora; se perder, cancele e gere outro.</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <input readOnly value={linkNovo.url} onFocus={(e) => e.currentTarget.select()} aria-label="Link da avaliação" className={`${campo} min-w-0 flex-1 font-mono text-[12px]`} />
            <button type="button" onClick={() => void copiar(linkNovo.url)} className={botaoSecundario}>Copiar link</button>
          </div>
        </div>
      )}

      {erro && <AvisoFechavel className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive" role="alert">{erro}</AvisoFechavel>}

      {editavel && !aberto && (
        <button type="button" onClick={() => void abrirGerador()} className={botaoSecundario}>Gerar link de avaliação</button>
      )}
      {editavel && aberto && (
        <div className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label htmlFor="av-atendimento" className="text-[12px] text-muted">Atendimento a avaliar</label>
            <select id="av-atendimento" value={escolhido} onChange={(e) => setEscolhido(e.target.value)} className={campo} disabled={!atendimentos}>
              <option value="">{atendimentos ? (atendimentos.length === 0 ? "O consultor não tem proposta alocada" : "Escolha a proposta") : "Carregando…"}</option>
              {atendimentos?.map((a) => (
                <option key={`${a.codemp}/${a.codpro}`} value={`${a.codemp}/${a.codpro}`}>
                  {a.cliente ?? "Cliente"} · proposta {a.codpro}{a.descricao ? ` · ${a.descricao}` : ""}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="av-descricao" className="text-[12px] text-muted">Texto mostrado ao cliente (opcional)</label>
            <input id="av-descricao" value={descricao} onChange={(e) => setDescricao(e.target.value)} maxLength={160} placeholder="ex.: Implantação do módulo Financeiro" className={campo} />
          </div>
          <button type="button" onClick={() => void gerar()} disabled={!escolhido || ocupado != null} className={botaoSecundario}>
            {ocupado === "gerar" ? "Gerando…" : "Gerar link"}
          </button>
        </div>
      )}
    </div>
  );
}
