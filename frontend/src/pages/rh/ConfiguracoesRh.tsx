import axios from "axios";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Aviso, Painel } from "../../components/rh/blocos";
import { fmtInt } from "../../components/rh/formato";
import { esquecerOpcoes } from "../../components/rh/opcoesRh";
import { TabelaLocal } from "../../components/colunas/TabelaLocal";
import type { ColunaLocal } from "../../components/colunas/aplicarLocal";
import type { DefColuna } from "../../components/colunas/useColunasConfiguraveis";
import { Modal } from "../../components/ui/Modal";
import { Skeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { CONTROLE } from "../../components/ui/estilos";
import { mudancas, resumoDe, textoDoResumo, visiveis, type CategoriaEsocial } from "../../components/rh/categoriasEsocial";

// Pessoas › Configurações (admin e gestor do DHO): categorias eSocial (R034FUN.CateSo) ignoradas nos dashboards do HCM.

const URL = "/api/rh/configuracao/categorias-esocial";
const BOTAO_PRIMARIO = "rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const BOTAO = "rounded-md border border-border px-4 py-2 text-sm text-foreground hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

interface Resposta {
  categorias: CategoriaEsocial[];
  semCategoria: number;
}

interface Linha extends CategoriaEsocial {
  marcada: boolean;
}

interface Ctx {
  alternar: (cateso: number) => void;
}

const nomeDe = (c: CategoriaEsocial) => c.descricao ?? "Fora do dicionário do HCM";

const DEFS: DefColuna<Linha, Ctx>[] = [
  {
    nome: "marcada",
    titulo: "Ignorar",
    fixa: true,
    largura: 90,
    render: (l, ctx) => (
      <input type="checkbox" className="h-4 w-4 accent-primary" checked={l.marcada} onChange={() => ctx.alternar(l.cateso)} aria-label={`Ignorar a categoria ${l.cateso}`} />
    ),
  },
  { nome: "cateso", titulo: "Código", largura: 90, classe: "tabular-nums", render: (l) => l.cateso },
  { nome: "descricao", titulo: "Categoria eSocial", largura: 460, quebra: true, texto: nomeDe, render: (l) => <span className={l.descricao ? undefined : "text-muted"}>{nomeDe(l)}</span> },
  { nome: "colaboradores", titulo: "Colaboradores", direita: true, largura: 130, classe: "tabular-nums", formatarResumo: (v) => fmtInt(v), render: (l) => fmtInt(l.colaboradores) },
  { nome: "ativos", titulo: "Ativos", direita: true, largura: 100, classe: "tabular-nums", formatarResumo: (v) => fmtInt(v), render: (l) => fmtInt(l.ativos) },
  { nome: "consultores", titulo: "Consultores vinculados", direita: true, largura: 170, classe: "tabular-nums", formatarResumo: (v) => fmtInt(v), render: (l) => fmtInt(l.consultores) },
];

const COLUNAS: ColunaLocal[] = [
  { nome: "marcada", tipo: "texto" },
  { nome: "cateso", tipo: "inteiro" },
  { nome: "descricao", tipo: "texto" },
  { nome: "colaboradores", tipo: "inteiro" },
  { nome: "ativos", tipo: "inteiro" },
  { nome: "consultores", tipo: "inteiro" },
];

const ler = (l: Linha, nome: string): unknown => (nome === "marcada" ? (l.marcada ? "Sim" : "Não") : nome === "descricao" ? nomeDe(l) : (l as unknown as Record<string, unknown>)[nome]);

const mensagemDoErro = (e: unknown, padrao: string) => (axios.isAxiosError(e) ? e.response?.data?.error ?? e.message : padrao);

export function ConfiguracoesRh() {
  const toast = useToast();
  const [dados, setDados] = useState<Resposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [marcadas, setMarcadas] = useState<Set<number>>(new Set());
  const [busca, setBusca] = useState("");
  const [soEmUso, setSoEmUso] = useState(true);
  const [confirmando, setConfirmando] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const { data } = await axios.get<Resposta>(URL);
      setDados(data);
      setMarcadas(new Set(data.categorias.filter((c) => c.ignorada).map((c) => c.cateso)));
      setErro(null);
    } catch (e) {
      setErro(mensagemDoErro(e, "Falha ao carregar as categorias"));
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const alternar = useCallback((cateso: number) => {
    setMarcadas((atual) => {
      const nova = new Set(atual);
      if (!nova.delete(cateso)) nova.add(cateso);
      return nova;
    });
  }, []);
  const ctx = useMemo<Ctx>(() => ({ alternar }), [alternar]);

  const categorias = dados?.categorias;
  const linhas = useMemo<Linha[]>(
    () => visiveis(categorias ?? [], marcadas, busca, soEmUso).map((c) => ({ ...c, marcada: marcadas.has(c.cateso) })),
    [categorias, marcadas, busca, soEmUso],
  );
  const { entram, saem } = mudancas(categorias ?? [], marcadas);
  const alterado = entram.length > 0 || saem.length > 0;
  const depois = resumoDe((categorias ?? []).filter((c) => marcadas.has(c.cateso)));

  async function salvar() {
    setSalvando(true);
    try {
      await axios.put(URL, { ignoradas: [...marcadas] });
      esquecerOpcoes();
      await carregar();
      setConfirmando(false);
      toast.mostrar("Categorias ignoradas salvas.", "success");
    } catch (e) {
      toast.mostrar(mensagemDoErro(e, "Falha ao salvar"), "destructive");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="space-y-5">
      <header>
        <p className="font-mono text-[10px] font-medium uppercase tracking-widest text-muted">Pessoas</p>
        <h1 className="font-display text-2xl font-bold text-foreground">Configurações</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">Quais colaboradores ficam de fora dos números que vêm do HCM.</p>
      </header>

      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {!dados && !erro && <Skeleton className="h-96" />}

      {dados && (
        <Painel
          titulo="Categorias eSocial ignoradas"
          descricao="Marque as categorias (campo CateSo do cadastro de colaboradores) cujos colaboradores devem ser ignorados em todos os dashboards do HCM."
          ajuda={
            <ul className="list-disc space-y-1 pl-4">
              <li>Telas de Pessoas: o colaborador deixa de entrar em qualquer número, lista ou opção de filtro.</li>
              <li>Bonificação (% do ponto apontado) e Análises Kyria: vale como consultor sem vínculo com o HCM.</li>
              <li>Custo-hora real: a folha dele não entra no custo; vale o contrato PJ ou o valor manual. O recálculo diário alcança os 3 últimos meses.</li>
              <li>Vínculo de Consultores: continua na lista, marcado como categoria ignorada.</li>
              <li>Fechamentos de bonificação já fechados mantêm os valores gravados.</li>
            </ul>
          }
        >
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar por código ou nome" aria-label="Buscar categoria" className={`${CONTROLE} w-full sm:w-72`} />
            <label className="inline-flex items-center gap-2 text-sm text-foreground">
              <input type="checkbox" className="h-4 w-4 accent-primary" checked={soEmUso} onChange={(e) => setSoEmUso(e.target.checked)} />
              Só categorias em uso
            </label>
          </div>
          <TabelaLocal<Linha, Ctx>
            chave="rh.configuracao.categorias-esocial"
            defs={DEFS}
            colunas={COLUNAS}
            linhas={linhas}
            ler={ler}
            ctx={ctx}
            chaveLinha={(l) => String(l.cateso)}
            vazio="Nenhuma categoria encontrada."
            alturaMax="max-h-[60vh]"
          />
          {dados.semCategoria > 0 && <p className="mt-2 text-[12px] text-muted">{fmtInt(dados.semCategoria)} colaborador(es) sem categoria no cadastro: nunca são ignorados.</p>}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-foreground">{marcadas.size === 0 ? "Nenhuma categoria marcada: ninguém é ignorado." : `Marcadas: ${textoDoResumo(depois)}.`}</p>
            <div className="flex gap-2">
              <button type="button" className={BOTAO} disabled={!alterado} onClick={() => setMarcadas(new Set(dados.categorias.filter((c) => c.ignorada).map((c) => c.cateso)))}>
                Desfazer
              </button>
              <button type="button" className={BOTAO_PRIMARIO} disabled={!alterado} onClick={() => setConfirmando(true)}>
                Salvar
              </button>
            </div>
          </div>
        </Painel>
      )}

      <Modal open={confirmando} onClose={() => setConfirmando(false)} fecharPorFora={false} title="Salvar categorias ignoradas?" className="max-w-xl">
        <div className="space-y-3 text-sm text-foreground">
          <ListaDeMudancas titulo="Passam a ser ignoradas" categorias={entram} />
          <ListaDeMudancas titulo="Voltam a contar" categorias={saem} />
          <p className="rounded-md bg-surface-2 px-3 py-2">
            {marcadas.size === 0 ? "Depois de salvar, ninguém será ignorado." : `Depois de salvar, ficam ignorados: ${textoDoResumo(depois)}.`}
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className={BOTAO} onClick={() => setConfirmando(false)} disabled={salvando}>
              Cancelar
            </button>
            <button type="button" className={BOTAO_PRIMARIO} onClick={() => void salvar()} disabled={salvando}>
              {salvando ? "Salvando..." : "Confirmar"}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function ListaDeMudancas({ titulo, categorias }: { titulo: string; categorias: CategoriaEsocial[] }) {
  if (categorias.length === 0) return null;
  return (
    <div>
      <p className="font-medium">{titulo}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {categorias.map((c) => (
          <li key={c.cateso}>
            {c.cateso} · {nomeDe(c)} <span className="text-muted">({textoDoResumo(resumoDe([c]))})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
