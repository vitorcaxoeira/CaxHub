import { FormEvent, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AvisoFechavel } from "../components/ui/AvisoFechavel";

// Página PÚBLICA (sem login, fora do AppShell): o cliente do atendimento responde a Avaliação de Clientes do Plano de Evolução (item 6.2.1) por um
// link com token que o gestor envia. Usa fetch, e não axios, de propósito: passa fora dos interceptors de sessão (nenhum token de login é
// enviado a esta rota, e um 401/410 aqui nunca derruba nem redireciona ninguém). Visual neutro: o cliente não precisa ver a marca do sistema interno.

interface Pergunta {
  numero: number;
  dimensao: string;
  texto: string;
}
interface Formulario {
  consultor: string | null;
  cliente: string | null;
  atendimento: string | null;
  valeAte: string;
  perguntas: Pergunta[];
  perguntaAberta: string;
}
type Estado = { tipo: "carregando" } | { tipo: "pronto"; f: Formulario } | { tipo: "aviso"; titulo: string; texto: string } | { tipo: "enviado" };

const API = "/api/publico/avaliacao-cliente";
const ESCALA = Array.from({ length: 11 }, (_, i) => i);

export function AvaliacaoCliente() {
  const { token = "" } = useParams();
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [notas, setNotas] = useState<Record<number, number>>({});
  const [comentario, setComentario] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Avaliação do atendimento";
    // Página de link privado: nenhum buscador deve indexar nem guardar.
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    let cancelado = false;
    fetch(`${API}/${encodeURIComponent(token)}`, { headers: { Accept: "application/json" }, credentials: "omit" })
      .then(async (r) => {
        const corpo = await r.json().catch(() => ({}));
        if (cancelado) return;
        if (r.ok) setEstado({ tipo: "pronto", f: corpo as Formulario });
        else if (r.status === 410) setEstado({ tipo: "aviso", titulo: corpo.estado === "respondido" ? "Avaliação já respondida" : "Link indisponível", texto: corpo.error ?? "Este link não está mais disponível." });
        else if (r.status === 429) setEstado({ tipo: "aviso", titulo: "Muitas tentativas", texto: corpo.error ?? "Aguarde alguns minutos e tente de novo." });
        else setEstado({ tipo: "aviso", titulo: "Link não encontrado", texto: "Confira se o endereço está completo ou peça um novo link à Soeltech." });
      })
      .catch(() => !cancelado && setEstado({ tipo: "aviso", titulo: "Sem conexão", texto: "Não foi possível abrir a avaliação agora. Tente de novo em instantes." }));
    return () => {
      cancelado = true;
    };
  }, [token]);

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (estado.tipo !== "pronto" || enviando) return;
    setEnviando(true);
    setErro(null);
    try {
      const r = await fetch(`${API}/${encodeURIComponent(token)}`, {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ nota1: notas[1], nota2: notas[2], nota3: notas[3], nota4: notas[4], nota5: notas[5], comentario: comentario.trim() || undefined }),
      });
      const corpo = await r.json().catch(() => ({}));
      if (r.ok) setEstado({ tipo: "enviado" });
      else if (r.status === 410) setEstado({ tipo: "aviso", titulo: "Avaliação já respondida", texto: corpo.error ?? "Este link não está mais disponível." });
      else setErro(corpo.error ?? "Não foi possível enviar. Tente de novo.");
    } catch {
      setErro("Sem conexão. Tente de novo em instantes.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="flex min-h-screen justify-center bg-background px-4 py-6 sm:py-10">
      <div className="w-full max-w-2xl">
        <p className="mb-3 text-center font-mono text-[11px] uppercase tracking-[0.18em] text-muted">Soeltech · Avaliação do atendimento</p>
        <div className="rounded-lg border border-border bg-surface p-5 shadow-lg sm:p-8">
          {estado.tipo === "carregando" && <p className="text-sm text-muted" role="status">Abrindo a avaliação…</p>}

          {estado.tipo === "aviso" && (
            <div role="alert">
              <h1 className="font-display text-xl font-bold text-foreground">{estado.titulo}</h1>
              <p className="mt-2 text-sm text-muted">{estado.texto}</p>
            </div>
          )}

          {estado.tipo === "enviado" && (
            <div role="status">
              <h1 className="font-display text-xl font-bold text-foreground">Obrigado pela sua avaliação!</h1>
              <p className="mt-2 text-sm text-muted">Sua resposta foi registrada. Você já pode fechar esta página.</p>
            </div>
          )}

          {estado.tipo === "pronto" && (
            <form onSubmit={enviar} className="space-y-6" noValidate>
              <header>
                <h1 className="font-display text-xl font-bold text-foreground sm:text-2xl">Como foi o atendimento?</h1>
                <p className="mt-2 text-sm text-muted">
                  {estado.f.consultor ? <>Consultor(a): <b className="text-foreground">{estado.f.consultor}</b></> : null}
                  {estado.f.cliente ? <> · {estado.f.cliente}</> : null}
                  {estado.f.atendimento ? <><br />{estado.f.atendimento}</> : null}
                </p>
                <p className="mt-3 text-[13px] text-muted">
                  Dê uma nota de <b className="text-foreground">0 a 10</b> a cada pergunta, onde <b className="text-foreground">0</b> significa muito abaixo do esperado e <b className="text-foreground">10</b> significa que
                  superou o esperado. As perguntas são sobre o consultor, não sobre a Soeltech.
                </p>
              </header>

              {estado.f.perguntas.map((p) => (
                <fieldset key={p.numero} className="space-y-2">
                  <legend className="text-sm font-medium text-foreground">
                    <span className="mr-1.5 font-mono text-[12px] text-muted">{p.numero}/5 · {p.dimensao}</span>
                    <span className="mt-0.5 block">{p.texto}</span>
                  </legend>
                  <div role="radiogroup" aria-label={`Nota da pergunta ${p.numero}`} className="flex flex-wrap gap-1.5">
                    {ESCALA.map((n) => {
                      const marcada = notas[p.numero] === n;
                      return (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={marcada}
                          onClick={() => setNotas((atual) => ({ ...atual, [p.numero]: n }))}
                          className={`h-10 w-10 rounded-md border text-sm font-medium tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            marcada ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-foreground hover:border-primary hover:text-primary"
                          }`}
                        >
                          {n}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              ))}

              <div>
                <label htmlFor="av-comentario" className="mb-1.5 block text-sm font-medium text-foreground">
                  {estado.f.perguntaAberta} <span className="font-normal text-muted">(opcional)</span>
                </label>
                <textarea
                  id="av-comentario"
                  value={comentario}
                  onChange={(e) => setComentario(e.target.value)}
                  maxLength={1000}
                  rows={4}
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              {erro && <AvisoFechavel className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{erro}</AvisoFechavel>}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={enviando || Object.keys(notas).length < 5}
                  className="rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                >
                  {enviando ? "Enviando…" : "Enviar avaliação"}
                </button>
                {Object.keys(notas).length < 5 && <span className="text-[12.5px] text-muted">Responda as 5 perguntas para enviar.</span>}
              </div>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
