import axios from "axios";
import { useCallback, useEffect, useState } from "react";
import type { ColunaLocal } from "../../components/colunas/aplicarLocal";
import { TabelaLocal } from "../../components/colunas/TabelaLocal";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { classeBotaoPerigo, classeBotaoPrimario, classeBotaoSecundario, classeCampo, classeRotulo } from "../../components/gestao5s/campos";
import { BotaoAtualizarPdi, PainelAtualizacaoPdi } from "../../components/treinamento/AtualizacaoPdi";
import { useAtualizacaoPdi } from "../../components/treinamento/useAtualizacaoPdi";
import { useAtualizacaoAutomatica } from "../../components/ui/atualizacaoAutomatica/useAtualizacaoAutomatica";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";
import { Cabecalho, fmtDataHora, mensagemDe } from "./comum";
import { ABERTA, CartaoObjetivo, fmtHorasDec, TabelaSessoes, type ObjetivoPdi, type SessaoPdi } from "./pdiComum";

// Treinamento › PDIs da equipe: para o gestor, o time (consultores dos departamentos que ele gerencia); para o DHO e o admin, todo mundo com PDI.
// Uma linha por pessoa com objetivos/ações em aberto, atrasadas, concluídas no ano e as horas de estudo (mês e ano); a linha abre o PDI e as
// sessões, onde o gestor corrige o horário ou exclui uma sessão (fica registrado quem e quando). Backend: routes/treinamentoPdi.ts.
// "Atualizar da Senior X" (11/12/2026): no cabeçalho o lote da equipe (uma etapa por pessoa com PDI, com o "Atualizar automaticamente"); no
// modal, só a pessoa aberta. Backend: seniorx/pdiSyncEquipe.ts e seniorx/pdiSyncColaborador.ts.

interface LinhaEquipe {
  chave: string;
  nome: string | null;
  objetivosAbertos: number;
  acoesAbertas: number;
  acoesAtrasadas: number;
  acoesConcluidasAno: number;
  horasMes: number;
  horasAno: number;
  ultimaSessao: string | null;
}

const mono = "font-mono text-sm tabular-nums text-foreground";
const DEFS: DefColuna<LinhaEquipe>[] = [
  { nome: "nome", titulo: "Colaborador", fixa: true, largura: 260, texto: (l) => l.nome, resumos: ["contagem"], render: (l) => <span className="text-sm font-medium text-foreground">{l.nome ?? l.chave}</span> },
  { nome: "objetivosAbertos", titulo: "Objetivos abertos", direita: true, largura: 140, classe: mono, resumos: ["soma"], render: (l) => String(l.objetivosAbertos) },
  { nome: "acoesAbertas", titulo: "Ações abertas", direita: true, largura: 120, classe: mono, resumos: ["soma"], render: (l) => String(l.acoesAbertas) },
  {
    nome: "acoesAtrasadas",
    titulo: "Atrasadas",
    direita: true,
    largura: 110,
    classe: (l) => `font-mono text-sm tabular-nums ${l.acoesAtrasadas ? "font-semibold text-destructive" : "text-foreground"}`,
    resumos: ["soma"],
    render: (l) => String(l.acoesAtrasadas),
  },
  { nome: "acoesConcluidasAno", titulo: "Concluídas no ano", direita: true, largura: 140, classe: mono, resumos: ["soma"], render: (l) => String(l.acoesConcluidasAno) },
  { nome: "horasMes", titulo: "Horas no mês", direita: true, largura: 120, classe: mono, resumos: ["soma"], formatarResumo: (v) => fmtHorasDec(v), render: (l) => fmtHorasDec(l.horasMes) },
  { nome: "horasAno", titulo: "Horas no ano", direita: true, largura: 120, classe: mono, resumos: ["soma"], formatarResumo: (v) => fmtHorasDec(v), render: (l) => fmtHorasDec(l.horasAno) },
  { nome: "ultimaSessao", titulo: "Último estudo", largura: 150, classe: mono, render: (l) => (l.ultimaSessao ? fmtDataHora(l.ultimaSessao) : "—") },
];
const COLUNAS: ColunaLocal[] = [
  { nome: "nome", tipo: "texto" },
  { nome: "objetivosAbertos", tipo: "inteiro" },
  { nome: "acoesAbertas", tipo: "inteiro" },
  { nome: "acoesAtrasadas", tipo: "inteiro" },
  { nome: "acoesConcluidasAno", tipo: "inteiro" },
  { nome: "horasMes", tipo: "decimal" },
  { nome: "horasAno", tipo: "decimal" },
  { nome: "ultimaSessao", tipo: "data" },
];

interface DetalhePessoa {
  colaborador: { chave: string; nome: string | null };
  objetivos: ObjetivoPdi[];
  sessoes: SessaoPdi[];
}

