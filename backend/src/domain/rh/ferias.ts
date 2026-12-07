import { Prisma } from "@prisma/client";
import {
  arred, consulta, dataBr, exigirGrupo, nomeVisivel, num, numBr, PassoDaConta, PedidoDeDetalhe, PedidoInvalido, pessoasEm, respostaDeOrigem, rotuladorDeCentro,
  rotuloMes, somaDe, suprimir,
} from "./comum";
import { condicoesColaborador, FiltroRh, somarMeses } from "./filtros";

// Férias. Um período aquisitivo (R040PER) fica "aberto" (SitPer 0) até ser quitado. O colaborador só
// tem direito a gozar depois que o período completa (FimPer); a empresa precisa conceder até o limite
// de concessão (LimCon). Passou do limite com saldo = férias vencidas, risco de pagamento em dobro
// (CLT art. 137).
//
//   Em aquisição       período ainda não completou (FimPer depois da data de referência)
//   No prazo           completo, com saldo, limite de concessão a mais de 120 dias
//   A vencer           limite entre 0 e 120 dias (separado em até 60 e 61 a 120)
//   Vencidas           limite já passou e ainda há saldo de dias
// Estimativa do passivo (só papel rh): cada dia vencido custa o salário diário + 1/3, a mais, porque
// a dobra paga o período de novo. É uma ordem de grandeza para priorização, não provisão contábil.

const FAIXAS = [
  { chave: "vencida", rotulo: "Vencidas (risco de dobra)" },
  { chave: "vence60", rotulo: "A vencer em até 60 dias" },
  { chave: "vence120", rotulo: "A vencer em 61 a 120 dias" },
  { chave: "noPrazo", rotulo: "No prazo" },
  { chave: "aquisicao", rotulo: "Em aquisição" },
];

interface Periodo {
  numemp: number; tipcol: number; numcad: number; nome: string; ccu: string | null; iniper: Date; fimper: Date; limcon: Date;
  saldo: number; valsal: number | null; classe: string;
}

/** Períodos aquisitivos em aberto, com saldo, de quem está ativo, classificados na data `ate`. */
function periodosEmAberto(cond: Prisma.Sql, ate: string): Promise<Periodo[]> {
  return consulta<Periodo>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.codccu AS ccu, p.iniper, p.fimper, p.limcon,
           p.qtdsld::float8 AS saldo, c.valsal::float8 AS valsal,
           CASE WHEN p.fimper > ${ate}::date THEN 'aquisicao'
                WHEN p.limcon < ${ate}::date THEN 'vencida'
                WHEN p.limcon <= ${ate}::date + 60 THEN 'vence60'
                WHEN p.limcon <= ${ate}::date + 120 THEN 'vence120'
                ELSE 'noPrazo' END AS classe
    FROM hcm_periodos_ferias p
    JOIN hcm_colaboradores c ON c.numemp = p.numemp AND c.tipcol = p.tipcol AND c.numcad = p.numcad
    WHERE ${cond} AND c.sitafa <> 7 AND c.datadm <= ${ate}::date AND p.removido_em_senior IS NULL AND p.sitper = 0 AND p.qtdsld > 0 AND p.iniper <= ${ate}::date
    ORDER BY p.limcon, c.nomfun`);
}

/** Estimativa do que a dobra paga a mais: dias vencidos × salário diário × 4/3. */
const custoDaDobra = (p: { valsal: number | null; saldo: number }) => ((p.valsal ?? 0) / 30) * p.saldo * (1 + 1 / 3);

const DIA_MS = 86_400_000;
const emMs = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

/** Dias do gozo [inicio, fim] (ambos inclusive, AAAA-MM-DD) que caem dentro do período [de, ate]. Zero quando não se encostam. */
export function diasDoGozoNoPeriodo(inicio: string, fim: string, de: string, ate: string): number {
  const a = Math.max(emMs(inicio), emMs(de));
  const b = Math.min(emMs(fim), emMs(ate));
  return b < a ? 0 : Math.round((b - a) / DIA_MS) + 1;
}

/** Um gozo de férias (R040FEM) que encosta no período do filtro. */
export interface GozoNoPeriodo {
  numemp: number; tipcol: number; numcad: number; nome: string | null; centroCusto: string;
  inicio: string; fim: string; dias: number; abono: number; diasNoPeriodo: number; tipo: string;
}

/** Férias programadas ou gozadas que encostam em [f.de, f.ate]. O Senior não preenche o fim (R040FEM.FimFer vem vazio): o gozo termina em
 * início + dias de gozo − 1, e o abono (dias vendidos) não estende o gozo. Não filtra situação do colaborador: quem já saiu também esteve de
 * férias no passado. */
async function feriasNoPeriodo(f: FiltroRh, individual: boolean): Promise<GozoNoPeriodo[]> {
  const centro = await rotuladorDeCentro();
  const linhas = await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string | null; ccu: string | null; inicio: string; fim: string; dias: number; abono: number; tipfer: string | null }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.codccu AS ccu, fe.inifer::text AS inicio,
           (fe.inifer + GREATEST(COALESCE(fe.diafer, 0)::int, 1) - 1)::text AS fim,
           COALESCE(fe.diafer, 0)::float8 AS dias, COALESCE(fe.diaabo, 0)::float8 AS abono, fe.tipfer
    FROM hcm_programacao_ferias fe
    JOIN hcm_colaboradores c ON c.numemp = fe.numemp AND c.tipcol = fe.tipcol AND c.numcad = fe.numcad
    WHERE ${condicoesColaborador(f)} AND fe.removido_em_senior IS NULL AND fe.inifer <= ${f.ate}::date
      AND fe.inifer + GREATEST(COALESCE(fe.diafer, 0)::int, 1) - 1 >= ${f.de}::date
    ORDER BY fe.inifer, c.nomfun`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: nomeVisivel(l.nome, individual), centroCusto: centro(l.ccu),
    inicio: l.inicio, fim: l.fim, dias: l.dias, abono: l.abono, diasNoPeriodo: diasDoGozoNoPeriodo(l.inicio, l.fim, f.de, f.ate),
    tipo: l.tipfer === "C" ? "Coletiva" : "Normal",
  }));
}

