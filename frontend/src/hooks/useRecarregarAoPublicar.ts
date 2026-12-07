import { useEffect, useRef } from "react";

// Janela do CaxHub Desktop fica dias aberta (o X só esconde na bandeja e o app sobe com o Windows), então
// continuava rodando o frontend de antes de cada deploy: em 07/12/2026, o "Parar" abria sem a nota salva porque
// a janela ainda lia um campo que o servidor já não mandava. Este hook confere de tempos em tempos se há versão
// nova publicada e recarrega a página quando a janela estiver ociosa.
//
// "Versão" = o `src` do script principal do build (`/assets/index-<hash>.js`), que muda a cada build. Compara o
// do documento carregado com o do `index.html` que o servidor serve agora.
//
// No `vite dev` o script é sempre `/src/main.tsx`, então nunca recarrega. O reload é o mesmo caminho já tolerado do
// F5: o `pagehide` agenda a parada e a página nova cancela ao consultar a sessão aberta (ver VigiaFimDeJornada).

const INTERVALO_CONFERIR_MS = 5 * 60_000;
// Se o servidor (ou um cache no meio) continuar servindo um index diferente do que carrega, não entra em laço.
const INTERVALO_MINIMO_ENTRE_RECARGAS_MS = 2 * 60_000;
const CHAVE_ULTIMA_RECARGA = "caxhub-ultima-recarga-versao";

const scriptPrincipal = (doc: Document) => doc.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null;

async function versaoPublicada(): Promise<string | null> {
  const resp = await fetch("/index.html", { cache: "no-store" });
  if (!resp.ok) return null;
  return scriptPrincipal(new DOMParser().parseFromString(await resp.text(), "text/html"));
}

function recarregouHaPouco(): boolean {
  try {
    const ultima = Number(sessionStorage.getItem(CHAVE_ULTIMA_RECARGA) ?? 0);
    return Date.now() - ultima < INTERVALO_MINIMO_ENTRE_RECARGAS_MS;
  } catch {
    return false;
  }
}

/** `ocioso` = nada em andamento na tela (modal aberto, ação em curso): só recarrega quando for true. */
export function useRecarregarAoPublicar(ocioso: boolean) {
  const versaoNova = useRef(false);
  const ociosoRef = useRef(ocioso);
  ociosoRef.current = ocioso;

  function recarregarSePuder() {
    if (!versaoNova.current || !ociosoRef.current || recarregouHaPouco()) return;
    try {
      sessionStorage.setItem(CHAVE_ULTIMA_RECARGA, String(Date.now()));
    } catch {
      // sem armazenamento: perde só a proteção contra laço
    }
    window.location.reload();
  }

  useEffect(() => {
    const carregada = scriptPrincipal(document);
    if (!carregada) return;
    let ativo = true;

    async function conferir() {
      try {
        const publicada = await versaoPublicada();
        if (!ativo || !publicada) return;
        versaoNova.current = publicada !== carregada;
        recarregarSePuder();
      } catch {
        // sem rede: confere de novo no próximo ciclo
      }
    }

    void conferir();
    const intervalo = setInterval(conferir, INTERVALO_CONFERIR_MS);
    const aoVoltar = () => {
      if (document.visibilityState === "visible") void conferir();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      ativo = false;
      clearInterval(intervalo);
      document.removeEventListener("visibilitychange", aoVoltar);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Havia versão nova mas a janela estava ocupada: recarrega assim que ela ficar livre.
  useEffect(() => {
    if (ocioso) recarregarSePuder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ocioso]);
}
