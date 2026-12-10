import axios from "axios";
import { useEffect, useState } from "react";
import { classeBotaoPrimario, classeBotaoSecundario } from "../../components/gestao5s/campos";
import { Modal } from "../../components/ui/Modal";
import { mensagemDe } from "./comum";
import { AvisoFechavel } from "../../components/ui/AvisoFechavel";

// Gestão de Bonificação › Processos › Importar indicadores: lê o JSON gerado por "Exportar indicadores" (indicadores com regras por vigência e faixas) e o aplica ao
// processo aberto. A cada arquivo/modo o servidor SIMULA (POST ... simular: true) e a tela mostra o que vai acontecer; nada é gravado até confirmar. As travas do
// histórico (regra já paga, indicador com resultados) são do servidor e voltam como avisos.

type Modo = "mesclar" | "substituir";

interface Resumo {
  indicadoresCriados: number;
  indicadoresAtualizados: number;
  indicadoresExcluidos: number;
  indicadoresInativados: number;
  regrasCriadas: number;
  regrasAtualizadas: number;
  regrasExcluidas: number;
  semMudanca: number;
}
interface Previa {
  resumo: Resumo;
  avisos: string[];
}

const rotuloContagem = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;

/** Linhas do resumo ("2 indicadores criados · 1 regra atualizada"), só o que não é zero. */
export function linhasDoResumo(r: Resumo): string[] {
  const indicadores = [
    r.indicadoresCriados && rotuloContagem(r.indicadoresCriados, "indicador criado", "indicadores criados"),
    r.indicadoresAtualizados && rotuloContagem(r.indicadoresAtualizados, "indicador atualizado", "indicadores atualizados"),
    r.indicadoresExcluidos && rotuloContagem(r.indicadoresExcluidos, "indicador excluído", "indicadores excluídos"),
    r.indicadoresInativados && rotuloContagem(r.indicadoresInativados, "indicador inativado", "indicadores inativados"),
  ].filter(Boolean) as string[];
  const regras = [
    r.regrasCriadas && rotuloContagem(r.regrasCriadas, "regra criada", "regras criadas"),
    r.regrasAtualizadas && rotuloContagem(r.regrasAtualizadas, "regra atualizada", "regras atualizadas"),
    r.regrasExcluidas && rotuloContagem(r.regrasExcluidas, "regra excluída", "regras excluídas"),
  ].filter(Boolean) as string[];
  const linhas: string[] = [];
  if (indicadores.length) linhas.push(indicadores.join(" · "));
  if (regras.length) linhas.push(regras.join(" · "));
  if (r.semMudanca) linhas.push(`${rotuloContagem(r.semMudanca, "regra já estava igual", "regras já estavam iguais")}`);
  return linhas;
}

const haMudanca = (r: Resumo) => r.indicadoresCriados + r.indicadoresAtualizados + r.indicadoresExcluidos + r.indicadoresInativados + r.regrasCriadas + r.regrasAtualizadas + r.regrasExcluidas > 0;

