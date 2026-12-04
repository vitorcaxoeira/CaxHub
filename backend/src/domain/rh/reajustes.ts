import { Prisma } from "@prisma/client";
import {
  arred, consulta, dataBr, exigirGrupo, exigirMes, media, mediana, nomeVisivel, numBr, OrigemDoIndicador, PedidoDeDetalhe, periodoBr, respostaDeOrigem, rotuloMes, suprimir,
} from "./comum";
import { joinCargo, joinCcu, rotuloCargo, rotuloCcu } from "./recortes";
import { condicoesColaborador, FiltroRh, GRUPO_MINIMO } from "./filtros";

// Reajustes salariais a partir do histórico salarial (R038HSA). Cada linha é uma alteração; o
// percentual compara o salário da linha com o da linha ANTERIOR do mesmo colaborador. A primeira
// linha de cada pessoa é a admissão (não há "antes"), e por isso fica de fora: tratá-la como
// reajuste de 0 para o salário inicial produz percentuais de centenas por cento.
//
// Só entram alterações com salário anterior e atual positivos. "Aumento" = percentual > 0.

const ALTERACOES = (cond: Prisma.Sql, f: FiltroRh) => Prisma.sql`
  WITH h AS (
    SELECT hs.numemp, hs.tipcol, hs.numcad, hs.datalt, hs.seqalt, hs.codmot, hs.valsal,
           lag(hs.valsal) OVER (PARTITION BY hs.numemp, hs.tipcol, hs.numcad ORDER BY hs.datalt, hs.seqalt) AS ant
    FROM hcm_historico_salarial hs
    WHERE hs.removido_em_senior IS NULL
  ), a AS (
    SELECT h.*, c.codccu, c.estcar, c.codcar, c.nomfun, c.sitafa,
           round(((h.valsal / h.ant - 1) * 100)::numeric, 2)::float8 AS pct
    FROM h JOIN hcm_colaboradores c ON c.numemp = h.numemp AND c.tipcol = h.tipcol AND c.numcad = h.numcad
    WHERE ${cond} AND h.ant > 0 AND h.valsal > 0
      AND h.datalt BETWEEN ${f.de}::date AND ${f.ate}::date
  )`;

const MOTIVO = "COALESCE(m.nommot, 'Motivo ' || a.codmot)";
const J_MOTIVO = "LEFT JOIN hcm_motivos_alteracao m ON m.codmot = a.codmot";
const FAIXA_PCT = `CASE WHEN pct < 0 THEN '0 Redução' WHEN pct = 0 THEN '1 Sem variação' WHEN pct < 3 THEN '2 Até 3%'
  WHEN pct < 5 THEN '3 3% a 5%' WHEN pct < 8 THEN '4 5% a 8%' WHEN pct < 12 THEN '5 8% a 12%'
  WHEN pct < 20 THEN '6 12% a 20%' ELSE '7 Acima de 20%' END`;
const FAIXAS_SEM_AUMENTO = ["1 Menos de 6 meses", "2 6 a 12 meses", "3 1 a 2 anos", "4 Mais de 2 anos", "5 Nunca reajustado"];
const MAIS_DE_UM_ANO = ["1 a 2 anos", "Mais de 2 anos", "Nunca reajustado"];
const semPrefixo = (s: string) => s.replace(/^\d /, "");

// Último aumento (salário maior que o anterior) de cada colaborador, e a faixa de tempo desde ele até `ate`.
const ULTIMO_AUMENTO = Prisma.sql`
  WITH h AS (
    SELECT hs.numemp, hs.tipcol, hs.numcad, hs.datalt, hs.valsal,
           lag(hs.valsal) OVER (PARTITION BY hs.numemp, hs.tipcol, hs.numcad ORDER BY hs.datalt, hs.seqalt) AS ant
    FROM hcm_historico_salarial hs
    WHERE hs.removido_em_senior IS NULL
  ), ultimo AS (
    SELECT numemp, tipcol, numcad, max(datalt) AS ultimo FROM h WHERE ant > 0 AND valsal > ant GROUP BY 1, 2, 3
  )`;
