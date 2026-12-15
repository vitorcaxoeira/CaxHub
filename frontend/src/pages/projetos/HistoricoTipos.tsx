import axios from "axios";
import { useCallback, useEffect, useState } from "react";
import { TabelaLocal } from "../../components/colunas/TabelaLocal";
import type { ColunaLocal } from "../../components/colunas/aplicarLocal";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { classeBotaoPrimario, classeBotaoSecundario, classeCampo, classeRotulo } from "../../components/gestao5s/campos";
import { AvisoFechavel } from "../../components/ui/AvisoFechavel";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";
import { classeFiltro, mensagemDe } from "./descontos/comum";

// Gestão de Projetos › Gestão Propostas › Tipos de Histórico (15/12/2026): o cadastro dos tipos de informação do registro do Histórico da proposta
// (Alinhamento com o cliente, Passagem para o suporte...). Só o admin. Tipo com registro vinculado não se exclui: só se inativa.

interface Tipo {
  id: number;
  nome: string;
  descricao: string | null;
  ativo: boolean;
  ordem: number;
  emUso: number;
}

interface Acoes {
  editar: (t: Tipo) => void;
  alternarAtivo: (t: Tipo) => void;
  excluir: (t: Tipo) => void;
}

const URL_TIPOS = "/api/gestao-propostas/historico-tipos";

const LOCAIS: ColunaLocal[] = [
  { nome: "nome", tipo: "texto", obrigatoria: true },
  { nome: "descricao", tipo: "texto" },
  { nome: "situacao", tipo: "texto", obrigatoria: true },
  { nome: "ordem", tipo: "inteiro" },
  { nome: "emUso", tipo: "inteiro" },
];

const COLUNAS: DefColuna<Tipo, Acoes>[] = [
  { nome: "nome", titulo: "Nome", fixa: true, largura: 240, classe: "text-sm font-medium text-foreground", texto: (t) => t.nome, render: (t) => t.nome },
  { nome: "descricao", titulo: "Descrição", largura: 320, classe: "text-sm text-muted", texto: (t) => t.descricao, render: (t) => t.descricao ?? "—" },
  { nome: "situacao", titulo: "Situação", largura: 100, classe: "text-xs", render: (t) => <span className={t.ativo ? "text-success" : "text-muted"}>{t.ativo ? "Ativo" : "Inativo"}</span> },
  { nome: "ordem", titulo: "Ordem", direita: true, largura: 80, classe: "font-mono text-sm tabular-nums text-muted", render: (t) => t.ordem },
  { nome: "emUso", titulo: "Registros", direita: true, largura: 100, classe: "font-mono text-sm tabular-nums text-muted", render: (t) => t.emUso },
  {
    nome: "acoes",
    titulo: "Ações",
    semOrdenar: true,
    direita: true,
    largura: 200,
    render: (t, x) => (
      <span className="whitespace-nowrap text-xs">
        <button type="button" onClick={() => x.editar(t)} className="mr-3 text-primary hover:underline">
          Editar
        </button>
        <button type="button" onClick={() => x.alternarAtivo(t)} className="mr-3 text-muted hover:underline">
          {t.ativo ? "Inativar" : "Ativar"}
        </button>
        <button
          type="button"
          onClick={() => x.excluir(t)}
          disabled={t.emUso > 0}
          title={t.emUso > 0 ? "Já tem registros vinculados: só é possível inativar" : undefined}
          className="text-destructive hover:underline disabled:cursor-not-allowed disabled:opacity-40 disabled:no-underline"
        >
          Excluir
        </button>
      </span>
    ),
  },
];

const leitura = (t: Tipo, nome: string): unknown => (nome === "situacao" ? (t.ativo ? "Ativo" : "Inativo") : (t as unknown as Record<string, unknown>)[nome]);

