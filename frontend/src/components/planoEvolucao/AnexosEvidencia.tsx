import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { Chip } from "../eficiencia/comum";
import { useToast } from "../ui/Toast";
import { CategoriaAnexo, EstadoAnexosDto, dataBr, rotuloCategoriaAnexo } from "../../lib/planoEvolucao";
import { AvisoFechavel } from "../ui/AvisoFechavel";

// Evidências da apuração (regulamento 11.2): "requisito sem evidência é requisito não cumprido". O gestor anexa as 4 categorias; o consultor anexa o
// certificado e o case pelo Meu plano. Certificado e case trancam no corte de evidências (D+150): depois dele não se envia nem se exclui.

const botaoSecundario =
  "rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-foreground transition hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

const mensagemDe = (e: unknown, padrao: string) => (axios.isAxiosError(e) ? e.response?.data?.error ?? padrao : padrao);
const kb = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const ACEITA = ".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.ppt,.pptx,.xls,.xlsx";

interface Props {
  /** Endereço que lista e recebe os anexos (GET e POST). */
  urlLista: string;
  /** Endereço-base para excluir (DELETE `${urlExcluir}/${id}`). */
  urlExcluir: string;
  /** Categorias que aparecem nesta tela, na ordem. */
  categorias: CategoriaAnexo[];
  /** Quem está olhando: o consultor só exclui o que ele mesmo enviou. */
  quem: "gestor" | "consultor";
  /** Avisa a tela de fora (ex.: recarregar o detalhe da apuração para refrescar pendências). */
  onMudou?: () => void;
}

export function AnexosEvidencia({ urlLista, urlExcluir, categorias, quem, onMudou }: Props) {
  const { mostrar } = useToast();
  const [estado, setEstado] = useState<EstadoAnexosDto | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const entradas = useRef<Partial<Record<CategoriaAnexo, HTMLInputElement | null>>>({});

  const carregar = useCallback(async () => {
    try {
      const { data } = await axios.get<EstadoAnexosDto>(urlLista);
      setEstado(data);
      setErro(null);
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível carregar as evidências."));
    }
  }, [urlLista]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function enviar(categoria: CategoriaAnexo, arquivo: File | undefined) {
    if (!arquivo || ocupado) return;
    setOcupado(`enviar-${categoria}`);
    setErro(null);
    try {
      const corpo = new FormData();
      corpo.append("categoria", categoria);
      corpo.append("arquivo", arquivo);
      const { data } = await axios.post<EstadoAnexosDto>(urlLista, corpo);
      setEstado(data);
      mostrar("Evidência anexada.", "success");
      onMudou?.();
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível enviar o arquivo."));
    } finally {
      setOcupado(null);
      const entrada = entradas.current[categoria];
      if (entrada) entrada.value = "";
    }
  }

  async function baixar(id: number, nome: string) {
    try {
      const { data } = await axios.get<Blob>(`/api/plano-evolucao/anexos/${id}/download`, { responseType: "blob" });
      const href = URL.createObjectURL(data);
      const a = document.createElement("a");
      a.href = href;
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
    } catch {
      mostrar("Não foi possível baixar o arquivo.", "destructive");
    }
  }

  async function excluir(id: number, nome: string) {
    if (ocupado || !window.confirm(`Excluir "${nome}"?`)) return;
    setOcupado(`excluir-${id}`);
    setErro(null);
    try {
      const { data } = await axios.delete<EstadoAnexosDto>(`${urlExcluir}/${id}`);
      setEstado(data);
      mostrar("Evidência excluída.", "success");
      onMudou?.();
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível excluir."));
    } finally {
      setOcupado(null);
    }
  }

  if (!estado && !erro) return <p className="text-[12.5px] text-muted" role="status">Carregando evidências…</p>;

  return (
    <div className="space-y-2.5">
      {estado && (
        <p className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
          Prazo para certificado e case: <b className="text-foreground">{dataBr(estado.corteEvidencias)}</b> (D+150)
          {estado.apuracaoFechada ? <Chip tom="off">apuração fechada: travado</Chip> : estado.prazoEncerrado ? <Chip tom="warn">prazo encerrado para certificado e case</Chip> : <Chip tom="ok">dentro do prazo</Chip>}
        </p>
      )}
      {estado && estado.faltando.length > 0 && (
        <ul className="list-disc space-y-0.5 rounded-md border border-warning/40 bg-warning/10 py-2 pl-7 pr-3 text-[12.5px] text-foreground" role="status">
          {estado.faltando.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {estado &&
        categorias.map((cat) => {
          const arquivos = estado.anexos.filter((a) => a.categoria === cat);
          const pode = estado.categoriasPermitidas.includes(cat);
          return (
            <div key={cat} className="rounded-md border border-border px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-foreground">{rotuloCategoriaAnexo[cat]}</span>
                {pode && (
                  <>
                    <input ref={(el) => (entradas.current[cat] = el)} id={`anexo-${cat}`} type="file" accept={ACEITA} className="sr-only" onChange={(e) => void enviar(cat, e.target.files?.[0])} />
                    <label htmlFor={`anexo-${cat}`} className={`${botaoSecundario} cursor-pointer ${ocupado ? "pointer-events-none opacity-50" : ""}`}>
                      {ocupado === `enviar-${cat}` ? "Enviando…" : "Anexar arquivo"}
                    </label>
                  </>
                )}
              </div>
              {arquivos.length === 0 ? (
                <p className="mt-1 text-[12px] text-muted">Nenhum arquivo.</p>
              ) : (
                <ul className="mt-1.5 divide-y divide-border/60">
                  {arquivos.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-center gap-2 py-1 text-[12.5px]">
                      <button type="button" onClick={() => void baixar(a.id, a.nomeArquivo)} className="truncate text-left font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Baixar">
                        {a.nomeArquivo}
                      </button>
                      <span className="text-muted">{kb(a.tamanhoBytes)} · {dataBr(a.enviadoEm)}{a.enviadoPeloConsultor ? " · enviado pelo consultor" : ""}</span>
                      {pode && (quem === "gestor" || a.enviadoPeloConsultor) && (
                        <button type="button" onClick={() => void excluir(a.id, a.nomeArquivo)} disabled={ocupado != null} className="ml-auto rounded px-1.5 py-0.5 text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                          Excluir
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      {erro && <AvisoFechavel className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive" role="alert">{erro}</AvisoFechavel>}
    </div>
  );
}