const FAIXA_SEM_AUMENTO = (ate: string) => Prisma.sql`CASE WHEN u.ultimo IS NULL THEN '5 Nunca reajustado'
  WHEN ${ate}::date - u.ultimo < 180 THEN '1 Menos de 6 meses'
  WHEN ${ate}::date - u.ultimo < 365 THEN '2 6 a 12 meses'
  WHEN ${ate}::date - u.ultimo < 730 THEN '3 1 a 2 anos'
  ELSE '4 Mais de 2 anos' END`;
// Quem entra na fila: empregados ativos na data final.
const FILA = Prisma.sql`FROM hcm_colaboradores c LEFT JOIN ultimo u ON u.numemp = c.numemp AND u.tipcol = c.tipcol AND u.numcad = c.numcad`;
const NA_FILA = (cond: Prisma.Sql, ate: string) => Prisma.sql`WHERE ${cond} AND c.sitafa <> 7 AND c.tipcol = 1 AND c.datadm <= ${ate}::date`;

export async function reajustes(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const cte = ALTERACOES(cond, f);

  const [k] = await consulta<{ alteracoes: number; aumentos: number; reducoes: number; mediana: number | null; media: number | null; maior: number | null }>(Prisma.sql`
    ${cte}
    SELECT count(*)::int AS alteracoes,
           count(*) FILTER (WHERE pct > 0)::int AS aumentos,
           count(*) FILTER (WHERE pct < 0)::int AS reducoes,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY pct) FILTER (WHERE pct > 0))::numeric, 2)::float8 AS mediana,
           round((avg(pct) FILTER (WHERE pct > 0))::numeric, 2)::float8 AS media,
           max(pct)::float8 AS maior
    FROM a`);

  const porMotivo = await consulta<{ rotulo: string | null; qtd: number; mediana: number | null; media: number | null }>(Prisma.sql`
    ${cte}
    SELECT ${Prisma.raw(MOTIVO)} AS rotulo, count(*) FILTER (WHERE a.pct <> 0)::int AS qtd,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY a.pct) FILTER (WHERE a.pct > 0))::numeric, 2)::float8 AS mediana,
           round((avg(a.pct) FILTER (WHERE a.pct > 0))::numeric, 2)::float8 AS media
    FROM a ${Prisma.raw(J_MOTIVO)}
    GROUP BY 1 HAVING count(*) FILTER (WHERE a.pct <> 0) > 0 ORDER BY 2 DESC`);

  const evolucao = await consulta<{ mes: string; aumentos: number; mediana: number | null; media: number | null }>(Prisma.sql`
    ${cte}
    SELECT to_char(date_trunc('month', datalt), 'YYYY-MM') AS mes, count(*) FILTER (WHERE pct > 0)::int AS aumentos,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY pct) FILTER (WHERE pct > 0))::numeric, 2)::float8 AS mediana,
           round((avg(pct) FILTER (WHERE pct > 0))::numeric, 2)::float8 AS media
    FROM a GROUP BY 1 ORDER BY 1`);

  const distribuicao = await consulta<{ faixa: string; qtd: number }>(Prisma.sql`
    ${cte}
    SELECT ${Prisma.raw(FAIXA_PCT)} AS faixa, count(*)::int AS qtd
    FROM a GROUP BY 1 ORDER BY 1`);

  const dimensao = (expr: string, join: string) =>
    consulta<{ rotulo: string | null; qtd: number; mediana: number | null }>(Prisma.sql`
      ${cte}
      SELECT ${Prisma.raw(expr)} AS rotulo, count(*) FILTER (WHERE a.pct > 0)::int AS qtd,
             round((percentile_cont(0.5) WITHIN GROUP (ORDER BY a.pct) FILTER (WHERE a.pct > 0))::numeric, 2)::float8 AS mediana
      FROM a ${Prisma.raw(join)}
      GROUP BY 1 HAVING count(*) FILTER (WHERE a.pct > 0) > 0 ORDER BY 2 DESC, 1 LIMIT 20`);
  const [porCentroCusto, porCargo] = await Promise.all([
    dimensao(rotuloCcu("a"), joinCcu("a")),
    dimensao(rotuloCargo("a"), joinCargo("a")),
  ]);

  // Quem está há mais tempo sem aumento (ativos hoje, último aumento > 0%): fila de revisão salarial.
  const semAumento = await consulta<{ faixa: string; qtd: number }>(Prisma.sql`
    ${ULTIMO_AUMENTO}
    SELECT ${FAIXA_SEM_AUMENTO(f.ate)} AS faixa, count(*)::int AS qtd
    ${FILA}
    ${NA_FILA(cond, f.ate)}
    GROUP BY 1 ORDER BY 1`);

  const maiores = individual
    ? await consulta<{ nome: string; datalt: Date; motivo: string | null; pct: number; salario: number }>(Prisma.sql`
        ${cte}
        SELECT a.nomfun AS nome, a.datalt, m.nommot AS motivo, a.pct, a.valsal::float8 AS salario
        FROM a LEFT JOIN hcm_motivos_alteracao m ON m.codmot = a.codmot
        WHERE a.pct > 0 ORDER BY a.pct DESC, a.datalt DESC LIMIT 15`)
    : null;

  const limpa = (g: { rotulo: string | null; qtd: number; mediana?: number | null; media?: number | null }[]) =>
    suprimir(g.map((x) => ({ rotulo: x.rotulo ?? "Não informado", qtd: x.qtd, mediana: x.mediana ?? null, media: x.media ?? null })), individual, ["mediana", "media"]);

  return {
    periodo: { de: f.de, ate: f.ate },
    kpis: {
      alteracoes: k.alteracoes,
      aumentos: k.aumentos,
      reducoes: k.reducoes,
      medianaAumento: !individual && k.aumentos < GRUPO_MINIMO ? null : k.mediana,
      mediaAumento: !individual && k.aumentos < GRUPO_MINIMO ? null : k.media,
      maiorAumento: individual ? k.maior : null,
    },
    porMotivo: limpa(porMotivo),
    // Mês com 1 ou 2 aumentos: a mediana/média seria o reajuste de uma pessoa (só o papel rh vê).
    evolucao: evolucao.map((e) => {
      const esconder = !individual && e.aumentos < GRUPO_MINIMO;
      return { mes: e.mes, rotulo: rotuloMes(e.mes), aumentos: e.aumentos, mediana: esconder ? null : e.mediana, media: esconder ? null : e.media };
    }),
    distribuicao: distribuicao.map((d) => ({ rotulo: d.faixa.replace(/^\d /, ""), qtd: d.qtd })),
    porCentroCusto: limpa(porCentroCusto),
    porCargo: limpa(porCargo),
    // Todas as faixas aparecem, inclusive as vazias: uma faixa que some do gráfico parece defeito.
    tempoSemAumento: FAIXAS_SEM_AUMENTO.map((faixa) => ({
      rotulo: semPrefixo(faixa),
      qtd: semAumento.find((x) => x.faixa === faixa)?.qtd ?? 0,
    })),
    maioresAumentos: maiores?.map((m) => ({ nome: nomeVisivel(m.nome, true), data: m.datalt, motivo: m.motivo, percentual: m.pct, salario: m.salario })) ?? null,
    definicoes: {
      percentual: "Salário da alteração ÷ salário da alteração anterior do mesmo colaborador − 1. A admissão (primeira linha) não conta.",
      mediana: "Mediana só dos aumentos (percentual > 0): não é puxada por um caso isolado.",
      semAumento: "Empregados ativos, por tempo desde o último aumento de salário.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem: GET /rh/reajustes/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_REAJUSTES = ["mediana", "media", "alteracoes", "maior", "semAumento", "mes", "motivo", "faixa", "centroCusto", "cargo", "tempoSemAumento"] as const;

interface AlteracaoDeOrigem {
  numemp: number; tipcol: number; numcad: number; nome: string | null; data: string; mes: string; motivo: string; faixa: string;
  salarioAnterior: number; salario: number; percentual: number; centroCusto: string; cargo: string;
}

async function alteracoesDoPeriodo(f: FiltroRh): Promise<AlteracaoDeOrigem[]> {
  const linhas = await consulta<{
    numemp: number; tipcol: number; numcad: number; nome: string | null; data: string; motivo: string | null; faixa: string; ant: number; valsal: number; pct: number; ccu: string; cargo: string;
  }>(Prisma.sql`
    ${ALTERACOES(condicoesColaborador(f), f)}
    SELECT a.numemp, a.tipcol, a.numcad, a.nomfun AS nome, a.datalt::text AS data, ${Prisma.raw(MOTIVO)} AS motivo, ${Prisma.raw(FAIXA_PCT)} AS faixa,
           a.ant::float8 AS ant, a.valsal::float8 AS valsal, a.pct, ${Prisma.raw(rotuloCcu("a"))} AS ccu, ${Prisma.raw(rotuloCargo("a"))} AS cargo
    FROM a ${Prisma.raw(J_MOTIVO)} ${Prisma.raw(joinCcu("a"))} ${Prisma.raw(joinCargo("a"))}
    ORDER BY a.pct DESC, a.datalt DESC, a.nomfun`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, data: l.data, mes: l.data.slice(0, 7), motivo: l.motivo ?? "Não informado",
    faixa: semPrefixo(l.faixa), salarioAnterior: l.ant, salario: l.valsal, percentual: l.pct, centroCusto: l.ccu, cargo: l.cargo,
  }));
}

interface SemAumentoDeOrigem {
  numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string | null; ultimoAumento: string | null; dias: number | null;
  faixa: string; salario: number | null; centroCusto: string; cargo: string;
}

async function filaSemAumento(f: FiltroRh): Promise<SemAumentoDeOrigem[]> {
  const linhas = await consulta<{
    numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string | null; ultimo: string | null; dias: number | null; faixa: string; salario: number | null; ccu: string; cargo: string;
  }>(Prisma.sql`
    ${ULTIMO_AUMENTO}
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.datadm::text AS admissao, u.ultimo::text AS ultimo, (${f.ate}::date - u.ultimo)::int AS dias,
           ${FAIXA_SEM_AUMENTO(f.ate)} AS faixa, c.valsal::float8 AS salario, ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo
    ${FILA} ${Prisma.raw(joinCcu())} ${Prisma.raw(joinCargo())}
    ${NA_FILA(condicoesColaborador(f), f.ate)}
    ORDER BY u.ultimo NULLS FIRST, c.nomfun`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, admissao: l.admissao, ultimoAumento: l.ultimo, dias: l.dias,
    faixa: semPrefixo(l.faixa), salario: l.salario, centroCusto: l.ccu, cargo: l.cargo,
  }));
}