export function HistoricoTipos() {
  const { mostrar } = useToast();
  const [tipos, setTipos] = useState<Tipo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [editando, setEditando] = useState<Tipo | "novo" | null>(null);

  const carregar = useCallback(() => {
    axios
      .get<{ tipos: Tipo[] }>(URL_TIPOS)
      .then(({ data }) => {
        setTipos(data.tipos);
        setErro(null);
      })
      .catch((e) => setErro(mensagemDe(e, "Falha ao carregar os tipos de histórico")));
  }, []);

  useEffect(carregar, [carregar]);

  async function alternarAtivo(t: Tipo) {
    try {
      await axios.put(`${URL_TIPOS}/${t.id}`, { nome: t.nome, descricao: t.descricao, ordem: t.ordem, ativo: !t.ativo });
      mostrar(t.ativo ? "Tipo inativado: não aparece mais em novos registros" : "Tipo ativado", "success");
      carregar();
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível alterar o tipo"), "destructive");
    }
  }

  async function excluir(t: Tipo) {
    if (!window.confirm(`Excluir o tipo "${t.nome}"?`)) return;
    try {
      await axios.delete(`${URL_TIPOS}/${t.id}`);
      mostrar("Tipo excluído", "success");
      carregar();
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível excluir o tipo"), "destructive");
    }
  }

  const termo = busca.trim().toLowerCase();
  const linhas = (tipos ?? []).filter((t) => !termo || t.nome.toLowerCase().includes(termo));

  return (
    <div>
      <p className="mb-2 font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Gestão de Projetos · Gestão Propostas</p>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-foreground">Tipos de Histórico</h1>
          <p className="mt-1 text-sm text-muted">
            Os tipos de informação do registro de Histórico da proposta. Tipo inativo não aparece em novos registros; tipo com registro vinculado só pode ser inativado.
          </p>
        </div>
        <button type="button" onClick={() => setEditando("novo")} className={`${classeBotaoPrimario} min-h-10`}>
          + Novo tipo
        </button>
      </div>

      <div className="mb-3">
        <input aria-label="Buscar por nome" className={`${classeFiltro} w-64`} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar por nome…" />
      </div>

      {erro && <AvisoFechavel className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">{erro}</AvisoFechavel>}

      <TabelaLocal<Tipo, Acoes>
        chave="projetos.gestao-propostas.historico-tipos"
        defs={COLUNAS}
        colunas={LOCAIS}
        linhas={linhas}
        ler={leitura}
        ctx={{ editar: setEditando, alternarAtivo, excluir }}
        chaveLinha={(t) => String(t.id)}
        loading={!tipos}
        vazio="Nenhum tipo de histórico cadastrado."
      />

      {editando && (
        <FormTipo
          inicial={editando === "novo" ? null : editando}
          onFechar={(salvou) => {
            setEditando(null);
            if (salvou) carregar();
          }}
        />
      )}
    </div>
  );
}

function FormTipo({ inicial, onFechar }: { inicial: Tipo | null; onFechar: (salvou: boolean) => void }) {
  const { mostrar } = useToast();
  const [nome, setNome] = useState(inicial?.nome ?? "");
  const [descricao, setDescricao] = useState(inicial?.descricao ?? "");
  const [ativo, setAtivo] = useState(inicial?.ativo ?? true);
  const [ordem, setOrdem] = useState(String(inicial?.ordem ?? 0));
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function salvar() {
    setSalvando(true);
    setErro(null);
    const corpo = { nome, descricao: descricao.trim() || null, ativo, ordem: Number(ordem) || 0 };
    try {
      if (inicial) await axios.put(`${URL_TIPOS}/${inicial.id}`, corpo);
      else await axios.post(URL_TIPOS, corpo);
      mostrar("Tipo de histórico salvo", "success");
      onFechar(true);
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível salvar o tipo"));
      setSalvando(false);
    }
  }

  return (
    <Modal open onClose={() => onFechar(false)} title={inicial ? "Editar tipo de histórico" : "Novo tipo de histórico"} fecharPorFora={false} className="max-w-xl">
      <div className="space-y-3">
        <div>
          <label className={classeRotulo} htmlFor="th-nome">
            Nome
          </label>
          <input id="th-nome" className={classeCampo} value={nome} maxLength={80} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Alinhamento com o cliente" autoFocus />
        </div>
        <div>
          <label className={classeRotulo} htmlFor="th-desc">
            Descrição (opcional)
          </label>
          <input id="th-desc" className={classeCampo} value={descricao} maxLength={250} onChange={(e) => setDescricao(e.target.value)} />
        </div>
        <div>
          <label className={classeRotulo} htmlFor="th-ordem">
            Ordem de exibição
          </label>
          <input id="th-ordem" className={`${classeCampo} max-w-28`} type="number" value={ordem} onChange={(e) => setOrdem(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} />
          Ativo (aparece em novos registros)
        </label>
        {erro && (
          <AvisoFechavel key={erro} className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {erro}
          </AvisoFechavel>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={() => onFechar(false)} disabled={salvando} className={classeBotaoSecundario}>
            Cancelar
          </button>
          <button type="button" onClick={salvar} disabled={salvando || !nome.trim()} className={classeBotaoPrimario}>
            {salvando ? "Salvando…" : "Salvar"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
