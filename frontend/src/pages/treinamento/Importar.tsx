import axios from "axios";
import { useMemo, useRef, useState } from "react";
import { classeBotaoPrimario, classeBotaoSecundario } from "../../components/gestao5s/campos";
import { SelectBuscavel, type OpcaoBuscavel } from "../../components/ui/SelectBuscavel";
import { useToast } from "../../components/ui/Toast";
import { Cabecalho, fmtDataHora, marcaCategoriaIgnorada, mensagemDe, Selo, useLista } from "./comum";

// Treinamento › Importar da Senior: o DHO sobe o relatório "Certificações na Trilha por Aluno" (.xlsx) da Universidade Corporativa. A cada arquivo
// ou troca de vínculo o servidor SIMULA (simular=1) e a tela mostra o que vai mudar e com quem cada aluno casou no HCM; nada é gravado até
// confirmar. Reimportar o mesmo arquivo não muda nada; trilha que saiu do relatório fica marcada, nunca apagada. Abaixo, o histórico e o vínculo dos
// alunos já importados. Backend: POST/GET /api/treinamento/importacoes, GET /alunos, GET /colaboradores, PUT /alunos/:id/vinculo.

type SituacaoVinculo = "vinculado" | "sugerido" | "escolhido" | "sem_vinculo";
interface ColaboradorDto {
  chave: string;
  nome: string | null;
  demitido: boolean;
}
interface AlunoDoPlano {
  nome: string;
  chave: string;
  trilhas: number;
  certificadas: number;
  vinculo: SituacaoVinculo;
  colaborador: ColaboradorDto | null;
  confianca: "alta" | "media" | null;
  motivo: string | null;
  novas: number;
  alteradas: number;
  removidas: number;
}
interface Plano {
  arquivo: string;
  unidade: string | null;
  emitidoEm: string | null;
  alunos: AlunoDoPlano[];
  contagens: { alunos: number; certificacoes: number; novas: number; alteradas: number; inalteradas: number; removidas: number; semVinculo: number };
  avisos: string[];
  colaboradores: { chave: string; nome: string; demitido: boolean; ignorado?: boolean }[];
  importacaoId?: number;
}
interface Importacao {
  id: number;
  arquivo: string;
  emitidoEm: string | null;
  importadoEm: string;
  importadoPorNome: string | null;
  alunos: number;
  certificacoes: number;
  novas: number;
  alteradas: number;
  inalteradas: number;
  removidas: number;
}
interface AlunoGravado {
  id: number;
  nome: string;
  colaborador: string | null;
  demitido: boolean | null;
  vinculoOrigem: string | null;
  chaveColaborador: string | null;
  trilhas: number;
  certificadas: number;
}

const SELO_VINCULO: Record<SituacaoVinculo, { texto: string; tone: "success" | "warning" | "destructive" | "neutral" }> = {
  vinculado: { texto: "Já vinculado", tone: "success" },
  sugerido: { texto: "Sugerido", tone: "warning" },
  escolhido: { texto: "Escolhido", tone: "success" },
  sem_vinculo: { texto: "Sem vínculo", tone: "destructive" },
};
const SEM_VINCULO = "__sem__";

function opcoesDeColaborador(lista: { chave: string; nome: string | null; demitido: boolean; ignorado?: boolean }[]): OpcaoBuscavel<string>[] {
  return [
    { value: SEM_VINCULO, grupo: "Opções", rotulo: "Deixar sem vínculo" },
    ...lista.map((c) => ({ value: c.chave, grupo: c.demitido ? "Desligados" : "Ativos", rotulo: `${c.nome ?? "?"} (${c.chave.split(":")[2]})${marcaCategoriaIgnorada(c.ignorado)}` })),
  ];
}

function Contagem({ rotulo, valor, tom }: { rotulo: string; valor: number; tom?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2">
      <p className="text-[11px] text-muted">{rotulo}</p>
      <p className={`font-mono text-xl font-semibold tabular-nums ${tom ?? "text-foreground"}`}>{valor}</p>
    </div>
  );
}

