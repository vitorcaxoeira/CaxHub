import { useState } from "react";
import { Modal } from "../ui/Modal";
import { erroDeDescricao, textoInicialDaDescricao } from "../../lib/descricao-apontamento";
import { CampoDescricaoApontamento } from "./CampoDescricaoApontamento";

export interface DadosManutencaoSessao {
  /** AAAA-MM-DD */
  data: string;
  /** HH:MM */
  inicio: string;
  /** HH:MM */
  fim: string;
  descricao: string;
  /** Só na sessão pendente que atravessa a meia-noite: o servidor divide o horário gravado (data e horas acima são ignoradas). */
  dividirNaMeiaNoite?: boolean;
}

interface ModalManutencaoSessaoProps {
  titulo: string;
  /** Linhas curtas de contexto (consultor, proposta, RAT…), para o admin não alterar a sessão errada. */
  contexto: string[];
  inicial: DadosManutencaoSessao;
  /** Só leitura: quem não é admin, ou RAT que não está mais Digitada. Sem botão Salvar. */
  somenteLeitura: boolean;
  /** Por que está em leitura (texto vindo do servidor). */
  motivoSomenteLeitura?: string | null;
  /** O apontamento já está no Senior: salvar manda a alteração para lá na hora (tipEve A). */
  registradoNoSenior: boolean;
  /** Só informação, num bloco acima do campo, e referência para recusar texto repetido. */
  descricaoAtividade?: string | null;
  interna?: boolean;
  itemDescricao?: string | null;
  /** A sessão atravessa a meia-noite: oferece dividir, mostrando como cada trecho vai ficar. */
  divisao?: { partes: string[] } | null;
  /** `false` na sessão pendente: a descrição só é conferida se for alterada (quem a exige é a confirmação). */
  descricaoObrigatoria?: boolean;
  salvando: boolean;
  erro: string | null;
  onSalvar: (dados: DadosManutencaoSessao) => void;
  onFechar: () => void;
}

const classeCampo =
  "rounded-md border border-border bg-surface px-2 py-1 text-[13px] text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:bg-surface-2";