/** "2026-12-10T17:00:00Z" -> "2026-12-10T14:00" (datetime-local na hora do navegador). */
const paraCampoLocal = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function ModalPessoa({ chave, onFechar, onMudou }: { chave: string; onFechar: () => void; onMudou: () => void }) {
  const { mostrar } = useToast();
  const [d, setD] = useState<DetalhePessoa | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [todos, setTodos] = useState(false);
  const [editando, setEditando] = useState<{ s: SessaoPdi; inicio: string; fim: string; observacao: string } | null>(null);
  const [excluindo, setExcluindo] = useState<SessaoPdi | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(() => {
    axios
      .get<DetalhePessoa>(`/api/treinamento/pdi/equipe/${encodeURIComponent(chave)}`)
      .then((r) => setD(r.data))
      .catch((e) => setErro(mensagemDe(e, "Não foi possível carregar o PDI")));
  }, [chave]);
  useEffect(carregar, [carregar]);

  const atualizacao = useAtualizacaoPdi(
    `/api/treinamento/pdi/equipe/${encodeURIComponent(chave)}/atualizar`,
    d != null,
    (e) => {
      carregar();
      onMudou();
      if (e.erro) mostrar(`A atualização do PDI falhou: ${e.erro}`, "destructive");
      else if (!e.parando) mostrar("PDI atualizado da Senior X.", "success");
    },
    (m) => mostrar(m, "destructive")
  );

  async function salvarAjuste() {
    if (!editando) return;
    setOcupado(true);
    try {
      await axios.put(`/api/treinamento/pdi/sessoes/${editando.s.id}`, {
        inicio: new Date(editando.inicio).toISOString(),
        fim: new Date(editando.fim).toISOString(),
        observacao: editando.observacao,
      });
      mostrar("Sessão ajustada.", "success");
      setEditando(null);
      carregar();
      onMudou();
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível ajustar"), "destructive");
    } finally {
      setOcupado(false);
    }
  }

  async function excluir() {
    if (!excluindo) return;
    setOcupado(true);
    try {
      await axios.delete(`/api/treinamento/pdi/sessoes/${excluindo.id}`);
      mostrar("Sessão excluída: deixou de contar nas horas.", "success");
      setExcluindo(null);
      carregar();
      onMudou();
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível excluir"), "destructive");
    } finally {
      setOcupado(false);
    }
  }

  const objetivos = (d?.objetivos ?? []).filter((o) => todos || ABERTA(o.situacao));
  return (
    <Modal open onClose={onFechar} title={d?.colaborador.nome ?? "PDI"} subtitulo="PDI da Senior X e horas de estudo registradas no CaxHub" className="max-w-5xl">
      {erro && <p className="text-sm text-destructive">{erro}</p>}
      {!d && !erro && <p className="text-sm text-muted">Carregando…</p>}
      {d && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} />
              Mostrar também os objetivos concluídos
            </label>
            <BotaoAtualizarPdi
              ultimaAtualizacao={atualizacao.ultimaAtualizacao}
              ocupado={atualizacao.ocupado}
              onClick={() => void atualizacao.disparar()}
              titulo="Busca agora na Senior X os objetivos e ações desta pessoa"
            />
          </div>
          {atualizacao.painel && <PainelAtualizacaoPdi {...atualizacao.painel} titulo="Atualizando o PDI da Senior X" origem="só leitura, só esta pessoa" />}
          {objetivos.length === 0 && <p className="text-sm text-muted">Nenhum objetivo em aberto.</p>}
          {objetivos.map((o) => (
            <CartaoObjetivo key={o.id} o={o} />
          ))}
          <h3 className="text-sm font-semibold text-foreground">Sessões de estudo</h3>
          <TabelaSessoes
            sessoes={d.sessoes}
            vazio="Nenhuma sessão de estudo registrada."
            acoes={(s) =>
              s.fim ? (
                <>
                  <button
                    type="button"
                    className="mr-3 text-sm text-primary hover:underline"
                    onClick={() => setEditando({ s, inicio: paraCampoLocal(s.inicio), fim: paraCampoLocal(s.fim!), observacao: s.observacao ?? "" })}
                  >
                    Ajustar
                  </button>
                  <button type="button" className="text-sm text-destructive hover:underline" onClick={() => setExcluindo(s)}>
                    Excluir
                  </button>
                </>
              ) : null
            }
          />
        </div>
      )}

      {editando && (
        <Modal open onClose={() => setEditando(null)} title="Ajustar sessão de estudo" subtitulo={editando.s.acao} className="max-w-md">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <label>
                <span className={classeRotulo}>Início</span>
                <input type="datetime-local" className={classeCampo} value={editando.inicio} onChange={(e) => setEditando({ ...editando, inicio: e.target.value })} />
              </label>
              <label>
                <span className={classeRotulo}>Fim</span>
                <input type="datetime-local" className={classeCampo} value={editando.fim} onChange={(e) => setEditando({ ...editando, fim: e.target.value })} />
              </label>
            </div>
            <label className="block">
              <span className={classeRotulo}>Observação</span>
              <input className={classeCampo} maxLength={1000} value={editando.observacao} onChange={(e) => setEditando({ ...editando, observacao: e.target.value })} />
            </label>
            <p className="text-[12px] text-muted">Início e fim no mesmo dia, até 12 h. Fica registrado que você ajustou.</p>
            <div className="flex justify-end gap-2">
              <button type="button" className={classeBotaoSecundario} onClick={() => setEditando(null)} disabled={ocupado}>
                Cancelar
              </button>
              <button type="button" className={classeBotaoPrimario} onClick={salvarAjuste} disabled={ocupado || !editando.inicio || !editando.fim}>
                {ocupado ? "Gravando…" : "Salvar"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {excluindo && (
        <Modal open onClose={() => setExcluindo(null)} title="Excluir sessão de estudo?" className="max-w-md">
          <p className="text-sm text-foreground">
            A sessão de {fmtDataHora(excluindo.inicio)} ({fmtHorasDec(excluindo.horas)}) em "{excluindo.acao}" deixa de contar nas horas de estudo. Fica registrado quem excluiu e
            quando.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={classeBotaoSecundario} onClick={() => setExcluindo(null)} disabled={ocupado}>
              Cancelar
            </button>
            <button type="button" className={classeBotaoPerigo} onClick={excluir} disabled={ocupado}>
              {ocupado ? "Excluindo…" : "Excluir sessão"}
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

export function PdiEquipe() {
  const { mostrar } = useToast();
  const [d, setD] = useState<{ pessoas: LinhaEquipe[]; todos: boolean; sincronizadoEm: string | null } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);

  const carregar = useCallback(() => {
    axios
      .get<{ pessoas: LinhaEquipe[]; todos: boolean; sincronizadoEm: string | null }>("/api/treinamento/pdi/equipe")
      .then((r) => setD(r.data))
      .catch((e) => setErro(mensagemDe(e, "Não foi possível carregar os PDIs da equipe")));
  }, []);
  useEffect(carregar, [carregar]);

  // O lote só existe para quem vê a tela (o servidor confere a mesma regra: gestor, DHO ou admin).
  const lote = useAtualizacaoPdi(
    "/api/treinamento/pdi/equipe/atualizar",
    d != null,
    (e, { automatico }) => {
      carregar();
      if (e.erro) mostrar(`A atualização dos PDIs falhou: ${e.erro}`, "destructive");
      else if (!e.parando && !automatico) mostrar("PDIs da equipe atualizados da Senior X.", "success");
    },
    (m) => mostrar(m, "destructive")
  );
  const automatico = useAtualizacaoAutomatica({
    tela: "treinamento.pdi-equipe",
    pode: d != null,
    loteRodando: lote.rodando,
    rodar: lote.dispararAutomatico,
    aoHaverDadosNovos: carregar,
  });

  return (
    <div>
      <Cabecalho
        titulo="PDIs da equipe"
        acoes={
          d && (
            <BotaoAtualizarPdi
              ultimaAtualizacao={lote.ultimaAtualizacao}
              ocupado={lote.ocupado}
              onClick={() => void lote.disparar()}
              titulo={d.todos ? "Busca agora na Senior X o PDI de todos os colaboradores" : "Busca agora na Senior X o PDI das pessoas do seu time"}
              automatico={automatico}
            />
          )
        }
      >
        {d?.todos ? "Todos os colaboradores com PDI na Senior X" : "Os PDIs do seu time"} e as horas de estudo registradas no Start/Stop do CaxHub. "Atrasadas" são ações abertas com
        prazo vencido. Clique numa pessoa para ver o PDI e as sessões. O CaxHub busca o PDI todo dia cedo; o <strong>Atualizar da Senior X</strong> busca na hora.
      </Cabecalho>
      {lote.painel && (
        <PainelAtualizacaoPdi
          {...lote.painel}
          titulo={d?.todos ? "Atualizando os PDIs de todos da Senior X" : "Atualizando os PDIs do seu time da Senior X"}
          origem="só leitura; uma etapa por pessoa com PDI"
        />
      )}
      {erro && <p className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{erro}</p>}
      <TabelaLocal<LinhaEquipe, undefined>
        chave="treinamento.pdi.equipe"
        defs={DEFS}
        colunas={COLUNAS}
        linhas={d?.pessoas ?? []}
        chaveLinha={(l) => l.chave}
        vazio={d ? "Ninguém do seu time tem PDI na Senior X ainda." : "Carregando…"}
        loading={!d && !erro}
        onLinha={(l) => setAberta(l.chave)}
      />
      {aberta && <ModalPessoa chave={aberta} onFechar={() => setAberta(null)} onMudou={carregar} />}
    </div>
  );
}