export function Importar() {
  const { mostrar } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [vinculos, setVinculos] = useState<Record<string, string>>({});
  const [plano, setPlano] = useState<Plano | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<"simulando" | "gravando" | null>(null);
  const [recarga, setRecarga] = useState(0);
  const historico = useLista<Importacao>("/api/treinamento/importacoes", recarga);
  const alunos = useLista<AlunoGravado>("/api/treinamento/alunos", recarga);
  const colaboradores = useLista<{ chave: string; nome: string; demitido: boolean; ignorado?: boolean }>("/api/treinamento/colaboradores");
  const opcoesHcm = useMemo(() => opcoesDeColaborador(colaboradores), [colaboradores]);
  const opcoesPlano = useMemo(() => opcoesDeColaborador(plano?.colaboradores ?? []), [plano]);

  async function enviar(f: File, v: Record<string, string>, gravar: boolean): Promise<Plano | null> {
    const form = new FormData();
    form.append("arquivo", f);
    form.append("simular", gravar ? "0" : "1");
    if (Object.keys(v).length) form.append("vinculos", JSON.stringify(v));
    setOcupado(gravar ? "gravando" : "simulando");
    setErro(null);
    try {
      const r = await axios.post<Plano>("/api/treinamento/importacoes", form);
      return r.data;
    } catch (e) {
      setErro(mensagemDe(e, "Não foi possível ler o relatório"));
      return null;
    } finally {
      setOcupado(null);
    }
  }

  async function escolherArquivo(f: File | null) {
    setArquivo(f);
    setVinculos({});
    setPlano(null);
    if (f) setPlano(await enviar(f, {}, false));
  }

  async function trocarVinculo(chaveAluno: string, valor: string) {
    if (!arquivo) return;
    const v = { ...vinculos, [chaveAluno]: valor === SEM_VINCULO ? "" : valor };
    setVinculos(v);
    const p = await enviar(arquivo, v, false);
    if (p) setPlano(p);
  }

  async function confirmar() {
    if (!arquivo) return;
    const p = await enviar(arquivo, vinculos, true);
    if (!p) return;
    mostrar(`Relatório importado: ${p.contagens.novas} novas, ${p.contagens.alteradas} alteradas, ${p.contagens.removidas} marcadas como fora do relatório.`, "success");
    setArquivo(null);
    setVinculos({});
    setPlano(null);
    if (inputRef.current) inputRef.current.value = "";
    setRecarga((n) => n + 1);
  }

  function cancelar() {
    setArquivo(null);
    setVinculos({});
    setPlano(null);
    setErro(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function vincularGravado(a: AlunoGravado, valor: string) {
    try {
      await axios.put(`/api/treinamento/alunos/${a.id}/vinculo`, { colaborador: valor === SEM_VINCULO ? null : valor });
      mostrar(valor === SEM_VINCULO ? `${a.nome} ficou sem vínculo.` : `${a.nome} vinculado ao HCM.`, "success");
      setRecarga((n) => n + 1);
    } catch (e) {
      mostrar(mensagemDe(e, "Não foi possível salvar o vínculo"), "destructive");
    }
  }

  const semMudanca = plano && plano.contagens.novas + plano.contagens.alteradas + plano.contagens.removidas === 0;

  return (
    <div>
      <Cabecalho titulo="Importar da Senior">
        Suba o relatório "Certificações na Trilha por Aluno" exportado da Universidade Corporativa Senior (.xlsx). Antes de gravar, a tela mostra o que muda e com quem cada aluno
        casou no HCM; ajuste os vínculos se precisar e confirme. Importar o mesmo arquivo de novo não muda nada, e trilha que saiu do relatório fica marcada, nunca apagada.
      </Cabecalho>

      <section className="mb-6 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => escolherArquivo(e.target.files?.[0] ?? null)}
            disabled={ocupado != null}
            className="text-sm text-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-surface-2 file:px-3 file:py-1.5 file:text-sm file:text-foreground"
          />
          {ocupado === "simulando" && <span className="text-sm text-muted">Lendo o relatório…</span>}
        </div>
        {erro && <p className="mt-3 text-sm text-destructive">{erro}</p>}

        {plano && (
          <div className="mt-4 space-y-4">
            <p className="text-sm text-muted">
              {plano.arquivo}
              {plano.emitidoEm && ` · emitido em ${fmtDataHora(plano.emitidoEm)}`}
              {plano.unidade && <span className="block truncate text-xs" title={plano.unidade}>{plano.unidade}</span>}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              <Contagem rotulo="Alunos" valor={plano.contagens.alunos} />
              <Contagem rotulo="Trilhas" valor={plano.contagens.certificacoes} />
              <Contagem rotulo="Novas" valor={plano.contagens.novas} tom="text-success" />
              <Contagem rotulo="Alteradas" valor={plano.contagens.alteradas} tom="text-warning" />
              <Contagem rotulo="Sem mudança" valor={plano.contagens.inalteradas} />
              <Contagem rotulo="Saíram do relatório" valor={plano.contagens.removidas} tom={plano.contagens.removidas ? "text-destructive" : undefined} />
              <Contagem rotulo="Alunos sem vínculo" valor={plano.contagens.semVinculo} tom={plano.contagens.semVinculo ? "text-warning" : undefined} />
            </div>
            {plano.avisos.length > 0 && (
              <ul className="list-disc space-y-1 rounded-md border border-warning/40 bg-warning/10 py-2 pl-8 pr-4 text-sm text-foreground">
                {plano.avisos.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            )}
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wide text-muted">
                    <th className="px-3 py-2 font-medium">Aluno no relatório</th>
                    <th className="px-3 py-2 text-right font-medium">Trilhas</th>
                    <th className="px-3 py-2 text-right font-medium">Novas / alt. / saíram</th>
                    <th className="px-3 py-2 font-medium">Vínculo</th>
                    <th className="px-3 py-2 font-medium">Colaborador no HCM</th>
                  </tr>
                </thead>
                <tbody>
                  {plano.alunos.map((a) => (
                    <tr key={a.chave} className="border-t border-border align-top">
                      <td className="px-3 py-2 text-foreground">{a.nome}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {a.certificadas}/{a.trilhas}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-muted">
                        {a.novas} / {a.alteradas} / {a.removidas}
                      </td>
                      <td className="px-3 py-2">
                        <Selo texto={SELO_VINCULO[a.vinculo].texto + (a.confianca === "media" ? " (conferir)" : "")} tone={a.confianca === "media" ? "warning" : SELO_VINCULO[a.vinculo].tone} />
                        {a.motivo && <div className="mt-1 text-[11px] text-muted">{a.motivo}</div>}
                      </td>
                      <td className="min-w-[300px] px-3 py-2">
                        <SelectBuscavel<string>
                          opcoes={opcoesPlano}
                          valor={a.colaborador?.chave ?? (a.vinculo === "sem_vinculo" ? SEM_VINCULO : null)}
                          onChange={(v) => trocarVinculo(a.chave, v)}
                          placeholder="Escolha o colaborador"
                          textoVazio="Nenhum colaborador encontrado"
                          placeholderBusca="Buscar por nome..."
                          desabilitado={ocupado != null}
                        />
                        {a.colaborador?.demitido && <div className="mt-1 text-[11px] text-warning">Desligado no HCM</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {semMudanca && <span className="mr-auto text-sm text-muted">Nada muda nas certificações; confirmar só grava os vínculos e o registro da importação.</span>}
              <button type="button" className={classeBotaoSecundario} onClick={cancelar} disabled={ocupado != null}>
                Cancelar
              </button>
              <button type="button" className={classeBotaoPrimario} onClick={confirmar} disabled={ocupado != null}>
                {ocupado === "gravando" ? "Gravando…" : "Confirmar importação"}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="mb-6">
        <h2 className="mb-2 text-base font-semibold text-foreground">Importações</h2>
        {historico.length === 0 ? (
          <p className="text-sm text-muted">Nenhuma importação ainda.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-muted">
                  <th className="px-3 py-2 font-medium">Importado em</th>
                  <th className="px-3 py-2 font-medium">Por</th>
                  <th className="px-3 py-2 font-medium">Arquivo</th>
                  <th className="px-3 py-2 font-medium">Emitido em</th>
                  <th className="px-3 py-2 text-right font-medium">Alunos</th>
                  <th className="px-3 py-2 text-right font-medium">Trilhas</th>
                  <th className="px-3 py-2 text-right font-medium">Novas</th>
                  <th className="px-3 py-2 text-right font-medium">Alteradas</th>
                  <th className="px-3 py-2 text-right font-medium">Saíram</th>
                </tr>
              </thead>
              <tbody>
                {historico.map((i) => (
                  <tr key={i.id} className="border-t border-border">
                    <td className="px-3 py-2 font-mono tabular-nums">{fmtDataHora(i.importadoEm)}</td>
                    <td className="px-3 py-2">{i.importadoPorNome ?? "—"}</td>
                    <td className="max-w-xs truncate px-3 py-2 text-muted" title={i.arquivo}>
                      {i.arquivo}
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums">{i.emitidoEm ? fmtDataHora(i.emitidoEm) : "—"}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.alunos}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.certificacoes}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.novas}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.alteradas}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{i.removidas}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-1 text-base font-semibold text-foreground">Alunos e vínculo com o HCM</h2>
        <p className="mb-2 text-sm text-muted">Quem não tem vínculo aparece primeiro. Sem vínculo, as certificações da pessoa não entram nos filtros por empresa, filial ou cargo do painel.</p>
        {alunos.length === 0 ? (
          <p className="text-sm text-muted">Nenhum aluno importado ainda.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border bg-surface">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-muted">
                  <th className="px-3 py-2 font-medium">Aluno</th>
                  <th className="px-3 py-2 text-right font-medium">Certificadas / trilhas</th>
                  <th className="px-3 py-2 font-medium">Origem do vínculo</th>
                  <th className="px-3 py-2 font-medium">Colaborador no HCM</th>
                </tr>
              </thead>
              <tbody>
                {alunos.map((a) => (
                  <tr key={a.id} className="border-t border-border align-top">
                    <td className="px-3 py-2 text-foreground">
                      {a.nome}
                      {a.demitido && <div className="text-[11px] text-warning">Desligado no HCM</div>}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {a.certificadas}/{a.trilhas}
                    </td>
                    <td className="px-3 py-2 text-muted">{a.vinculoOrigem === "manual" ? "Escolhido" : a.vinculoOrigem === "automatico" ? "Sugestão do nome" : a.vinculoOrigem ?? "—"}</td>
                    <td className="min-w-[300px] px-3 py-2">
                      <SelectBuscavel<string>
                        opcoes={opcoesHcm}
                        valor={a.chaveColaborador ?? SEM_VINCULO}
                        onChange={(v) => vincularGravado(a, v)}
                        placeholder="Escolha o colaborador"
                        textoVazio="Nenhum colaborador encontrado"
                        placeholderBusca="Buscar por nome..."
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