// Manutenção dos dados de uma sessão (Meus Apontamentos): a já confirmada (RATs › Sessão) e a pendente de confirmação. Os 4
// campos são exatamente os que viajam no apontamento da RAT e no Senior (data, início, fim, descrição). Quem decide se pode
// salvar é o servidor — a tela só reflete (`somenteLeitura`). Esc/clique fora ficam desligados na edição para não perder o que foi digitado.
export function ModalManutencaoSessao({
  titulo,
  contexto,
  inicial,
  somenteLeitura,
  motivoSomenteLeitura,
  registradoNoSenior,
  salvando,
  erro,
  onSalvar,
  onFechar,
  descricaoAtividade,
  itemDescricao,
  interna = false,
  divisao,
  descricaoObrigatoria = true,
}: ModalManutencaoSessaoProps) {
  const [dados, setDados] = useState(() =>
    somenteLeitura
      ? inicial
      : { ...inicial, descricao: textoInicialDaDescricao(inicial.descricao, [descricaoAtividade, itemDescricao], interna) }
  );
  // Como o campo abriu: sem descrição obrigatória, o texto intocado não é regravado.
  const [descricaoAoAbrir] = useState(dados.descricao);
  const [dividir, setDividir] = useState(Boolean(divisao));
  const dividindo = Boolean(divisao) && dividir;
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const atualizar = (parcial: Partial<DadosManutencaoSessao>) => setDados((d) => ({ ...d, ...parcial }));

  function salvar() {
    if (!dividindo && (!dados.data || !dados.inicio || !dados.fim)) {
      setErroLocal("Informe a data, a hora inicial e a hora final.");
      return;
    }
    if (!dividindo && dados.fim <= dados.inicio) {
      setErroLocal("A hora final precisa ser depois da inicial.");
      return;
    }
    const manterDescricao = !descricaoObrigatoria && (!dados.descricao.trim() || dados.descricao === descricaoAoAbrir);
    const erroDescricao = manterDescricao ? null : erroDeDescricao(dados.descricao, [descricaoAtividade, itemDescricao], interna);
    if (erroDescricao) {
      setErroLocal(erroDescricao);
      return;
    }
    setErroLocal(null);
    onSalvar({ ...dados, descricao: manterDescricao ? "" : dados.descricao.trim(), dividirNaMeiaNoite: dividindo });
  }

  const mensagemErro = erroLocal ?? erro;

  return (
    <Modal
      open
      onClose={() => !salvando && onFechar()}
      fecharPorFora={somenteLeitura}
      title={somenteLeitura ? "Sessão (somente leitura)" : "Manutenção da sessão"}
      subtitulo={titulo}
    >
      <div className="space-y-3 p-4">
        {contexto.length > 0 && (
          <ul className="rounded-md border border-border/60 bg-surface-2 px-2.5 py-2 text-[12px] text-muted">
            {contexto.map((linha) => (
              <li key={linha}>{linha}</li>
            ))}
          </ul>
        )}

        {somenteLeitura && motivoSomenteLeitura && (
          <p className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-[12.5px] text-warning">{motivoSomenteLeitura}</p>
        )}
        {!somenteLeitura && registradoNoSenior && (
          <p className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-[12.5px] text-warning">
            Este apontamento já está registrado no Senior. Ao salvar, a alteração é enviada ao Senior na hora (tipEve = A) para equalizar —
            se o Senior recusar ou divergir, a falha aparece na coluna "Sinc. ERP".
          </p>
        )}

        {!somenteLeitura && divisao && (
          <div className="space-y-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-[12.5px] text-warning">
            <p>Esta sessão atravessa a meia-noite, e o Senior aceita um dia por apontamento.</p>
            <label className="flex items-center gap-2 font-medium text-foreground">
              <input type="checkbox" checked={dividir} onChange={(e) => setDividir(e.target.checked)} disabled={salvando} />
              Dividir na meia-noite
            </label>
            {dividir && (
              <>
                <ul className="font-mono text-[12px] text-foreground">
                  {divisao.partes.map((parte) => (
                    <li key={parte}>{parte}</li>
                  ))}
                </ul>
                <p>
                  {divisao.partes.length > 1 ? "Cada trecho vira uma sessão pendente, a confirmar. " : ""}O dia que vira termina às 23:59: o
                  Senior não aceita 24:00.
                </p>
              </>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="ms-data" className="text-[12px] text-muted">
            Data
          </label>
          <input
            id="ms-data"
            type="date"
            value={dados.data}
            onChange={(e) => atualizar({ data: e.target.value })}
            disabled={somenteLeitura || salvando || dividindo}
            className={classeCampo}
          />
          <label htmlFor="ms-ini" className="text-[12px] text-muted">
            das
          </label>
          <input
            id="ms-ini"
            type="time"
            value={dados.inicio}
            onChange={(e) => atualizar({ inicio: e.target.value })}
            disabled={somenteLeitura || salvando || dividindo}
            className={classeCampo}
          />
          <label htmlFor="ms-fim" className="text-[12px] text-muted">
            às
          </label>
          <input
            id="ms-fim"
            type="time"
            value={dados.fim}
            onChange={(e) => atualizar({ fim: e.target.value })}
            disabled={somenteLeitura || salvando || dividindo}
            className={classeCampo}
          />
        </div>

        <div>
          <p className="mb-1 text-[12px] text-muted">Descrição</p>
          {somenteLeitura ? (
            <textarea
              aria-label="Descrição"
              value={dados.descricao}
              readOnly
              rows={5}
              placeholder="Sem descrição registrada."
              className={`w-full resize-none ${classeCampo}`}
            />
          ) : (
            <CampoDescricaoApontamento
              rows={5}
              valor={dados.descricao}
              onChange={(descricao) => atualizar({ descricao })}
              descricaoAtividade={descricaoAtividade}
              itemDescricao={itemDescricao}
              interna={interna}
              disabled={salvando}
            />
          )}
        </div>

        {mensagemErro && <p className="text-[12px] text-destructive">{mensagemErro}</p>}

        <div className="flex items-center justify-end gap-2">
          <button
            onClick={onFechar}
            disabled={salvando}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-foreground disabled:opacity-50"
          >
            {somenteLeitura ? "Fechar" : "Cancelar"}
          </button>
          {!somenteLeitura && (
            <button
              onClick={salvar}
              disabled={salvando}
              className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {salvando ? "Salvando..." : registradoNoSenior ? "Salvar e enviar ao Senior" : dividindo ? "Dividir e salvar" : "Salvar"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
