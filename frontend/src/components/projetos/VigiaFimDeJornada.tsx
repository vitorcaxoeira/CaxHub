import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { erroDeDescricao, textoInicialDaDescricao } from "../../lib/descricao-apontamento";
import { CampoDescricaoApontamento } from "./CampoDescricaoApontamento";

// Vive dentro do AppShell, então acompanha o consultor em QUALQUER tela — o fim do
// expediente raramente pega a pessoa justamente no quadro de atividades.
//
// Ao bater o fim da jornada, a sessão em execução não é mais encerrada direto: o consultor
// é perguntado se ainda está trabalhando e escolhe por quanto tempo continuar. Sem resposta
// dentro da tolerância, aí sim ela é encerrada — e registrada NO FIM DO EXPEDIENTE, não no
// momento da desistência (o recorte é do servidor, ver domain/limiteSessao.ts).
//
// Só o teto de horas continua encerrando na hora, sem pergunta: ali não há o que responder,
// as horas acabaram, e liberar mais é autorização do gestor.
//
// Com a execução simultânea liberada (Meta diária) pode haver mais de uma sessão aberta. O vigia guarda todas e trata UMA por vez
// (`sessao`): a de teto vencido primeiro, depois a de limite vencido mais antigo; as demais esperam a vez, e o fechar da página
// agenda a parada de cada uma.

interface SessaoVigiada {
  atividadeId: number;
  codpro: number;
  inicio: string;
  limite: string | null;
  motivo: "teto_atingido" | "fora_do_expediente" | null;
  prazoResposta: string | null;
  prorrogavel: boolean;
  /** A sessão nasceu fora do expediente — muda o texto: nada "terminou", ela começou fora. */
  iniciouForaDoExpediente: boolean;
  opcoesProrrogacao: number[];
  /** No "O que foi feito?": o campo abre com a nota salva, ou vazio (proposta interna: com a descrição da atividade). */
  descricaoAtividade: string | null;
  itemDescricao: string | null;
  interna: boolean;
  nota: string | null;
}

const INTERVALO_CONSULTA_MS = 30_000;

// O vigia mora no AppShell e a lista de atividades mora numa rota — não há estado
// compartilhado entre eles. Sem este aviso, prorrogar atualizava só o vigia: o card
// continuava com o `sessaoLimite` antigo e o cronômetro seguia congelado no limite
// vencido, mesmo depois do consultor confirmar que ia trabalhar mais 15 minutos.
export const EVENTO_SESSAO_ALTERADA = "caxhub:sessao-alterada";

// Disparado quando o vigia abre o alerta de fim de expediente ou o teto de horas estoura. Quem
// quiser reagir (a janela flutuante do CaxHub Desktop manda uma notificação nativa e traz a
// janela pra frente) ouve isto; o vigia em si não muda de comportamento por causa dele.
export const EVENTO_VIGIA_ALERTA = "caxhub:vigia-alerta";
export interface DetalheVigiaAlerta {
  codpro: number;
  motivo: "fim_de_expediente" | "teto_atingido";
  iniciouForaDoExpediente: boolean;
}

export function avisarSessaoAlterada() {
  window.dispatchEvent(new CustomEvent(EVENTO_SESSAO_ALTERADA));
}