export async function detalheReajustes(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const periodo = periodoBr(f);
  if (p.indicador === "semAumento" || p.indicador === "tempoSemAumento") {
    const fila = await filaSemAumento(f);
    const g = p.indicador === "tempoSemAumento" ? exigirGrupo(p) : null;
    const linhas = fila.filter((l) => (g ? l.faixa === g : MAIS_DE_UM_ANO.includes(l.faixa)));
    return respostaDeOrigem<SemAumentoDeOrigem>(
      {
        tipoLinha: "semAumento", formato: "int", titulo: g ? `Tempo desde o último aumento: ${g}` : "Sem aumento há mais de 1 ano",
        subtitulo: `empregados ativos em ${dataBr(f.ate)}`, valor: linhas.length,
        conta: [{ rotulo: "Pessoas", conta: `${g ?? MAIS_DE_UM_ANO.join(", ")} = ${linhas.length}` }],
        nota: "Dias entre a data final do filtro e o último aumento (salário maior que o anterior). Só empregados ativos.",
        linhas,
      },
      individual, "centroCusto"
    );
  }

  const todas = await alteracoesDoPeriodo(f);
  const aumentos = todas.filter((l) => l.percentual > 0);
  const NOTA = "Percentual = salário da alteração ÷ salário da alteração anterior do mesmo colaborador − 1. A admissão (primeira linha) não conta.";
  const devolver = (o: Omit<OrigemDoIndicador<AlteracaoDeOrigem>, "tipoLinha" | "nota" | "subtitulo"> & { nota?: string; subtitulo?: string }) =>
    respostaDeOrigem<AlteracaoDeOrigem>({ ...o, tipoLinha: "alteracoes", subtitulo: o.subtitulo ?? periodo, nota: o.nota ?? NOTA }, individual, "centroCusto");
  const daMediana = (titulo: string, linhas: AlteracaoDeOrigem[], subtitulo?: string) => {
    const valor = mediana(linhas.filter((l) => l.percentual > 0).map((l) => l.percentual));
    return devolver({
      formato: "pct", titulo, subtitulo, valor,
      conta: [
        { rotulo: "Aumentos", conta: `${linhas.filter((l) => l.percentual > 0).length}` },
        { rotulo: "Mediana", conta: `percentual do meio dos aumentos em ordem = ${numBr(valor)}%` },
      ],
      linhas,
    });
  };

  switch (p.indicador) {
    case "mediana": return daMediana("Reajuste mediano", aumentos);
    case "media": {
      const valor = media(aumentos.map((l) => l.percentual));
      return devolver({ formato: "pct", titulo: "Reajuste médio", valor, conta: [{ rotulo: "Média", conta: `soma dos percentuais dos ${aumentos.length} aumentos ÷ ${aumentos.length} = ${numBr(valor)}%` }], linhas: aumentos });
    }
    case "alteracoes": {
      const red = todas.filter((l) => l.percentual < 0).length;
      return devolver({ formato: "int", titulo: "Alterações salariais", valor: todas.length, conta: [{ rotulo: "Alterações", conta: `${aumentos.length} aumentos + ${red} reduções + ${todas.length - aumentos.length - red} sem variação = ${todas.length}` }], linhas: todas });
    }
    case "maior": {
      const valor = todas.length ? todas[0].percentual : null; // vêm em ordem decrescente de percentual
      return devolver({ formato: "pct", titulo: "Maior aumento", valor, conta: [{ rotulo: "Maior", conta: `o maior percentual das ${todas.length} alterações = ${numBr(valor)}%` }], linhas: todas });
    }
    case "mes": {
      const mes = exigirMes(p);
      const linhas = aumentos.filter((l) => l.mes === mes);
      return devolver({
        formato: "int", titulo: `Aumentos de ${rotuloMes(mes)}`, subtitulo: "mês da data da alteração", valor: linhas.length,
        conta: [
          { rotulo: "Aumentos", conta: `${linhas.length}` },
          { rotulo: "Mediana", conta: `${numBr(mediana(linhas.map((l) => l.percentual)))}%` },
          { rotulo: "Média", conta: `${numBr(media(linhas.map((l) => l.percentual)))}%` },
        ],
        linhas,
      });
    }
    case "motivo": { const g = exigirGrupo(p); return daMediana(`Motivo: ${g}`, todas.filter((l) => l.motivo === g && l.percentual !== 0)); }
    case "centroCusto": { const g = exigirGrupo(p); return daMediana(`Centro de custo: ${g}`, aumentos.filter((l) => l.centroCusto === g)); }
    case "cargo": { const g = exigirGrupo(p); return daMediana(`Cargo: ${g}`, aumentos.filter((l) => l.cargo === g)); }
    default: {
      const g = exigirGrupo(p);
      const linhas = todas.filter((l) => l.faixa === g);
      return devolver({ formato: "int", titulo: `Faixa: ${g}`, valor: linhas.length, conta: [{ rotulo: g, conta: `alterações nesta faixa = ${linhas.length}` }], linhas });
    }
  }
}
