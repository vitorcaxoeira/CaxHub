import axios from "axios";
import { useEffect, useMemo, useState } from "react";
import { SelectFiltro } from "../ui/ControlesFiltro";
import { MultiSelectDropdown } from "../ui/MultiSelectDropdown";
import { regras } from "../ui/padroesFiltros/regras";
import { usePadroesTela, type DefCampo } from "../ui/padroesFiltros/usePadroesTela";
import { API_CHAMADOS } from "./comum";

// Barra de filtros das telas de chamados (os mesmos do BI antigo, mais Serviço, Responsável e Prioridade). Cada tela guarda o próprio
// padrão (estrela). Os parâmetros saem no formato de `lerFiltros` (routes/analisesKyriaChamados.ts).

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const OPCOES_MES = MESES.map((label, i) => ({ value: i + 1, label }));

const DIMENSOES = [
  { chave: "situacao", rotulo: "Situação", todos: "Todas as situações", sufixo: "situações" },
  { chave: "time", rotulo: "Time", todos: "Todos os times", sufixo: "times" },
  { chave: "modulo", rotulo: "Módulo", todos: "Todos os módulos", sufixo: "módulos" },
  { chave: "processo", rotulo: "Processo", todos: "Todos os processos", sufixo: "processos" },
  { chave: "servico", rotulo: "Serviço", todos: "Todos os serviços", sufixo: "serviços" },
  { chave: "cliente", rotulo: "Cliente", todos: "Todos os clientes", sufixo: "clientes" },
  { chave: "responsavel", rotulo: "Responsável", todos: "Todos os responsáveis", sufixo: "responsáveis" },
  { chave: "prioridade", rotulo: "Prioridade", todos: "Todas as prioridades", sufixo: "prioridades" },
] as const;

type Dimensao = (typeof DIMENSOES)[number]["chave"];
type Selecao = Record<Dimensao, string[]>;
type Opcoes = Record<Dimensao, string[]> & { anos: number[] };

const SEM_SELECAO = Object.fromEntries(DIMENSOES.map((d) => [d.chave, [] as string[]])) as Selecao;

export function useFiltrosChamados(tela: string) {
  const anoDeHoje = new Date().getFullYear();
  const [ano, setAno] = useState(anoDeHoje);
  const [meses, setMeses] = useState<number[]>([]);
  const [selecao, setSelecao] = useState<Selecao>(SEM_SELECAO);
  const [opcoes, setOpcoes] = useState<Opcoes | null>(null);
  const [falharam, setFalharam] = useState(false);

  useEffect(() => {
    let cancelado = false;
    axios
      .get<Opcoes>(`${API_CHAMADOS}/opcoes`)
      .then(({ data }) => !cancelado && setOpcoes(data))
      .catch(() => !cancelado && setFalharam(true));
    return () => {
      cancelado = true;
    };
  }, []);

  const campos: Record<string, DefCampo> = {
    ano: { rotulo: "Ano", atual: ano, aplicar: setAno, validar: regras.valorUnico("number", opcoes?.anos) },
    meses: { rotulo: "Mês", atual: meses, aplicar: setMeses, validar: regras.lista("number", OPCOES_MES.map((m) => m.value)) },
  };
  for (const d of DIMENSOES) {
    campos[d.chave] = {
      rotulo: d.rotulo,
      atual: selecao[d.chave],
      aplicar: (v: string[]) => setSelecao((s) => ({ ...s, [d.chave]: v })),
      validar: regras.lista("string", opcoes?.[d.chave]),
    };
  }
  const p = usePadroesTela({ tela, campos, opcoesProntas: !!opcoes, opcoesFalharam: falharam });

  const params = useMemo(() => {
    const recorte = Object.fromEntries(DIMENSOES.filter((d) => selecao[d.chave].length).map((d) => [d.chave, selecao[d.chave]]));
    return {
      ano,
      meses: meses.length ? meses.join(",") : undefined,
      recorte: Object.keys(recorte).length ? JSON.stringify(recorte) : undefined,
    };
  }, [ano, meses, selecao]);

  const temRecorte = meses.length > 0 || DIMENSOES.some((d) => selecao[d.chave].length > 0);
  const anos = opcoes?.anos ?? [ano];

  const barra = (
    <div className="flex flex-wrap items-center gap-2">
      <SelectFiltro aria-label="Ano" className="w-32" value={ano} onChange={(e) => setAno(Number(e.target.value))} acessorio={p.estrela("ano")}>
        {(anos.includes(ano) ? anos : [ano, ...anos]).map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </SelectFiltro>
      <MultiSelectDropdown opcoes={OPCOES_MES} selecionados={meses} onChange={setMeses} labelTodos="Todos os meses" labelSufixo="meses" acessorio={p.estrela("meses")} />
      {DIMENSOES.map((d) => (
        <MultiSelectDropdown
          key={d.chave}
          opcoes={(opcoes?.[d.chave] ?? []).map((v) => ({ value: v, label: v }))}
          selecionados={selecao[d.chave]}
          onChange={(v: string[]) => setSelecao((s) => ({ ...s, [d.chave]: v }))}
          labelTodos={d.todos}
          labelSufixo={d.sufixo}
          acessorio={p.estrela(d.chave)}
        />
      ))}
      {temRecorte && (
        <button
          type="button"
          onClick={() => {
            setMeses([]);
            setSelecao(SEM_SELECAO);
          }}
          className="text-[12.5px] text-muted underline underline-offset-2 hover:text-foreground"
        >
          Limpar filtros
        </button>
      )}
    </div>
  );

  return { ano, params, barra, pronto: p.pronto };
}
