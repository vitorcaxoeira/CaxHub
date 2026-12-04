import { FiltroRh } from "./filtros";
import { detalheFolha, folha } from "./folha";
import { absenteismo, detalheIndicadorAbsenteismo } from "./absenteismo";
import { detalhePonto, ponto } from "./ponto";
import { detalheIndicadorTurnover, turnover } from "./turnover";
import { detalheRescisoes, rescisoes } from "./rescisoes";
import { exigirMes, horas, noMes, numBr, OrigemDoIndicador, PassoDaConta, PedidoDeDetalhe, pct, respostaDeOrigem, rotuloMes } from "./comum";

// DRE de RH: uma matriz mês a mês (colunas) por indicador (linhas), montada com as mesmas funções das
// telas, para o número da DRE ser exatamente o da tela correspondente. Cada linha diz como o total é
// obtido (soma, média ou razão), porque somar índices é errado.

export type TipoLinha = "moeda" | "horas" | "percentual" | "quantidade";
export type TotalDe = "soma" | "ultimo" | "razao";

export const INDICADORES_DRE = [
  "folhaBruta", "folhaDescontos", "folhaLiquida", "folhaColaboradores", "folhaCustoMedio", "horasTrabalhadas", "horasExtras", "pctExtras",
  "horasAusencia", "indiceAbsenteismo", "headcountFim", "admissoes", "desligamentos", "turnover", "rescisoes", "proventosRescisao",
] as const;

export type OrigemDre = (typeof INDICADORES_DRE)[number];

export interface LinhaDre {
  /** de onde a linha vem: é o `indicador` do detalhe de origem */
  origem: OrigemDre;
  grupo: string;
  rotulo: string;
  tipo: TipoLinha;
  /** valores por mês (AAAA-MM); null = sem dado naquele mês */
  valores: Record<string, number | null>;
  total: number | null;
  totalDe: TotalDe;
}