export async function ferias(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const ate = f.ate;

  const periodos = await periodosEmAberto(cond, ate);

  const soma = (classe: string) => periodos.filter((p) => p.classe === classe);
  const pessoas = (lista: typeof periodos) => new Set(lista.map((p) => `${p.numemp}|${p.tipcol}|${p.numcad}`)).size;
  const dias = (lista: typeof periodos) => Math.round(lista.reduce((s, p) => s + p.saldo, 0) * 10) / 10;
  const vencidas = soma("vencida");
  const passivo = vencidas.reduce((s, p) => s + custoDaDobra(p), 0);

  const faixas = FAIXAS.map((fx) => ({ rotulo: fx.rotulo, colaboradores: pessoas(soma(fx.chave)), periodos: soma(fx.chave).length, dias: dias(soma(fx.chave)) }));

  const centro = await rotuladorDeCentro();
  const porCcu = new Map<string, Set<string>>();
  const diasCcu = new Map<string, number>();
  for (const p of vencidas) {
    const rot = centro(p.ccu);
    if (!porCcu.has(rot)) porCcu.set(rot, new Set());
    porCcu.get(rot)!.add(`${p.numemp}|${p.tipcol}|${p.numcad}`);
    diasCcu.set(rot, (diasCcu.get(rot) ?? 0) + p.saldo);
  }

  // Programação: férias marcadas para os próximos 6 meses, e quem está gozando na data.
  const programadas = await consulta<{ mes: string; colaboradores: number; dias: number }>(Prisma.sql`
    SELECT to_char(date_trunc('month', fe.inifer), 'YYYY-MM') AS mes,
           count(DISTINCT (fe.numemp, fe.tipcol, fe.numcad))::int AS colaboradores, COALESCE(sum(fe.diafer), 0)::float8 AS dias
    FROM hcm_programacao_ferias fe
    JOIN hcm_colaboradores c ON c.numemp = fe.numemp AND c.tipcol = fe.tipcol AND c.numcad = fe.numcad
    WHERE ${cond} AND c.sitafa <> 7 AND fe.removido_em_senior IS NULL AND fe.inifer BETWEEN ${ate}::date AND (${somarMeses(ate, 6)}::date)
    GROUP BY 1 ORDER BY 1`);

  const [gozando] = await consulta<{ qtd: number }>(Prisma.sql`
    SELECT count(DISTINCT (fe.numemp, fe.tipcol, fe.numcad))::int AS qtd
    FROM hcm_programacao_ferias fe
    JOIN hcm_colaboradores c ON c.numemp = fe.numemp AND c.tipcol = fe.tipcol AND c.numcad = fe.numcad
    WHERE ${cond} AND c.sitafa <> 7 AND fe.removido_em_senior IS NULL AND fe.inifer <= ${ate}::date AND fe.inifer + GREATEST(COALESCE(fe.diafer, 0)::int, 1) > ${ate}::date`);

  const [saldoTotal] = await consulta<{ dias: number; colaboradores: number }>(Prisma.sql`
    SELECT COALESCE(sum(p.qtdsld), 0)::float8 AS dias, count(DISTINCT (p.numemp, p.tipcol, p.numcad))::int AS colaboradores
    FROM hcm_periodos_ferias p
    JOIN hcm_colaboradores c ON c.numemp = p.numemp AND c.tipcol = p.tipcol AND c.numcad = p.numcad
    WHERE ${cond} AND c.sitafa <> 7 AND p.removido_em_senior IS NULL AND p.sitper = 0 AND p.qtdsld > 0 AND p.fimper <= ${ate}::date`);

  const noPeriodo = await feriasNoPeriodo(f, individual);

  const lista = individual
    ? (() => {
        const porPessoa = new Map<string, { nome: string; periodos: number; dias: number; maisAntigoLimite: Date; salario: number }>();
        for (const p of vencidas) {
          const chave = `${p.numemp}|${p.tipcol}|${p.numcad}`;
          const a = porPessoa.get(chave) ?? { nome: p.nome, periodos: 0, dias: 0, maisAntigoLimite: p.limcon, salario: 0 };
          a.periodos += 1;
          a.dias += p.saldo;
          if (p.limcon < a.maisAntigoLimite) a.maisAntigoLimite = p.limcon;
          a.salario += custoDaDobra(p);
          porPessoa.set(chave, a);
        }
        return [...porPessoa.values()].sort((a, b) => b.dias - a.dias).map((a) => ({
          nome: nomeVisivel(a.nome, true), periodosVencidos: a.periodos, diasVencidos: Math.round(a.dias * 10) / 10,
          limiteMaisAntigo: a.maisAntigoLimite, passivoEstimado: Math.round(a.salario),
        }));
      })()
    : null;

  return {
    referencia: ate,
    periodo: { de: f.de, ate: f.ate },
    kpis: {
      colaboradoresComFeriasVencidas: pessoas(vencidas),
      diasVencidos: dias(vencidas),
      periodosVencidos: vencidas.length,
      aVencerEm60Dias: pessoas(soma("vence60")),
      aVencerEm120Dias: pessoas(soma("vence60")) + pessoas(soma("vence120")),
      saldoTotalDeDias: Math.round(num(saldoTotal.dias) * 10) / 10,
      colaboradoresComSaldo: saldoTotal.colaboradores,
      gozandoFerias: gozando.qtd,
      deFeriasNoPeriodo: pessoasEm(noPeriodo),
      diasDeFeriasNoPeriodo: Math.round(somaDe(noPeriodo, (l) => l.diasNoPeriodo) * 10) / 10,
      passivoEstimadoDaDobra: individual ? Math.round(passivo) : null,
    },
    faixas,
    vencidasPorCentroCusto: suprimir(
      [...porCcu.entries()].map(([rotulo, set]) => ({ rotulo, qtd: set.size, dias: Math.round((diasCcu.get(rotulo) ?? 0) * 10) / 10 })).sort((a, b) => b.dias - a.dias),
      individual,
      ["dias"]
    ),
    programadas: programadas.map((p) => ({ mes: p.mes, rotulo: rotuloMes(p.mes), colaboradores: p.colaboradores, dias: p.dias })),
    lista,
    // Nominal: só para quem vê o individual (os totais do período ficam nos KPIs).
    noPeriodo: individual ? noPeriodo : null,
    definicoes: {
      vencida: "Período aquisitivo completo, com saldo de dias, cujo limite de concessão (R040PER.LimCon) já passou: risco de pagar as férias em dobro (CLT art. 137).",
      passivo: "Estimativa para priorizar: dias vencidos × salário diário × 4/3. Não é provisão contábil.",
      escopo: "Por padrão só empregados (CLT): terceiros e parceiros não têm férias controladas por período aquisitivo.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem dos indicadores: GET /rh/ferias/detalhe?indicador=...&grupo=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_FERIAS = ["vencidas", "vence60", "vence120", "saldoTotal", "passivo", "faixa", "centroCusto", "programacao", "gozando", "noPeriodo"] as const;

interface PeriodoDeOrigem {
  numemp: number; tipcol: number; numcad: number; nome: string | null; inicio: string; fim: string; limite: string; saldo: number; situacao: string;
  classe: string; passivo: number | null; centroCusto: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

interface FeriasProgramadas { numemp: number; tipcol: number; numcad: number; nome: string | null; mes: string; inicio: string; dias: number; abono: number; centroCusto: string }

/** Férias programadas que começam nos 6 meses a partir de `ate` (a programação) ou que estão em curso nessa data. */
async function feriasProgramadas(f: FiltroRh, quais: "proximas" | "emCurso"): Promise<FeriasProgramadas[]> {
  const centro = await rotuladorDeCentro();
  const quando =
    quais === "proximas"
      ? Prisma.sql`fe.inifer BETWEEN ${f.ate}::date AND (${somarMeses(f.ate, 6)}::date)`
      : Prisma.sql`fe.inifer <= ${f.ate}::date AND fe.inifer + GREATEST(COALESCE(fe.diafer, 0)::int, 1) > ${f.ate}::date`;
  const linhas = await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string | null; ccu: string | null; inicio: string; dias: number; abono: number }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.codccu AS ccu, fe.inifer::text AS inicio,
           COALESCE(fe.diafer, 0)::float8 AS dias, COALESCE(fe.diaabo, 0)::float8 AS abono
    FROM hcm_programacao_ferias fe
    JOIN hcm_colaboradores c ON c.numemp = fe.numemp AND c.tipcol = fe.tipcol AND c.numcad = fe.numcad
    WHERE ${condicoesColaborador(f)} AND c.sitafa <> 7 AND fe.removido_em_senior IS NULL AND ${quando}
    ORDER BY fe.inifer, c.nomfun`);
  return linhas.map((l) => ({ numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, mes: l.inicio.slice(0, 7), inicio: l.inicio, dias: l.dias, abono: l.abono, centroCusto: centro(l.ccu) }));
}

export async function detalheFerias(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const em = `em ${dataBr(f.ate)}`;
  const umaCasa = (v: number) => Math.round(v * 10) / 10;

  if (p.indicador === "noPeriodo") {
    const linhas = await feriasNoPeriodo(f, individual);
    const valor = pessoasEm(linhas);
    return respostaDeOrigem<GozoNoPeriodo>(
      {
        tipoLinha: "noPeriodo", formato: "int", titulo: "De férias no período", subtitulo: `de ${dataBr(f.de)} a ${dataBr(f.ate)}`, valor,
        conta: [
          { rotulo: "Pessoas", conta: `${valor}` },
          { rotulo: "Gozos", conta: `${linhas.length}` },
          { rotulo: "Dias de gozo no período", conta: `${numBr(umaCasa(somaDe(linhas, (l) => l.diasNoPeriodo)))}` },
        ],
        nota: "Programação de férias do Senior (R040FEM) que encosta no período. O fim do gozo é o início mais os dias de gozo menos 1: o abono não estende o gozo.",
        linhas,
      },
      individual, "centroCusto", ["diasNoPeriodo"]
    );
  }

  if (p.indicador === "programacao" || p.indicador === "gozando") {
    const proximas = p.indicador === "programacao";
    const todas = await feriasProgramadas(f, proximas ? "proximas" : "emCurso");
    const g = proximas ? exigirGrupo(p) : null;
    const linhas = g ? todas.filter((l) => rotuloMes(l.mes) === g) : todas;
    const valor = pessoasEm(linhas);
    return respostaDeOrigem<FeriasProgramadas>(
      {
        tipoLinha: "programacao", formato: "int", titulo: g ? `Férias programadas para ${g}` : "Gozando férias", subtitulo: g ? `a partir de ${dataBr(f.ate)}` : em, valor,
        conta: [
          { rotulo: "Pessoas", conta: `${valor}` },
          { rotulo: "Dias de gozo", conta: `${numBr(umaCasa(somaDe(linhas, (l) => l.dias)))}` },
        ],
        nota: g ? "Programação de férias do Senior, pelo mês de início." : "Início até a data de referência, com o gozo ainda não terminado (início + dias de gozo; o abono não estende o gozo).",
        linhas,
      },
      individual, "centroCusto", ["dias"]
    );
  }

  const centro = await rotuladorDeCentro();
  const linha = (x: Periodo): PeriodoDeOrigem => ({
    numemp: x.numemp, tipcol: x.tipcol, numcad: x.numcad, nome: x.nome, inicio: iso(x.iniper), fim: iso(x.fimper), limite: iso(x.limcon), saldo: x.saldo,
    situacao: FAIXAS.find((fx) => fx.chave === x.classe)!.rotulo, classe: x.classe,
    passivo: individual && x.classe === "vencida" ? arred(custoDaDobra(x)) : null, centroCusto: centro(x.ccu),
  });
  const abertos = await periodosEmAberto(condicoesColaborador(f), f.ate);
  const NOTA = "Períodos aquisitivos em aberto (R040PER, situação 0) com saldo de dias, de quem está ativo.";
  const devolver = (titulo: string, linhas: PeriodoDeOrigem[], valor: number | null, formato: "int" | "dias" | "moeda", conta: PassoDaConta[], nota = NOTA) =>
    respostaDeOrigem<PeriodoDeOrigem>({ tipoLinha: "periodos", formato, titulo, subtitulo: em, valor, conta, nota, linhas }, individual, "centroCusto", ["saldo"]);
  const doClasse = (...classes: string[]) => abertos.filter((x) => classes.includes(x.classe)).map(linha);
  const dias = (linhas: PeriodoDeOrigem[]) => umaCasa(somaDe(linhas, (l) => l.saldo));
  const resumo = (linhas: PeriodoDeOrigem[]): PassoDaConta[] => [
    { rotulo: "Pessoas", conta: `${pessoasEm(linhas)}` },
    { rotulo: "Períodos", conta: `${linhas.length}` },
    { rotulo: "Dias de saldo", conta: `${numBr(dias(linhas))}` },
  ];

  switch (p.indicador) {
    case "vencidas": { const l = doClasse("vencida"); return devolver("Com férias vencidas", l, pessoasEm(l), "int", resumo(l)); }
    case "vence60": { const l = doClasse("vence60"); return devolver("Vencem em até 60 dias", l, pessoasEm(l), "int", resumo(l)); }
    case "vence120": {
      const a = doClasse("vence60");
      const b = doClasse("vence120");
      const valor = pessoasEm(a) + pessoasEm(b);
      return devolver("Vencem em até 120 dias", [...a, ...b], valor, "int", [
        { rotulo: "Até 60 dias", conta: `${pessoasEm(a)} pessoas` },
        { rotulo: "De 61 a 120 dias", conta: `${pessoasEm(b)} pessoas` },
        { rotulo: "Cartão", conta: `${pessoasEm(a)} + ${pessoasEm(b)} = ${valor}` },
      ], `${NOTA} Quem tem um período em cada faixa conta nas duas.`);
    }
    case "saldoTotal": {
      // A conta do cartão: períodos já completos (fim até a data), com saldo, de quem está ativo.
      const completos = await consulta<Periodo>(Prisma.sql`
        SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.codccu AS ccu, p.iniper, p.fimper, p.limcon, p.qtdsld::float8 AS saldo, c.valsal::float8 AS valsal,
               CASE WHEN p.limcon < ${f.ate}::date THEN 'vencida' WHEN p.limcon <= ${f.ate}::date + 60 THEN 'vence60'
                    WHEN p.limcon <= ${f.ate}::date + 120 THEN 'vence120' ELSE 'noPrazo' END AS classe
        FROM hcm_periodos_ferias p
        JOIN hcm_colaboradores c ON c.numemp = p.numemp AND c.tipcol = p.tipcol AND c.numcad = p.numcad
        WHERE ${condicoesColaborador(f)} AND c.sitafa <> 7 AND p.removido_em_senior IS NULL AND p.sitper = 0 AND p.qtdsld > 0 AND p.fimper <= ${f.ate}::date
        ORDER BY p.limcon, c.nomfun`);
      const l = completos.map(linha);
      return devolver("Saldo total de dias", l, dias(l), "dias", resumo(l), "Só períodos aquisitivos já completos (fim até a data de referência), com saldo.");
    }
    case "passivo": {
      if (!individual) throw new PedidoInvalido("Indicador disponível só para o papel RH");
      const l = doClasse("vencida");
      const valor = Math.round(somaDe(abertos.filter((x) => x.classe === "vencida"), custoDaDobra));
      return devolver("Passivo estimado da dobra", l, valor, "moeda", [
        { rotulo: "Dias vencidos", conta: `${numBr(dias(l))} dias em ${l.length} períodos` },
        { rotulo: "Passivo", conta: `Σ salário ÷ 30 × dias × 4/3 = ${numBr(valor)} (sem centavos)` },
      ], "Salário atual do cadastro. Estimativa para priorizar; não é provisão contábil.");
    }
    case "faixa": {
      const g = exigirGrupo(p);
      const fx = FAIXAS.find((x) => x.rotulo === g);
      const l = fx ? doClasse(fx.chave) : [];
      return devolver(g, l, dias(l), "dias", resumo(l));
    }
    default: {
      const g = exigirGrupo(p);
      const l = doClasse("vencida").filter((x) => x.centroCusto === g);
      return devolver(`Férias vencidas: ${g}`, l, dias(l), "dias", resumo(l));
    }
  }
}
