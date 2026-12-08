import { vigenciaSobreposta, type FaixaRegra } from "./bonificacao";

// Importação dos indicadores de um processo (08/12/2026, pedido do Vitor). O arquivo (JSON, o mesmo da exportação) traz os indicadores com suas regras por
// vigência; este módulo só PLANEJA: compara o arquivo com o que o processo já tem e devolve as operações, os avisos e o resumo, sem tocar no banco. A rota
// aplica as operações numa transação (ou só devolve o plano, na simulação que a tela faz antes de confirmar).
//
// Casamento: indicador pela `chave` e regra pelo início da vigência. Modos (como na Rentabilidade):
//   - "mesclar": cria os que faltam e atualiza os que casam; nunca apaga nada;
//   - "substituir": além de mesclar, tira do processo o que não está no arquivo, respeitando o histórico: indicador com resultados é INATIVADO (não apagado) e
//     regra usada em fechamento fechado é mantida; os dois viram aviso.
// Travas que protegem o que já foi pago (mesmas das telas): regra usada em fechamento FECHADO só muda vigência final e observação; indicador com resultados
// não muda de fonte, unidade nem sentido (o indicador inteiro é ignorado, com aviso); vigências de um indicador nunca se cruzam (a regra que cruzaria é ignorada).

export type ModoImportacao = "mesclar" | "substituir";

export interface RegraDados {
  vigenciaInicio: Date;
  vigenciaFim: Date | null;
  valorBase: number;
  idadeMeses: number | null;
  observacao: string | null;
  faixas: FaixaRegra[];
}
export interface IndicadorDados {
  chave: string;
  nome: string;
  descricao: string | null;
  fonte: string;
  unidade: string;
  sentido: string;
  ordem: number;
  ativo: boolean;
}
export interface IndicadorArquivo extends IndicadorDados {
  regras: RegraDados[];
}
export interface RegraExistente extends RegraDados {
  id: number;
  /** Já foi usada num fechamento FECHADO: o valor pago não pode mudar por baixo. */
  usadaEmFechado: boolean;
}
export interface IndicadorExistente extends IndicadorDados {
  id: number;
  resultados: number;
  regras: RegraExistente[];
}

export type Operacao =
  | { tipo: "criarIndicador"; indicador: IndicadorArquivo }
  | { tipo: "atualizarIndicador"; id: number; dados: IndicadorDados }
  | { tipo: "excluirIndicador"; id: number; chave: string }
  | { tipo: "inativarIndicador"; id: number; chave: string }
  | { tipo: "criarRegra"; indicadorId: number; chave: string; regra: RegraDados }
  | { tipo: "atualizarRegra"; id: number; chave: string; regra: RegraDados }
  | { tipo: "excluirRegra"; id: number; chave: string; inicio: string };

export interface ResumoImportacao {
  indicadoresCriados: number;
  indicadoresAtualizados: number;
  indicadoresExcluidos: number;
  indicadoresInativados: number;
  regrasCriadas: number;
  regrasAtualizadas: number;
  regrasExcluidas: number;
  semMudanca: number;
}
export interface PlanoImportacao {
  operacoes: Operacao[];
  avisos: string[];
  resumo: ResumoImportacao;
}

const dia = (d: Date) => d.toISOString().slice(0, 10);
const centavos = (v: number) => Math.round(v * 100);

/** O que decide o valor pago (vigência inicial, valor base, idade e faixas); vigência final e observação ficam de fora (podem mudar mesmo depois de usada). */
function mesmoNucleo(a: RegraDados, b: RegraDados): boolean {
  return dia(a.vigenciaInicio) === dia(b.vigenciaInicio) && centavos(a.valorBase) === centavos(b.valorBase) && a.idadeMeses === b.idadeMeses && JSON.stringify(a.faixas) === JSON.stringify(b.faixas);
}
function mesmaRegra(a: RegraDados, b: RegraDados): boolean {
  return mesmoNucleo(a, b) && (a.vigenciaFim ? dia(a.vigenciaFim) : null) === (b.vigenciaFim ? dia(b.vigenciaFim) : null) && (a.observacao ?? null) === (b.observacao ?? null);
}
const CAMPOS_INDICADOR: (keyof IndicadorDados)[] = ["nome", "descricao", "fonte", "unidade", "sentido", "ordem", "ativo"];
const textoPeriodo = (r: RegraDados) => `${dia(r.vigenciaInicio)}${r.vigenciaFim ? ` a ${dia(r.vigenciaFim)}` : " em diante"}`;