export function ImportarIndicadoresModal({ processoId, processoNome, onFechar, onImportado }: { processoId: number; processoNome: string; onFechar: () => void; onImportado: (mensagem: string) => void }) {
  const [nomeArquivo, setNomeArquivo] = useState("");
  const [origem, setOrigem] = useState<string | null>(null);
  const [indicadores, setIndicadores] = useState<unknown[] | null>(null);
  const [modo, setModo] = useState<Modo>("mesclar");
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [simulando, setSimulando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function lerArquivo(arquivo: File) {
    setNomeArquivo(arquivo.name);
    setIndicadores(null);
    setPrevia(null);
    setOrigem(null);
    setErro(null);
    try {
      const doc = JSON.parse(await arquivo.text()) as { processo?: unknown; indicadores?: unknown };
      if (!Array.isArray(doc.indicadores) || doc.indicadores.length === 0) throw new Error('O arquivo não tem a lista "indicadores".');
      setOrigem(typeof doc.processo === "string" ? doc.processo : null);
      setIndicadores(doc.indicadores);
    } catch (e) {
      setErro(e instanceof SyntaxError ? "O arquivo não é um JSON válido." : e instanceof Error ? e.message : "Arquivo inválido");
    }
  }

  // Simula a cada arquivo/modo: o servidor devolve o que criaria, atualizaria, excluiria ou ignoraria.
  useEffect(() => {
    if (!indicadores) return;
    let cancelado = false;
    setSimulando(true);
    setPrevia(null);
    setErro(null);
    axios
      .post<Previa>(`/api/bonificacao/processos/${processoId}/importar`, { modo, indicadores, simular: true })
      .then(({ data }) => !cancelado && setPrevia({ resumo: data.resumo, avisos: data.avisos }))
      .catch((e) => !cancelado && setErro(mensagemDe(e, "Não foi possível conferir o arquivo")))
      .finally(() => !cancelado && setSimulando(false));
    return () => {
      cancelado = true;
    };
  }, [indicadores, modo, processoId]);

  function importar() {
    if (!indicadores) return;
    setEnviando(true);
    setErro(null);
    axios
      .post<Previa & { aplicado: boolean }>(`/api/bonificacao/processos/${processoId}/importar`, { modo, indicadores })
      .then(({ data }) => onImportado(`Indicadores importados em "${processoNome}": ${linhasDoResumo(data.resumo).join("; ") || "nada mudou"}.`))
      .catch((e) => setErro(mensagemDe(e, "Não foi possível importar")))
      .finally(() => setEnviando(false));
  }

  return (
    <Modal open onClose={onFechar} title={`Importar indicadores · ${processoNome}`} fecharPorFora={false}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          Arquivo no formato do <b>Exportar indicadores</b>. O processo recebe os indicadores com suas regras por vigência e faixas; nada é gravado até você confirmar.
        </p>
        <input type="file" accept="application/json,.json" aria-label="Arquivo de indicadores (JSON)" onChange={(e) => e.target.files?.[0] && lerArquivo(e.target.files[0])} className="text-sm" />
        {nomeArquivo && indicadores && (
          <p className="text-foreground">
            <b>{nomeArquivo}</b>: {indicadores.length} indicador{indicadores.length === 1 ? "" : "es"}
            {origem ? ` (exportado de "${origem}")` : ""}.
          </p>
        )}
        <fieldset className="flex flex-col gap-1.5 text-foreground">
          <legend className="mb-1 text-xs text-muted">O que fazer com os indicadores que o processo já tem</legend>
          <label className="flex items-start gap-2">
            <input type="radio" name="modo-importar-indicadores" className="mt-1" checked={modo === "mesclar"} onChange={() => setModo("mesclar")} />
            <span>
              <b>Mesclar</b>: cria o que falta e atualiza o que tem a mesma chave (regras casam pelo início da vigência). Não apaga nada.
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="modo-importar-indicadores" className="mt-1" checked={modo === "substituir"} onChange={() => setModo("substituir")} />
            <span>
              <b>Substituir</b>: além de mesclar, tira do processo o que não está no arquivo. Indicador com resultados é <b>inativado</b> (não excluído) e regra já usada em fechamento fechado é mantida.
            </span>
          </label>
        </fieldset>

        {simulando && <p className="text-muted">Conferindo o arquivo…</p>}
        {previa && (
          <div className="rounded-md border border-border bg-surface-2 p-3" aria-live="polite">
            <p className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-muted">O que vai acontecer</p>
            {haMudanca(previa.resumo) ? (
              <ul className="list-disc pl-5 text-foreground">
                {linhasDoResumo(previa.resumo).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            ) : (
              <p className="text-foreground">O processo já está igual ao arquivo: nada a gravar.</p>
            )}
            {previa.avisos.length > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[12.5px] text-warning">
                {previa.avisos.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {erro && (
          <AvisoFechavel className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive" role="alert">
            {erro}
          </AvisoFechavel>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={classeBotaoSecundario} onClick={onFechar}>
            Cancelar
          </button>
          <button type="button" className={classeBotaoPrimario} disabled={!previa || !haMudanca(previa.resumo) || simulando || enviando} onClick={importar}>
            {enviando ? "Importando…" : modo === "substituir" ? "Substituir e importar" : "Importar"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