export async function dre(f: FiltroRh, individual: boolean) {
  const [fo, ab, po, tu, re] = await Promise.all([folha(f, individual), absenteismo(f, individual), ponto(f, individual), turnover(f, individual), rescisoes(f, individual)]);

  const meses = tu.meses.map((m) => ({ mes: m.mes, rotulo: m.rotulo }));
  const chaves = meses.map((m) => m.mes);

  const serie = <T>(lista: T[], chave: (x: T) => string, valor: (x: T) => number | null, padrao: number | null = null): Record<string, number | null> => {
    const mapa = new Map(lista.map((x) => [chave(x), valor(x)]));
    return Object.fromEntries(chaves.map((m) => [m, mapa.get(m) ?? padrao]));
  };
  const somar = (v: Record<string, number | null>) => {
    const nums = Object.values(v).filter((x): x is number => x != null);
    return nums.length ? Math.round(nums.reduce((s, x) => s + x, 0) * 100) / 100 : null;
  };
  const ultimo = (v: Record<string, number | null>) => {
    for (let i = chaves.length - 1; i >= 0; i--) if (v[chaves[i]] != null) return v[chaves[i]];
    return null;
  };

  const folhaMes = (campo: "bruto" | "descontos" | "liquido" | "custoMedio" | "colaboradores") =>
    serie(fo.evolucao, (x) => x.comp, (x) => x[campo] ?? null);
  const abMes = (campo: "horasTrabalhadas" | "horasAusencia" | "indice") => serie(ab.evolucao, (x) => x.mes, (x) => x[campo]);
  const poMes = (campo: "horasExtrasPagas" | "creditoNoBanco" | "pctDasHorasTrabalhadas") => serie(po.evolucao, (x) => x.mes, (x) => x[campo]);
  const tuMes = (campo: "headcountFim" | "admissoes" | "desligamentos" | "turnover") => serie(tu.meses, (x) => x.mes, (x) => x[campo]);
  // Mês sem rescisão é zero (contagem verdadeira), não "sem dado".
  const reMes = (campo: "qtd" | "proventos") => serie(re.evolucao, (x) => x.mes, (x) => x[campo], 0);

  const horasExtrasTotais = Object.fromEntries(chaves.map((m) => {
    const a = poMes("horasExtrasPagas")[m];
    const b = poMes("creditoNoBanco")[m];
    return [m, a == null && b == null ? null : Math.round(((a ?? 0) + (b ?? 0)) * 10) / 10];
  })) as Record<string, number | null>;

  const linha = (origem: OrigemDre, grupo: string, rotulo: string, tipo: TipoLinha, valores: Record<string, number | null>, totalDe: TotalDe, total?: number | null): LinhaDre => ({
    origem, grupo, rotulo, tipo, valores, totalDe,
    total: total !== undefined ? total : totalDe === "soma" ? somar(valores) : totalDe === "ultimo" ? ultimo(valores) : null,
  });

  const linhas: LinhaDre[] = [
    linha("folhaBruta", "Folha de pagamento", "Folha bruta", "moeda", folhaMes("bruto"), "soma"),
    linha("folhaDescontos", "Folha de pagamento", "Descontos", "moeda", folhaMes("descontos"), "soma"),
    linha("folhaLiquida", "Folha de pagamento", "Folha líquida", "moeda", folhaMes("liquido"), "soma"),
    linha("folhaColaboradores", "Folha de pagamento", "Colaboradores na folha", "quantidade", folhaMes("colaboradores"), "ultimo"),
    linha("folhaCustoMedio", "Folha de pagamento", "Custo médio por colaborador", "moeda", folhaMes("custoMedio"), "razao", null),
    linha("horasTrabalhadas", "Jornada", "Horas trabalhadas", "horas", abMes("horasTrabalhadas"), "soma"),
    linha("horasExtras", "Jornada", "Horas extras (pagas + crédito de banco)", "horas", horasExtrasTotais, "soma"),
    linha("pctExtras", "Jornada", "Horas extras sobre trabalhadas", "percentual", poMes("pctDasHorasTrabalhadas"), "razao", pct(po.kpis.totalDeExtras, ab.kpis.horasTrabalhadas, 1)),
    linha("horasAusencia", "Jornada", "Horas de ausência", "horas", abMes("horasAusencia"), "soma"),
    linha("indiceAbsenteismo", "Jornada", "Índice de absenteísmo", "percentual", abMes("indice"), "razao", ab.kpis.indice),
    linha("headcountFim", "Quadro", "Headcount no fim do mês", "quantidade", tuMes("headcountFim"), "ultimo"),
    linha("admissoes", "Quadro", "Admissões", "quantidade", tuMes("admissoes"), "soma"),
    linha("desligamentos", "Quadro", "Desligamentos", "quantidade", tuMes("desligamentos"), "soma"),
    linha("turnover", "Quadro", "Turnover", "percentual", tuMes("turnover"), "razao", tu.kpis.turnover),
    linha("rescisoes", "Rescisões", "Rescisões calculadas", "quantidade", reMes("qtd"), "soma"),
    linha("proventosRescisao", "Rescisões", "Proventos pagos em rescisões", "moeda", reMes("proventos"), "soma"),
  ];

  // Custo médio do período = bruto total ÷ soma dos colaboradores-mês (média ponderada).
  const custo = linhas.find((l) => l.rotulo === "Custo médio por colaborador");
  const colabMes = Object.values(folhaMes("colaboradores")).filter((x): x is number => x != null);
  if (custo) custo.total = colabMes.length && colabMes.reduce((s, x) => s + x, 0) ? Math.round(fo.totaisDoPeriodo.bruto / colabMes.reduce((s, x) => s + x, 0)) : null;

  return {
    periodo: { de: f.de, ate: f.ate },
    meses,
    linhas,
    definicoes: {
      totais: "Fluxos (folha, horas, admissões, rescisões) somam; headcount mostra o último mês; índices são recalculados sobre o período, não somados.",
      origem: "Cada linha vem da tela correspondente: Folha, Absenteísmo, Ponto, Turnover e Rescisões.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem: GET /rh/dre/detalhe?indicador=<origem da linha>&mes=AAAA-MM (sem mes: o total do período). Cada célula abre o
// detalhe da tela de onde a linha vem.
// ---------------------------------------------------------------------------------------------

type LinhaDeOrigem = { centroCusto: string; data?: string; minutos?: number; codsit?: number };
type Origem = OrigemDoIndicador<LinhaDeOrigem>;
type Fonte = (f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) => Promise<object>;

/** O total de uma linha de horas na DRE é a soma dos meses já arredondados, não o arredondamento da soma: a conta mostra essa soma.
 * `parcelas` separa o que cada mês arredonda por conta própria (nas extras, pagas e crédito de banco). */
function somaDosMeses(o: Origem, parcelas: ((l: LinhaDeOrigem) => boolean)[]): Origem {
  const meses = [...new Set(o.linhas.map((l) => l.data!.slice(0, 7)))].sort();
  const umaCasa = (v: number) => Math.round(v * 10) / 10;
  const porMes = meses.map((mes) => ({
    mes,
    valor: umaCasa(parcelas.reduce((s, p) => s + horas(o.linhas.filter((l) => l.data!.startsWith(mes) && p(l)).reduce((x, l) => x + l.minutos!, 0)), 0)),
  }));
  const valor = Math.round(porMes.reduce((s, m) => s + m.valor, 0) * 100) / 100;
  const conta: PassoDaConta[] = porMes.map((m) => ({ rotulo: rotuloMes(m.mes), conta: `${numBr(m.valor)} h` }));
  conta.push({ rotulo: "Total", conta: `soma dos meses = ${numBr(valor)} h` });
  return { ...o, valor, conta };
}

const PAGAS = (l: LinhaDeOrigem) => [16, 66, 301, 302, 303, 304].includes(l.codsit!);

export async function detalheDre(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const origem = p.indicador as OrigemDre;
  const mes = p.mes;
  const recorte = mes ? noMes(f, mes) : f;
  // A fonte é sempre chamada com os nomes; quem não vê o individual recebe o agrupado montado aqui, no fim.
  const de = async (fonte: Fonte, filtro: FiltroRh, indicador: string, doMes?: string) =>
    (await fonte(filtro, { indicador, mes: doMes }, true)) as unknown as Origem;
  const devolver = (o: Origem, somas: string[] = []) =>
    respostaDeOrigem<LinhaDeOrigem>(mes ? { ...o, subtitulo: rotuloMes(mes) } : o, individual, "centroCusto", somas as (keyof LinhaDeOrigem)[]);

  switch (origem) {
    case "folhaBruta": return devolver(await de(detalheFolha, recorte, "mensalBruto"), ["valor"]);
    case "folhaDescontos": return devolver(await de(detalheFolha, recorte, "mensalDescontos"), ["valor"]);
    case "folhaLiquida": return devolver(await de(detalheFolha, recorte, "mensalLiquido"), ["valor"]);
    // A coluna do período é o último mês com folha: a tela manda o mês.
    case "folhaColaboradores": { exigirMes(p); return devolver(await de(detalheFolha, recorte, "colaboradores"), ["bruto"]); }
    case "folhaCustoMedio": return mes ? devolver(await de(detalheFolha, recorte, "custoMedio"), ["bruto"]) : devolver(await de(detalheFolha, f, "custoMedioPeriodo"), ["valor"]);
    case "horasTrabalhadas":
    case "horasAusencia": {
      const o = await de(detalheIndicadorAbsenteismo, recorte, origem === "horasTrabalhadas" ? "trabalhadas" : "horasAusencia");
      return devolver(mes ? o : somaDosMeses(o, [() => true]), ["horas"]);
    }
    case "horasExtras": {
      const o = await de(detalhePonto, recorte, "totalExtras");
      const total = somaDosMeses(o, [PAGAS, (l) => !PAGAS(l)]);
      // Pagas e crédito são arredondados cada um antes de somar, como nas células.
      return devolver(total, ["horas"]);
    }
    case "pctExtras": return devolver(await de(detalhePonto, f, mes ? "pctExtras" : "pctExtrasPeriodo", mes), ["horas"]);
    case "indiceAbsenteismo": return devolver(await de(detalheIndicadorAbsenteismo, f, mes ? "mes" : "indice", mes), ["horas"]);
    case "headcountFim": { exigirMes(p); return devolver(await de(detalheIndicadorTurnover, recorte, "headcountFim")); }
    case "admissoes": return devolver(await de(detalheIndicadorTurnover, recorte, "admissoes"));
    case "desligamentos": return devolver(await de(detalheIndicadorTurnover, recorte, "desligamentos"));
    case "turnover": return devolver(await de(detalheIndicadorTurnover, f, mes ? "mes" : "turnover", mes));
    case "rescisoes": return devolver(await de(detalheRescisoes, recorte, "rescisoes"), ["proventos", "descontos"]);
    default: return devolver(await de(detalheRescisoes, recorte, "proventos"), ["proventos", "descontos"]);
  }
}