export function planejarImportacao(existentes: IndicadorExistente[], arquivo: IndicadorArquivo[], modo: ModoImportacao): PlanoImportacao {
  const operacoes: Operacao[] = [];
  const avisos: string[] = [];
  const resumo: ResumoImportacao = { indicadoresCriados: 0, indicadoresAtualizados: 0, indicadoresExcluidos: 0, indicadoresInativados: 0, regrasCriadas: 0, regrasAtualizadas: 0, regrasExcluidas: 0, semMudanca: 0 };
  const porChave = new Map(existentes.map((e) => [e.chave, e]));
  const chavesDoArquivo = new Set(arquivo.map((a) => a.chave));

  for (const f of arquivo) {
    const e = porChave.get(f.chave);
    if (!e) {
      operacoes.push({ tipo: "criarIndicador", indicador: f });
      resumo.indicadoresCriados++;
      resumo.regrasCriadas += f.regras.length;
      continue;
    }
    if ((e.fonte !== f.fonte || e.unidade !== f.unidade || e.sentido !== f.sentido) && e.resultados > 0) {
      avisos.push(`Indicador "${f.chave}": já tem resultados apurados e a fonte, a unidade ou o sentido do arquivo é diferente; o indicador foi ignorado`);
      continue;
    }

    const mudou = CAMPOS_INDICADOR.some((c) => e[c] !== f[c]);
    if (mudou) {
      operacoes.push({ tipo: "atualizarIndicador", id: e.id, dados: { chave: e.chave, nome: f.nome, descricao: f.descricao, fonte: f.fonte, unidade: f.unidade, sentido: f.sentido, ordem: f.ordem, ativo: f.ativo } });
      resumo.indicadoresAtualizados++;
    }

    // Vigências que sobrevivem (para a checagem de cruzamento): começa com as do processo e vai refletindo o que o plano faz.
    const vivas = new Map<number, { id: number; inicio: Date; fim: Date | null }>(e.regras.map((r) => [r.id, { id: r.id, inicio: r.vigenciaInicio, fim: r.vigenciaFim }]));
    const noArquivo = new Set(f.regras.map((r) => dia(r.vigenciaInicio)));

    if (modo === "substituir") {
      for (const r of e.regras) {
        if (noArquivo.has(dia(r.vigenciaInicio))) continue;
        if (r.usadaEmFechado) {
          avisos.push(`Indicador "${f.chave}": a regra de ${textoPeriodo(r)} não está no arquivo, mas já foi usada em fechamento fechado; foi mantida`);
          continue;
        }
        operacoes.push({ tipo: "excluirRegra", id: r.id, chave: f.chave, inicio: dia(r.vigenciaInicio) });
        vivas.delete(r.id);
        resumo.regrasExcluidas++;
      }
    }

    let proximoTemporario = -1;
    for (const r of [...f.regras].sort((a, b) => a.vigenciaInicio.getTime() - b.vigenciaInicio.getTime())) {
      const atual = e.regras.find((x) => dia(x.vigenciaInicio) === dia(r.vigenciaInicio));
      if (!atual) {
        if (vigenciaSobreposta([...vivas.values()], { inicio: r.vigenciaInicio, fim: r.vigenciaFim })) {
          avisos.push(`Indicador "${f.chave}": a regra de ${textoPeriodo(r)} cruza com outra vigência do indicador; foi ignorada`);
          continue;
        }
        operacoes.push({ tipo: "criarRegra", indicadorId: e.id, chave: f.chave, regra: r });
        vivas.set(proximoTemporario, { id: proximoTemporario, inicio: r.vigenciaInicio, fim: r.vigenciaFim });
        proximoTemporario--;
        resumo.regrasCriadas++;
        continue;
      }
      if (mesmaRegra(atual, r)) {
        resumo.semMudanca++;
        continue;
      }
      if (atual.usadaEmFechado && !mesmoNucleo(atual, r)) {
        avisos.push(`Indicador "${f.chave}": a regra de ${textoPeriodo(atual)} já foi usada em fechamento fechado; só a vigência final e a observação podem mudar, então ela foi ignorada`);
        continue;
      }
      if (vigenciaSobreposta([...vivas.values()], { id: atual.id, inicio: r.vigenciaInicio, fim: r.vigenciaFim })) {
        avisos.push(`Indicador "${f.chave}": a regra de ${textoPeriodo(r)} cruza com outra vigência do indicador; foi ignorada`);
        continue;
      }
      operacoes.push({ tipo: "atualizarRegra", id: atual.id, chave: f.chave, regra: r });
      vivas.set(atual.id, { id: atual.id, inicio: r.vigenciaInicio, fim: r.vigenciaFim });
      resumo.regrasAtualizadas++;
    }
  }

  if (modo === "substituir") {
    for (const e of existentes) {
      if (chavesDoArquivo.has(e.chave)) continue;
      if (e.resultados === 0) {
        operacoes.push({ tipo: "excluirIndicador", id: e.id, chave: e.chave });
        resumo.indicadoresExcluidos++;
      } else if (e.ativo) {
        operacoes.push({ tipo: "inativarIndicador", id: e.id, chave: e.chave });
        resumo.indicadoresInativados++;
        avisos.push(`Indicador "${e.chave}": não está no arquivo, mas já tem resultados apurados; foi inativado em vez de excluído`);
      } else {
        avisos.push(`Indicador "${e.chave}": não está no arquivo, mas já tem resultados apurados; foi mantido (já estava inativo)`);
      }
    }
  }

  return { operacoes, avisos, resumo };
}

/** Houve alguma mudança a gravar? */
export const planoTemMudanca = (p: PlanoImportacao) => p.operacoes.length > 0;
