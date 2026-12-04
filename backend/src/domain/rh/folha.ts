import { Prisma } from "@prisma/client";
import {
  arred, consulta, exigirGrupo, exigirMes, numBr, OrigemDoIndicador, PassoDaConta, PedidoDeDetalhe, PedidoInvalido, periodoBr, respostaDeOrigem, rotuloMes, somaDe, suprimir,
} from "./comum";
import { joinCcu, rotuloCcu } from "./recortes";
import { condicoesColaborador, FiltroRh, GRUPO_MINIMO, somarMeses } from "./filtros";
import { TIPO_EVENTO } from "./dominios";

// Folha de pagamento por competência (R044CAL.PerRef), somando as verbas (R046VER) de cálculos
// concluídos ou parciais (cancelados e simulados ficam de fora).
//   Bruto     = proventos (tipo 1) + vantagens (tipo 2)
//   Descontos = tipo 3
//   Líquido   = bruto − descontos
//   Outros    = tipos 4, 5 e 6: bases e encargos informativos do Senior (FGTS, INSS patronal...), que
//               não são pagos ao colaborador e por isso não entram no líquido.
// Grupos de cálculo: "mensal" (11 a 15), "13º" (31, 32) e "outros" (adiantamento, PLR, especiais).
// A tela principal usa o grupo mensal, que é o que se compara mês a mês; o 13º e os especiais
// aparecem à parte para não distorcer a evolução.

const GRUPO = Prisma.sql`CASE WHEN cal.tipcal IN (11, 12, 13, 14, 15) THEN 'mensal'
                              WHEN cal.tipcal IN (31, 32) THEN 'decimo' ELSE 'outros' END`;

function baseVerbas(cond: Prisma.Sql, deIso: string, ate: string, join: Prisma.Sql = Prisma.empty): Prisma.Sql {
  return Prisma.sql`
    FROM hcm_verbas_folha v
    JOIN hcm_calculos_folha cal ON cal.numemp = v.numemp AND cal.codcal = v.codcal
    JOIN hcm_eventos e ON e.codtab = v.tabeve AND e.codeve = v.codeve
    JOIN hcm_colaboradores c ON c.numemp = v.numemp AND c.tipcol = v.tipcol AND c.numcad = v.numcad
    ${join}
    WHERE ${cond} AND v.removido_em_senior IS NULL AND cal.removido_em_senior IS NULL AND cal.sitcal IN ('T', 'P')
      AND cal.perref >= date_trunc('month', ${deIso}::date) AND cal.perref <= ${ate}::date`;
}

interface LinhaMes {
  comp: string;
  bruto: number;
  descontos: number;
  outros: number;
  colab: number;
}