function formatarContagem(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function VigiaFimDeJornada() {
  const [sessoes, setSessoes] = useState<SessaoVigiada[]>([]);
  const [minutos, setMinutos] = useState(15);
  const [enviando, setEnviando] = useState(false);
  // Passo 2 do alerta: quem clica "Encerrar agora" descreve o que fez, igual ao Parar
  // normal. O encerramento por silencio nao passa por aqui -- nao ha quem digite.
  const [descrevendo, setDescrevendo] = useState(false);
  const [observacao, setObservacao] = useState("");
  const [agora, setAgora] = useState(() => Date.now());
  const toast = useToast();
  // Evita disparar o encerramento duas vezes pra mesma sessão enquanto a consulta seguinte
  // não volta. A chave inclui o início, pra uma sessão NOVA poder ser encerrada depois.
  const encerrando = useRef<string | null>(null);

  // Espelha `sessoes` a cada render pro listener de `pagehide` (registrado uma vez só, ver
  // abaixo) sempre ler as sessões ATUAIS no instante do fechamento — sem isto, o listener
  // fecharia sobre as sessões de quando a página abriu, mesma classe de bug do commit
  // 6464c34 desta semana (closure obsoleta presa num efeito com `[]` de dependência).
  const sessoesRef = useRef<SessaoVigiada[]>([]);
  sessoesRef.current = sessoes;

  // O navegador não distingue "fechei a aba" de "dei F5" — os dois disparam `pagehide`.
  // Por isso isto NÃO para a atividade: só avisa o servidor "posso estar fechando"
  // (POST /:id/agendar-parada). Se ALGUMA página do app voltar a perguntar pela sessão dentro
  // de 90s (o polling normal deste mesmo componente, ver `consultar` abaixo, ou o disparo
  // imediato em `pageshow`/`visibilitychange` mais abaixo), o servidor cancela sozinho — é
  // isso que tolera o F5, o Voltar e uma segunda aba aberta. Se ninguém voltar, quem fecha
  // de fato é sync/pararSessoesAoFecharPagina.ts, no backend.
  //
  // O corpo (persisted/visibilityState/rota) é só EVIDÊNCIA: vai pro metadata do evento de
  // parada, pra dar pra provar depois o que disparou o `pagehide` (fechar, F5, navegar...).
  //
  // `pagehide` e não `beforeunload`: não dispara em navegação dentro do próprio SPA (trocar
  // de rota não é "a página saindo"), não tira a página do cache de voltar/avançar do
  // navegador, e não arrisca abrir um prompt de confirmação — só precisa de um aviso
  // silencioso. `fetch` com `keepalive` e não `navigator.sendBeacon` porque este projeto
  // autentica por header Authorization (sendBeacon não deixa setar headers).
  useEffect(() => {
    function aoFechar(e: PageTransitionEvent) {
      const token = localStorage.getItem("token");
      if (!token) return;
      // Uma chamada por sessão aberta: cada uma é cancelada pelo servidor se alguma página do app voltar a perguntar por ela.
      for (const atual of sessoesRef.current) {
        fetch(`/api/atividades/${atual.atividadeId}/agendar-parada`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ persisted: e.persisted, visibilityState: document.visibilityState, rota: location.pathname }),
          keepalive: true,
        }).catch(() => {});
      }
    }
    window.addEventListener("pagehide", aoFechar);
    return () => window.removeEventListener("pagehide", aoFechar);
  }, []);

  const consultar = useCallback(async () => {
    try {
      const { data } = await axios.get("/api/atividades/minha-sessao-aberta");
      setSessoes(Array.isArray(data.sessoes) ? data.sessoes : data.sessao ? [data.sessao] : []);
    } catch {
      // Silencioso de propósito: é um vigia de fundo em toda tela do sistema. Falha de
      // rede aqui não pode virar erro na cara de quem está fazendo outra coisa.
    }
  }, []);

  useEffect(() => {
    consultar();
    const intervalo = setInterval(consultar, INTERVALO_CONSULTA_MS);
    // Cancela o aviso de fechamento na hora, sem esperar os 30s do polling: a página voltou
    // do cache do navegador (Voltar — o state do React ficou intacto, nada remontou pra
    // consultar) ou a aba voltou ao primeiro plano (escondida, o Chrome limita os timers a
    // ~1 consulta/min).
    function aoVoltar(e: Event) {
      if (e.type === "pageshow" && !(e as PageTransitionEvent).persisted) return;
      if (e.type === "visibilitychange" && document.visibilityState !== "visible") return;
      consultar();
    }
    window.addEventListener("pageshow", aoVoltar);
    document.addEventListener("visibilitychange", aoVoltar);
    // Iniciar uma atividade fora do expediente tem de abrir o alerta NA HORA, nao no
    // proximo tique de 30s: o limite ja nasce vencido e o consultor ficaria olhando um
    // cronometro travado sem entender por que.
    window.addEventListener(EVENTO_SESSAO_ALTERADA, consultar);
    return () => {
      clearInterval(intervalo);
      window.removeEventListener("pageshow", aoVoltar);
      document.removeEventListener("visibilitychange", aoVoltar);
      window.removeEventListener(EVENTO_SESSAO_ALTERADA, consultar);
    };
  }, [consultar]);

  // Relógio de 1s só enquanto há sessão vigiada — é o que faz a contagem regressiva andar.
  const temSessao = sessoes.length > 0;
  useEffect(() => {
    if (!temSessao) return;
    const intervalo = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(intervalo);
  }, [temSessao]);

  // A sessão tratada agora: com limite vencido, a de teto primeiro (encerra sem perguntar) e depois a de limite mais antigo; sem
  // nenhuma vencida, a primeira (só serve para a contagem e o fechar da página, que olham a lista inteira).
  const sessao = (() => {
    const vencidas = sessoes.filter((s) => s.limite != null && agora >= new Date(s.limite).getTime());
    vencidas.sort(
      (a, b) =>
        Number(b.motivo === "teto_atingido") - Number(a.motivo === "teto_atingido") ||
        new Date(a.limite!).getTime() - new Date(b.limite!).getTime()
    );
    return vencidas[0] ?? sessoes[0] ?? null;
  })();

  const limiteMs = sessao?.limite ? new Date(sessao.limite).getTime() : null;
  const prazoMs = sessao?.prazoResposta ? new Date(sessao.prazoResposta).getTime() : null;
  // O modal só existe pro limite de expediente: teto encerra sem perguntar.
  const perguntando = sessao?.prorrogavel === true && limiteMs != null && agora >= limiteMs;
  const restante = prazoMs != null ? prazoMs - agora : 0;
  // Teto vencido: encerra direto, sem modal — não há o que perguntar, as horas acabaram.
  // Estava fundido com `perguntando` (que exige `prorrogavel`, sempre false no teto), então
  // este vigia — o único que roda em TODA tela — nunca encerrava por teto: só o
  // `encerrarVencidas` de Atividades.tsx fazia isso, e ele só existe na rota do quadro. Em
  // qualquer outra tela a sessão ficava correndo até o cron de 5 min. Corrigido em
  // 14/08/2026, junto do clamp que impede gravar além do limite.
  const tetoVencido = sessao?.motivo === "teto_atingido" && limiteMs != null && agora >= limiteMs;

  // Uma vez por sessão+limite: prorrogar muda o limite e, quando o tempo novo vencer, avisa de novo.
  const alertaEmitido = useRef<string | null>(null);
  useEffect(() => {
    if (!sessao || !(perguntando || tetoVencido)) return;
    const chave = `${sessao.atividadeId}-${sessao.inicio}-${sessao.limite}`;
    if (alertaEmitido.current === chave) return;
    alertaEmitido.current = chave;
    const detalhe: DetalheVigiaAlerta = {
      codpro: sessao.codpro,
      motivo: tetoVencido ? "teto_atingido" : "fim_de_expediente",
      iniciouForaDoExpediente: sessao.iniciouForaDoExpediente,
    };
    window.dispatchEvent(new CustomEvent(EVENTO_VIGIA_ALERTA, { detail: detalhe }));
  }, [sessao, perguntando, tetoVencido]);

  const encerrar = useCallback(
    async (imediato: boolean, texto?: string) => {
      if (!sessao) return;
      const chave = `${sessao.atividadeId}-${sessao.inicio}`;
      if (encerrando.current === chave) return;
      encerrando.current = chave;
      setEnviando(true);
      try {
        const { data } = await axios.post(`/api/atividades/${sessao.atividadeId}/encerrar-automatico`, {
          imediato,
          observacao: texto,
        });
        if (data?.encerrada) toast.mostrar(`Proposta ${sessao.codpro}: ${data.mensagem}`, "warning");
        setSessoes((atuais) => atuais.filter((s) => s.atividadeId !== sessao.atividadeId));
        setDescrevendo(false);
        setObservacao("");
        avisarSessaoAlterada();
      } catch (err: any) {
        if (err.response?.data?.codigo === "descricao_invalida") toast.mostrar(err.response.data.error, "destructive");
        // O servidor recalculou e recusou — deixa o vigia tentar de novo no próximo tique.
        encerrando.current = null;
      } finally {
        setEnviando(false);
      }
    },
    [sessao, toast]
  );

  // Passou a tolerância sem resposta: encerra. A varredura do servidor faria isso de
  // qualquer forma em até 5 minutos; aqui é imediato porque a tela está aberta.
  //
  // `tetoVencido` entra na mesma porta: ali não há tolerância nem pergunta, então encerra
  // assim que o limite passa. Quem grava o instante certo é o servidor
  // (POST /:id/encerrar-automatico fecha em `limite.instante`), não este relógio.
  useEffect(() => {
    if (tetoVencido || (perguntando && restante <= 0)) encerrar(false);
  }, [tetoVencido, perguntando, restante, encerrar]);

  async function prorrogar() {
    if (!sessao) return;
    setEnviando(true);
    try {
      await axios.post(`/api/atividades/${sessao.atividadeId}/prorrogar-expediente`, { minutos });
      toast.mostrar(`Execução prorrogada por ${minutos} minutos.`, "neutral");
      // Recarrega o limite: o vigia volta a perguntar quando o tempo novo vencer. O aviso
      // e o que destrava o cronometro do card, que ainda esta com o limite antigo.
      await consultar();
      avisarSessaoAlterada();
    } catch (err: any) {
      toast.mostrar(err.response?.data?.error ?? "Falha ao prorrogar a execução", "destructive");
      await consultar();
    } finally {
      setEnviando(false);
    }
  }

  if (!sessao || !perguntando) return null;

  const descricaoValida = erroDeDescricao(observacao, [sessao.descricaoAtividade, sessao.itemDescricao], sessao.interna) == null;

  // Passo 2 — descrever o que foi feito antes de encerrar, igual ao Parar normal.
  if (descrevendo) {
    return (
      <Modal
        open
        onClose={() => setDescrevendo(false)}
        fecharPorFora={false}
        title="O que foi feito?"
        subtitulo={`Proposta ${sessao.codpro}`}
      >
        <div className="space-y-4 p-4">
          {/* O prazo continua correndo enquanto a pessoa escreve: sem mostrar, o texto sumiria de surpresa. */}
          <p className="text-[12.5px] text-muted">
            A execução é encerrada sozinha em{" "}
            <span className="font-mono font-semibold tabular-nums text-destructive">{formatarContagem(restante)}</span>; aí a descrição
            fica pendente em Meus Apontamentos.
          </p>
          <CampoDescricaoApontamento
            autoFocus
            valor={observacao}
            onChange={setObservacao}
            descricaoAtividade={sessao.descricaoAtividade}
            itemDescricao={sessao.itemDescricao}
            interna={sessao.interna}
          />
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setDescrevendo(false)}
              disabled={enviando}
              className="rounded-md border border-border px-3 py-2 text-sm text-muted hover:bg-surface-2 hover:text-foreground disabled:opacity-50"
            >
              Voltar
            </button>
            <button
              onClick={() => encerrar(true, observacao.trim())}
              disabled={enviando || !descricaoValida}
              className="flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {enviando && <Spinner className="h-3.5 w-3.5" />}
              Encerrar execução
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  // "o expediente terminou" seria falso pra quem começou às 22h de um sábado — ali nada
  // terminou, a atividade é que nasceu fora do horário.
  const subtitulo = sessao.iniciouForaDoExpediente
    ? `Proposta ${sessao.codpro} — esta atividade está sendo iniciada FORA do seu expediente.`
    : `Proposta ${sessao.codpro} — o expediente terminou e a execução será encerrada.`;

  return (
    <Modal
      open
      // Sem fechar por Esc/backdrop: a pergunta tem consequência (a sessão é encerrada em
      // poucos minutos), então precisa de uma resposta explícita.
      onClose={() => {}}
      title="Você ainda está trabalhando?"
      subtitulo={subtitulo}
    >
      <div className="space-y-4 p-4">
        <p className="text-sm text-muted">
          Sem resposta em{" "}
          <span className="font-mono font-semibold tabular-nums text-destructive">{formatarContagem(restante)}</span>, a
          execução é encerrada{sessao.iniciouForaDoExpediente ? " sem tempo registrado" : " e o tempo registrado até o fim do expediente"}.
        </p>

        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-muted">Continuar por mais</span>
          <select
            value={minutos}
            onChange={(e) => setMinutos(Number(e.target.value))}
            disabled={enviando}
            className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {sessao.opcoesProrrogacao.map((m) => (
              <option key={m} value={m}>
                {m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, "0") : ""}` : `${m} minutos`}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center justify-end gap-2">
          <button
            onClick={() => {
              // Abre igual ao modal de parar no quadro (nota salva; interna sem nota, a descrição da atividade).
              setObservacao(textoInicialDaDescricao(sessao.nota, [sessao.descricaoAtividade, sessao.itemDescricao], sessao.interna));
              setDescrevendo(true);
            }}
            disabled={enviando}
            className="rounded-md border border-border px-3 py-2 text-sm text-muted hover:bg-surface-2 hover:text-foreground disabled:opacity-50"
          >
            Encerrar agora
          </button>
          <button
            onClick={prorrogar}
            disabled={enviando}
            className="flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {enviando && <Spinner className="h-3.5 w-3.5" />}
            Sim, continuo trabalhando
          </button>
        </div>
      </div>
    </Modal>
  );
}
