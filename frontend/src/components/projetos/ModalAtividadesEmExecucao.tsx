import { useState } from "react";
import { Modal } from "../ui/Modal";
import { erroDeDescricao, textoInicialDaDescricao } from "../../lib/descricao-apontamento";
import { CampoDescricaoApontamento } from "./CampoDescricaoApontamento";

/** Uma atividade em execução do consultor, como o servidor a devolve no 409 `escolher_em_andamento`. */
export interface EmExecucaoParaEscolha {
  sessaoId: number;
  atividadeId: number;
  titulo: string;
  codpro: number;
  /** Mesma proposta da que vai iniciar: precisa ser interrompida, não há escolha. */
  mesmaProposta: boolean;
  /** Proposta interna: interromper não exige descrição (herda a da atividade). */
  interna: boolean;
  inicio: string;
  descricaoAtividade: string | null;
  itemDescricao: string | null;
  nota: string | null;
}

export interface EscolhaDeExecucao {
  /** As sessões abertas que o consultor viu: o servidor confere se a lista mudou antes de iniciar. */
  emAndamentoVistas: number[];
  interromper: { sessaoId: number; observacao: string }[];
}

interface Estado {
  marcada: boolean;
  texto: string;
}

const horaDe = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

// Abre ao iniciar uma atividade quando o consultor já tem outras em execução e a execução simultânea está liberada para ele (Meta diária).
// Lista todas e deixa escolher quais interromper antes de iniciar a nova; interromper exige descrever o que foi feito em cada uma (a de
// proposta interna não). A da MESMA proposta vem marcada e travada. Sai só pelos botões, como o modal de descrição: clique fora e Esc não
// descartam o que foi escrito.
export function ModalAtividadesEmExecucao({
  emExecucao,
  tituloNova,
  aviso,
  onConfirmar,
  onCancelar,
}: {
  emExecucao: EmExecucaoParaEscolha[];
  /** Ex.: "Proposta 8662" — a que vai ser iniciada. */
  tituloNova: string;
  /** Recado do servidor quando a lista mudou desde que foi aberta. */
  aviso?: string;
  onConfirmar: (escolha: EscolhaDeExecucao) => void;
  onCancelar: () => void;
}) {
  const [estado, setEstado] = useState<Record<number, Estado>>(() =>
    Object.fromEntries(
      emExecucao.map((e) => [
        e.sessaoId,
        { marcada: e.mesmaProposta, texto: textoInicialDaDescricao(e.nota, [e.descricaoAtividade, e.itemDescricao], e.interna) },
      ])
    )
  );

  const erroDe = (e: EmExecucaoParaEscolha) =>
    estado[e.sessaoId]?.marcada ? erroDeDescricao(estado[e.sessaoId].texto, [e.descricaoAtividade, e.itemDescricao], e.interna) : null;
  const valido = emExecucao.every((e) => erroDe(e) == null);
  const marcadas = emExecucao.filter((e) => estado[e.sessaoId]?.marcada);

  const confirmar = () => {
    if (!valido) return;
    onConfirmar({
      emAndamentoVistas: emExecucao.map((e) => e.sessaoId),
      interromper: marcadas.map((e) => ({ sessaoId: e.sessaoId, observacao: estado[e.sessaoId].texto.trim() })),
    });
  };

  const atualizar = (sessaoId: number, parcial: Partial<Estado>) =>
    setEstado((atual) => ({ ...atual, [sessaoId]: { ...atual[sessaoId], ...parcial } }));

  return (
    <Modal open onClose={onCancelar} fecharPorFora={false} title="Atividades em execução" subtitulo={`Iniciar ${tituloNova}`}>
      <p className="mb-3 text-[12.5px] leading-snug text-muted">
        {aviso ?? "Marque as que devem ser interrompidas antes de iniciar. As desmarcadas continuam em execução."}
      </p>
      <ul className="space-y-3">
        {emExecucao.map((e) => {
          const { marcada, texto } = estado[e.sessaoId];
          return (
            <li key={e.sessaoId} className="rounded-md border border-border p-3">
              <label className={`flex items-start gap-2 text-sm ${e.mesmaProposta ? "cursor-not-allowed" : "cursor-pointer"}`}>
                <input
                  type="checkbox"
                  checked={marcada}
                  disabled={e.mesmaProposta}
                  onChange={(ev) => atualizar(e.sessaoId, { marcada: ev.target.checked })}
                  className="mt-0.5 accent-primary"
                />
                <span className="min-w-0">
                  <span className="font-medium text-foreground">Interromper {e.titulo}</span>
                  <span className="ml-2 text-[12px] text-muted">em execução desde {horaDe(e.inicio)}</span>
                  {e.mesmaProposta && (
                    <span className="mt-0.5 block text-[12px] text-muted">Mesma proposta da atividade que vai iniciar: não pode seguir em execução junto.</span>
                  )}
                </span>
              </label>
              {marcada && (
                <div className="mt-2">
                  <CampoDescricaoApontamento
                    rows={3}
                    valor={texto}
                    onChange={(t) => atualizar(e.sessaoId, { texto: t })}
                    descricaoAtividade={e.descricaoAtividade}
                    itemDescricao={e.itemDescricao}
                    interna={e.interna}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex justify-end gap-2">
        <button
          onClick={onCancelar}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Cancelar
        </button>
        <button
          onClick={confirmar}
          disabled={!valido}
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {marcadas.length > 0 ? "Interromper e iniciar" : "Iniciar"}
        </button>
      </div>
    </Modal>
  );
}