export async function folha(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  // Busca desde 12 meses antes para poder comparar com o mesmo mês do ano anterior.
  const deAmpliado = somarMeses(f.de, -12);
  const base = baseVerbas(cond, deAmpliado, f.ate);

  const mensal = await consulta<LinhaMes>(Prisma.sql`
    SELECT to_char(date_trunc('month', cal.perref), 'YYYY-MM') AS comp,
           COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve IN (1, 2)), 0)::float8 AS bruto,
           COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve = 3), 0)::float8 AS descontos,
           COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve IN (4, 5, 6)), 0)::float8 AS outros,
           count(DISTINCT (v.numemp, v.tipcol, v.numcad)) FILTER (WHERE e.tipeve IN (1, 2))::int AS colab
    ${base} AND ${GRUPO} = 'mensal'
    GROUP BY 1 ORDER BY 1`);

  const porComp = new Map(mensal.map((m) => [m.comp, m]));
  const deMes = f.de.slice(0, 7);
  const noPeriodo = mensal.filter((m) => m.comp >= deMes);
  // Competência com menos de GRUPO_MINIMO pessoas na folha: o total seria a remuneração delas. Para
  // quem não vê o individual, os valores somem (a contagem fica).
  const pequeno = (colab: number) => !individual && colab < GRUPO_MINIMO;
  const evolucao = noPeriodo.map((m) => {
    const anterior = porComp.get(somarMeses(`${m.comp}-01`, -12).slice(0, 7));
    if (pequeno(m.colab) || (anterior && pequeno(anterior.colab))) {
      return { comp: m.comp, rotulo: rotuloMes(m.comp), bruto: null, descontos: null, liquido: null, outros: null, colaboradores: m.colab, custoMedio: null, brutoAnoAnterior: null, variacaoAnoAnterior: null };
    }
    return {
      comp: m.comp,
      rotulo: rotuloMes(m.comp),
      bruto: m.bruto,
      descontos: m.descontos,
      liquido: m.bruto - m.descontos,
      outros: m.outros,
      colaboradores: m.colab,
      custoMedio: m.colab ? Math.round(m.bruto / m.colab) : null,
      brutoAnoAnterior: anterior?.bruto ?? null,
      variacaoAnoAnterior: anterior && anterior.bruto ? Math.round(((m.bruto / anterior.bruto) - 1) * 1000) / 10 : null,
    };
  });

  const ultimo = noPeriodo[noPeriodo.length - 1] ?? null;
  const anterior = ultimo ? porComp.get(somarMeses(`${ultimo.comp}-01`, -1).slice(0, 7)) ?? null : null;
  const anoAnterior = ultimo ? porComp.get(somarMeses(`${ultimo.comp}-01`, -12).slice(0, 7)) ?? null : null;
  const variacao = (atual: number, ref: number | undefined | null) => (ref ? Math.round(((atual / ref) - 1) * 1000) / 10 : null);

  // Totais do período em todos os grupos de cálculo.
  const [totais] = await consulta<{ bruto: number; descontos: number; outros: number; decimo: number }>(Prisma.sql`
    SELECT COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve IN (1, 2)), 0)::float8 AS bruto,
           COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve = 3), 0)::float8 AS descontos,
           COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve IN (4, 5, 6)), 0)::float8 AS outros,
           COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve IN (1, 2) AND ${GRUPO} = 'decimo'), 0)::float8 AS decimo
    ${baseVerbas(cond, f.de, f.ate)}`);

  const porTipoEvento = await consulta<{ tipeve: number; valor: number }>(Prisma.sql`
    SELECT e.tipeve, COALESCE(sum(v.valeve), 0)::float8 AS valor
    ${baseVerbas(cond, f.de, f.ate)} GROUP BY 1 ORDER BY 2 DESC`);

  const topEventos = await consulta<{ evento: string; tipeve: number; valor: number; colab: number }>(Prisma.sql`
    SELECT btrim(e.deseve) AS evento, e.tipeve, COALESCE(sum(v.valeve), 0)::float8 AS valor,
           count(DISTINCT (v.numemp, v.tipcol, v.numcad))::int AS colab
    ${baseVerbas(cond, f.de, f.ate)} AND e.tipeve IN (1, 2, 3)
    GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 15`);

  // Ponte da última competência: quanto da variação do bruto veio de quem entrou, de quem saiu e de
  // quem ficou (reajuste, horas extras, variáveis). Fecha por construção: entradas − saídas + permanece
  // = bruto atual − bruto anterior.
  let ponte: { de: string; para: string; brutoAnterior: number; entradas: number | null; saidas: number | null; permanece: number | null; brutoAtual: number; colabEntraram: number; colabSairam: number } | null = null;
  if (ultimo && anterior) {
    const [p] = await consulta<{ entradas: number; saidas: number; permanece: number; e: number; s: number }>(Prisma.sql`
      WITH pessoa AS (
        SELECT to_char(date_trunc('month', cal.perref), 'YYYY-MM') AS comp, v.numemp, v.tipcol, v.numcad,
               sum(v.valeve) FILTER (WHERE e.tipeve IN (1, 2)) AS bruto
        ${baseVerbas(cond, `${anterior.comp}-01`, f.ate)} AND ${GRUPO} = 'mensal'
          AND to_char(date_trunc('month', cal.perref), 'YYYY-MM') IN (${ultimo.comp}, ${anterior.comp})
        GROUP BY 1, 2, 3, 4
      ), j AS (
        SELECT COALESCE(a.numemp, b.numemp) AS numemp, COALESCE(a.tipcol, b.tipcol) AS tipcol, COALESCE(a.numcad, b.numcad) AS numcad,
               a.bruto AS atual, b.bruto AS ant
        FROM (SELECT * FROM pessoa WHERE comp = ${ultimo.comp}) a
        FULL JOIN (SELECT * FROM pessoa WHERE comp = ${anterior.comp}) b
          ON a.numemp = b.numemp AND a.tipcol = b.tipcol AND a.numcad = b.numcad
      )
      SELECT COALESCE(sum(atual) FILTER (WHERE ant IS NULL), 0)::float8 AS entradas,
             COALESCE(sum(ant) FILTER (WHERE atual IS NULL), 0)::float8 AS saidas,
             COALESCE(sum(atual - ant) FILTER (WHERE atual IS NOT NULL AND ant IS NOT NULL), 0)::float8 AS permanece,
             count(*) FILTER (WHERE ant IS NULL)::int AS e, count(*) FILTER (WHERE atual IS NULL)::int AS s
      FROM j`);
    // Entradas ou saídas de 1 ou 2 pessoas expõem o bruto delas; sem o papel rh, a ponte mostra só a
    // variação líquida.
    const esconder = !individual && ((p.e > 0 && p.e < GRUPO_MINIMO) || (p.s > 0 && p.s < GRUPO_MINIMO));
    ponte = {
      de: anterior.comp, para: ultimo.comp, brutoAnterior: anterior.bruto, entradas: esconder ? null : p.entradas,
      saidas: esconder ? null : p.saidas, permanece: esconder ? null : p.permanece, brutoAtual: ultimo.bruto,
      colabEntraram: p.e, colabSairam: p.s,
    };
  }

  const porCentroCusto = ultimo
    ? await consulta<{ rotulo: string | null; qtd: number; bruto: number; descontos: number }>(Prisma.sql`
        SELECT COALESCE(NULLIF(btrim(cc.nomccu), ''), NULLIF(btrim(c.codccu), ''), 'Sem centro de custo') AS rotulo,
               count(DISTINCT (v.numemp, v.tipcol, v.numcad)) FILTER (WHERE e.tipeve IN (1, 2))::int AS qtd,
               COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve IN (1, 2)), 0)::float8 AS bruto,
               COALESCE(sum(v.valeve) FILTER (WHERE e.tipeve = 3), 0)::float8 AS descontos
        FROM hcm_verbas_folha v
        JOIN hcm_calculos_folha cal ON cal.numemp = v.numemp AND cal.codcal = v.codcal
        JOIN hcm_eventos e ON e.codtab = v.tabeve AND e.codeve = v.codeve
        JOIN hcm_colaboradores c ON c.numemp = v.numemp AND c.tipcol = v.tipcol AND c.numcad = v.numcad
        LEFT JOIN hcm_centros_custo cc ON cc.numemp = c.numemp AND cc.codccu = c.codccu
        WHERE ${cond} AND v.removido_em_senior IS NULL AND cal.removido_em_senior IS NULL AND cal.sitcal IN ('T', 'P') AND ${GRUPO} = 'mensal'
          AND to_char(date_trunc('month', cal.perref), 'YYYY-MM') = ${ultimo.comp}
        GROUP BY 1 ORDER BY 3 DESC`)
    : [];

  return {
    periodo: { de: f.de, ate: f.ate },
    ultimoFechamento: ultimo
      ? {
          competencia: ultimo.comp,
          rotulo: rotuloMes(ultimo.comp),
          colaboradores: ultimo.colab,
          bruto: ultimo.bruto,
          descontos: ultimo.descontos,
          liquido: ultimo.bruto - ultimo.descontos,
          custoMedio: ultimo.colab ? Math.round(ultimo.bruto / ultimo.colab) : null,
          variacaoMesAnterior: variacao(ultimo.bruto, anterior?.bruto),
          variacaoAnoAnterior: variacao(ultimo.bruto, anoAnterior?.bruto),
        }
      : null,
    totaisDoPeriodo: {
      bruto: totais.bruto,
      descontos: totais.descontos,
      liquido: totais.bruto - totais.descontos,
      outros: totais.outros,
      decimoTerceiroEEspeciais: totais.decimo,
    },
    evolucao,
    porTipoDeEvento: porTipoEvento.map((t) => ({ rotulo: TIPO_EVENTO[t.tipeve] ?? `Tipo ${t.tipeve}`, valor: t.valor })),
    // Evento pago a 1 ou 2 pessoas (pró-labore, gratificação) é o valor de uma pessoa: só o papel rh vê.
    topEventos: topEventos
      .filter((t) => individual || t.colab >= GRUPO_MINIMO)
      .map((t) => ({ evento: t.evento, tipo: TIPO_EVENTO[t.tipeve] ?? "", valor: t.valor, colaboradores: t.colab })),
    ponte,
    porCentroCusto: suprimir(porCentroCusto.map((c) => ({ rotulo: c.rotulo ?? "Não informado", qtd: c.qtd, bruto: c.bruto, descontos: c.descontos })), individual, ["bruto", "descontos"]),
    definicoes: {
      bruto: "Proventos (tipo 1) + vantagens (tipo 2) dos cálculos mensais concluídos ou parciais.",
      liquido: "Bruto − descontos (tipo 3).",
      outros: "Bases e encargos informativos do Senior (tipos 4 a 6): não são pagos ao colaborador.",
      ponte: "Variação do bruto entre duas competências: quem entrou, quem saiu e quem ficou (reajuste, horas extras, variáveis). A soma fecha com a diferença.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem: GET /rh/folha/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_FOLHA = [
  "bruto", "descontos", "liquido", "colaboradores", "custoMedio", "mes", "ponte", "tipoEvento", "evento", "centroCusto",
  "totalBruto", "totalDescontos", "totalLiquido", "decimo", "outros", "mensalBruto", "mensalDescontos", "mensalLiquido", "custoMedioPeriodo",
] as const;

interface LinhaVerba {
  numemp: number; tipcol: number; numcad: number; nome: string | null; comp: string; competencia: string; grupo: string; calculo: string;
  evento: string; tipeve: number; tipo: string; centroCusto: string; valor: number;
}

const NOME_CALCULO: Record<string, string> = { mensal: "Mensal", decimo: "13º salário", outros: "Outros (adiantamento, PLR, especiais)" };
const PROVENTOS = [1, 2];

/** As verbas da folha somadas por pessoa, competência, grupo de cálculo e evento: mesma base e mesmos filtros da tela. */
async function verbas(cond: Prisma.Sql, deIso: string, ate: string): Promise<LinhaVerba[]> {
  const linhas = await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string | null; comp: string; grupo: string; evento: string | null; tipeve: number; ccu: string; valor: number }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, to_char(date_trunc('month', cal.perref), 'YYYY-MM') AS comp,
           ${GRUPO} AS grupo, btrim(e.deseve) AS evento, e.tipeve, ${Prisma.raw(rotuloCcu())} AS ccu, COALESCE(sum(v.valeve), 0)::float8 AS valor
    ${baseVerbas(cond, deIso, ate, Prisma.raw(joinCcu()))}
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 5, 4, 7`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, comp: l.comp, competencia: rotuloMes(l.comp), grupo: l.grupo,
    calculo: NOME_CALCULO[l.grupo], evento: l.evento ?? "", tipeve: l.tipeve, tipo: TIPO_EVENTO[l.tipeve] ?? `Tipo ${l.tipeve}`, centroCusto: l.ccu, valor: l.valor,
  }));
}

interface PessoaDaFolha { numemp: number; tipcol: number; numcad: number; nome: string | null; centroCusto: string; bruto: number; descontos: number; liquido: number }

/** Uma linha por pessoa com provento nas verbas recebidas. */
function porPessoa(linhas: LinhaVerba[]): PessoaDaFolha[] {
  const mapa = new Map<string, PessoaDaFolha & { temProvento: boolean }>();
  for (const l of linhas) {
    const chave = `${l.numemp}|${l.tipcol}|${l.numcad}`;
    const p = mapa.get(chave) ?? { numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, centroCusto: l.centroCusto, bruto: 0, descontos: 0, liquido: 0, temProvento: false };
    if (PROVENTOS.includes(l.tipeve)) { p.bruto += l.valor; p.temProvento = true; }
    if (l.tipeve === 3) p.descontos += l.valor;
    mapa.set(chave, p);
  }
  return [...mapa.values()].filter((p) => p.temProvento).map(({ temProvento: _t, ...p }) => ({ ...p, bruto: arred(p.bruto), descontos: arred(p.descontos), liquido: arred(p.bruto - p.descontos) }));
}

interface LinhaPonte { numemp: number; tipcol: number; numcad: number; nome: string | null; centroCusto: string; anterior: number | null; atual: number | null; valor: number }

/** Bruto de cada pessoa nas duas competências da ponte. Quem não tem provento numa delas fica com null ali (como na consulta da tela). */
function pontePorPessoa(linhas: LinhaVerba[], de: string, para: string): Omit<LinhaPonte, "valor">[] {
  const mapa = new Map<string, Omit<LinhaPonte, "valor">>();
  for (const l of linhas) {
    if (l.comp !== de && l.comp !== para) continue;
    const chave = `${l.numemp}|${l.tipcol}|${l.numcad}`;
    const p = mapa.get(chave) ?? { numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, centroCusto: l.centroCusto, anterior: null, atual: null };
    if (PROVENTOS.includes(l.tipeve)) {
      if (l.comp === de) p.anterior = (p.anterior ?? 0) + l.valor;
      else p.atual = (p.atual ?? 0) + l.valor;
    }
    mapa.set(chave, p);
  }
  return [...mapa.values()].sort((a, b) => (a.nome ?? "").localeCompare(b.nome ?? "", "pt-BR"));
}

const comSinal = (l: LinhaVerba): LinhaVerba => (l.tipeve === 3 ? { ...l, valor: -l.valor } : l);

export async function detalheFolha(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const cond = condicoesColaborador(f);
  const periodo = periodoBr(f);
  const doPeriodo = () => verbas(cond, f.de, f.ate);
  const devolver = <T extends { centroCusto: string }>(o: OrigemDoIndicador<T>, soma = "valor") => respostaDeOrigem(o, individual, "centroCusto", [soma as keyof T & string]);
  const daVerba = (titulo: string, subtitulo: string, linhas: LinhaVerba[], nota: string, conta?: PassoDaConta[]) => {
    const valor = arred(somaDe(linhas, (l) => l.valor));
    return devolver({ tipoLinha: "verbas", formato: "moeda", titulo, subtitulo, valor, conta: conta ?? [{ rotulo: titulo, conta: `soma de ${linhas.length} verbas = ${numBr(valor)}` }], nota, linhas });
  };
  const dasPessoas = (titulo: string, subtitulo: string, linhas: PessoaDaFolha[], valor: number | null, formato: "int" | "moeda", conta: PassoDaConta[], nota: string) =>
    devolver({ tipoLinha: "pessoasFolha", formato, titulo, subtitulo, valor, conta, nota, linhas }, "bruto");

  const NOTA_MENSAL = "Cálculos mensais concluídos ou parciais (cancelados e simulados ficam de fora). Verbas somadas por pessoa e evento.";
  const NOTA_TODOS = "Todos os tipos de cálculo concluídos ou parciais, inclusive 13º, PLR e adiantamentos.";

  switch (p.indicador) {
    case "bruto":
    case "descontos":
    case "liquido":
    case "colaboradores":
    case "custoMedio":
    case "centroCusto": {
      const { ultimoFechamento: u } = await folha(f, true);
      const titulos: Record<string, string> = { bruto: "Folha bruta", descontos: "Descontos", liquido: "Folha líquida", colaboradores: "Colaboradores na folha", custoMedio: "Custo médio por colaborador", centroCusto: "Folha bruta por centro de custo" };
      const mensal = u ? (await verbas(cond, `${u.competencia}-01`, f.ate)).filter((l) => l.comp === u.competencia && l.grupo === "mensal") : [];
      const sub = u ? `competência ${u.rotulo}` : "sem competência fechada no período";
      if (p.indicador === "bruto") return daVerba(titulos.bruto, sub, mensal.filter((l) => PROVENTOS.includes(l.tipeve)), `Proventos (tipo 1) + vantagens (tipo 2). ${NOTA_MENSAL}`);
      if (p.indicador === "descontos") return daVerba(titulos.descontos, sub, mensal.filter((l) => l.tipeve === 3), `Eventos de desconto (tipo 3). ${NOTA_MENSAL}`);
      if (p.indicador === "liquido") {
        const linhas = mensal.filter((l) => [1, 2, 3].includes(l.tipeve)).map(comSinal);
        return daVerba(titulos.liquido, sub, linhas, `Os descontos aparecem com sinal negativo. ${NOTA_MENSAL}`, [
          { rotulo: "Bruto", conta: numBr(u?.bruto) },
          { rotulo: "Descontos", conta: numBr(u?.descontos) },
          { rotulo: "Líquido", conta: `${numBr(u?.bruto)} − ${numBr(u?.descontos)} = ${numBr(u == null ? null : arred(u.liquido))}` },
        ]);
      }
      if (p.indicador === "centroCusto") {
        const g = exigirGrupo(p);
        return daVerba(`Centro de custo: ${g}`, sub, mensal.filter((l) => PROVENTOS.includes(l.tipeve) && l.centroCusto === g), `Folha bruta do centro de custo na última competência. ${NOTA_MENSAL}`);
      }
      const pessoas = porPessoa(mensal);
      if (p.indicador === "colaboradores") return dasPessoas(titulos.colaboradores, sub, pessoas, pessoas.length, "int", [{ rotulo: "Colaboradores", conta: `pessoas com provento na competência = ${pessoas.length}` }], NOTA_MENSAL);
      return dasPessoas(titulos.custoMedio, sub, pessoas, u?.custoMedio ?? null, "moeda", [
        { rotulo: "Folha bruta", conta: numBr(u?.bruto) },
        { rotulo: "Colaboradores", conta: `${pessoas.length}` },
        { rotulo: "Custo médio", conta: `${numBr(u?.bruto)} ÷ ${pessoas.length} = ${numBr(u?.custoMedio)} (sem centavos)` },
      ], NOTA_MENSAL);
    }
    case "mes": {
      const mes = exigirMes(p);
      const tela = await folha(f, true);
      const e = tela.evolucao.find((x) => x.comp === mes);
      const linhas = (await doPeriodo()).filter((l) => l.comp === mes && l.grupo === "mensal" && PROVENTOS.includes(l.tipeve));
      return daVerba(`Folha bruta de ${rotuloMes(mes)}`, "cálculo mensal da competência", linhas, NOTA_MENSAL, [
        { rotulo: "Folha bruta", conta: `soma de ${linhas.length} verbas = ${numBr(e?.bruto)}` },
        { rotulo: "Mesmo mês do ano anterior", conta: numBr(e?.brutoAnoAnterior) },
        { rotulo: "Variação", conta: e?.variacaoAnoAnterior == null ? "—" : `${numBr(e.variacaoAnoAnterior)}%` },
      ]);
    }
    case "ponte": {
      const g = exigirGrupo(p);
      const { ponte } = await folha(f, true);
      const pessoas = ponte ? pontePorPessoa((await verbas(cond, `${ponte.de}-01`, f.ate)).filter((l) => l.grupo === "mensal"), ponte.de, ponte.para) : [];
      const grupos: Record<string, { titulo: string; filtro: (x: Omit<LinhaPonte, "valor">) => boolean; valor: (x: Omit<LinhaPonte, "valor">) => number; formula: string }> = {
        anterior: { titulo: `Bruto de ${ponte ? rotuloMes(ponte.de) : ""}`, filtro: (x) => x.anterior != null, valor: (x) => x.anterior ?? 0, formula: "soma do bruto de cada pessoa na competência anterior" },
        atual: { titulo: `Bruto de ${ponte ? rotuloMes(ponte.para) : ""}`, filtro: (x) => x.atual != null, valor: (x) => x.atual ?? 0, formula: "soma do bruto de cada pessoa na competência atual" },
        entradas: { titulo: "Entradas", filtro: (x) => x.anterior == null, valor: (x) => x.atual ?? 0, formula: "bruto de quem não tinha provento na competência anterior" },
        saidas: { titulo: "Saídas", filtro: (x) => x.atual == null, valor: (x) => -(x.anterior ?? 0), formula: "bruto anterior de quem não tem provento na atual (entra negativo na ponte)" },
        permanece: { titulo: "Quem ficou", filtro: (x) => x.anterior != null && x.atual != null, valor: (x) => (x.atual ?? 0) - (x.anterior ?? 0), formula: "bruto atual − bruto anterior de quem está nas duas" },
      };
      const def = grupos[g];
      if (!def) throw new PedidoInvalido("Degrau da ponte desconhecido");
      const linhas = pessoas.filter(def.filtro).map((x) => ({ ...x, valor: arred(def.valor(x)) }));
      const valor = arred(somaDe(linhas, (l) => def.valor(l)));
      return devolver({
        tipoLinha: "ponte", formato: "moeda", titulo: def.titulo, subtitulo: ponte ? `${rotuloMes(ponte.de)} → ${rotuloMes(ponte.para)}` : "sem duas competências no período",
        valor, conta: [{ rotulo: def.titulo, conta: `${def.formula} (${linhas.length} pessoas) = ${numBr(valor)}` }], nota: NOTA_MENSAL, linhas,
      });
    }
    case "tipoEvento": {
      const g = exigirGrupo(p);
      return daVerba(`Tipo de evento: ${g}`, periodo, (await doPeriodo()).filter((l) => l.tipo === g), NOTA_TODOS);
    }
    case "evento": {
      // O grupo é "Tipo: Evento": a tela separa eventos de mesmo nome por tipo.
      const g = exigirGrupo(p);
      return daVerba(g, periodo, (await doPeriodo()).filter((l) => `${l.tipo}: ${l.evento}` === g), NOTA_TODOS);
    }
    case "totalBruto":
    case "totalDescontos":
    case "totalLiquido":
    case "decimo":
    case "outros": {
      const todas = await doPeriodo();
      if (p.indicador === "totalBruto") return daVerba("Bruto do período", periodo, todas.filter((l) => PROVENTOS.includes(l.tipeve)), NOTA_TODOS);
      if (p.indicador === "totalDescontos") return daVerba("Descontos do período", periodo, todas.filter((l) => l.tipeve === 3), NOTA_TODOS);
      if (p.indicador === "totalLiquido") return daVerba("Líquido do período", periodo, todas.filter((l) => [1, 2, 3].includes(l.tipeve)).map(comSinal), `Os descontos aparecem com sinal negativo. ${NOTA_TODOS}`);
      if (p.indicador === "decimo") return daVerba("13º e especiais", periodo, todas.filter((l) => PROVENTOS.includes(l.tipeve) && l.grupo === "decimo"), "Proventos e vantagens dos cálculos de 13º salário (adiantamento e 13º).");
      return daVerba("Bases e encargos informativos", periodo, todas.filter((l) => [4, 5, 6].includes(l.tipeve)), "Tipos 4 a 6 do Senior (FGTS, INSS patronal...): não são pagos ao colaborador.");
    }
    // Linhas da DRE de RH: o cálculo mensal somado no período recebido (a DRE chama com um mês ou com o período inteiro).
    case "mensalBruto":
    case "mensalDescontos":
    case "mensalLiquido": {
      const mensal = (await doPeriodo()).filter((l) => l.grupo === "mensal");
      if (p.indicador === "mensalBruto") return daVerba("Folha bruta", periodo, mensal.filter((l) => PROVENTOS.includes(l.tipeve)), NOTA_MENSAL);
      if (p.indicador === "mensalDescontos") return daVerba("Descontos", periodo, mensal.filter((l) => l.tipeve === 3), NOTA_MENSAL);
      return daVerba("Folha líquida", periodo, mensal.filter((l) => [1, 2, 3].includes(l.tipeve)).map(comSinal), `Os descontos aparecem com sinal negativo. ${NOTA_MENSAL}`);
    }
    default: {
      // custoMedioPeriodo: o total da linha da DRE.
      const tela = await folha(f, true);
      const colabMes = somaDe(tela.evolucao, (e) => e.colaboradores);
      const bruto = tela.totaisDoPeriodo.bruto;
      const valor = colabMes ? Math.round(bruto / colabMes) : null;
      const linhas = (await doPeriodo()).filter((l) => PROVENTOS.includes(l.tipeve));
      return devolver({
        tipoLinha: "verbas", formato: "moeda", titulo: "Custo médio por colaborador no período", subtitulo: periodo, valor,
        conta: [
          { rotulo: "Bruto do período", conta: `todos os tipos de cálculo = ${numBr(bruto)}` },
          { rotulo: "Colaboradores-mês", conta: `soma dos colaboradores de cada folha mensal = ${colabMes}` },
          { rotulo: "Custo médio", conta: `${numBr(bruto)} ÷ ${colabMes} = ${numBr(valor)} (sem centavos)` },
        ],
        nota: "O bruto do total inclui 13º, PLR e adiantamentos; as células de cada mês usam só o cálculo mensal.",
        linhas,
      });
    }
  }
}
