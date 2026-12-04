import { Prisma } from "@prisma/client";
import {
  arred, consulta, exigirGrupo, exigirMes, Grupo, nomeVisivel, num, numBr, OrigemDoIndicador, PassoDaConta, PedidoDeDetalhe, periodoBr, pessoasEm,
  respostaDeOrigem, rotuloMes, somaDe, suprimir,
} from "./comum";
import { JOIN_POSTO, joinCargo, joinCcu, ROTULO_POSTO, rotuloCargo, rotuloCcu } from "./recortes";
import { condicoesColaborador, FiltroRh, GRUPO_MINIMO } from "./filtros";
import { iniciativaDaCausa, ROTULO_INICIATIVA, TIPO_EVENTO_RESCISAO } from "./dominios";

// Rescisões do período (data de demissão em `de`..`ate`), a partir do cálculo de rescisão do Senior
// (R042RCM). Quem não tem cálculo de rescisão (terceiros, parceiros) não entra aqui, mas entra no
// Turnover, que conta pelo cadastro. Valores: proventos e descontos do próprio cálculo; "líquido" é a
// diferença entre os dois.

export async function rescisoes(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const base = Prisma.sql`
    FROM hcm_rescisoes r
    JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
    WHERE ${cond} AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date`;

  const [t] = await consulta<{ qtd: number; proventos: number; descontos: number; fgts: number; tempo_medio_dias: number | null; precoces: number }>(Prisma.sql`
    SELECT count(*)::int AS qtd,
           COALESCE(sum(r.totpro), 0)::float8 AS proventos,
           COALESCE(sum(r.totdes), 0)::float8 AS descontos,
           COALESCE(sum(r.sldfgt), 0)::float8 AS fgts,
           round(avg(r.datdem - c.datadm)::numeric, 0)::float8 AS tempo_medio_dias,
           count(*) FILTER (WHERE r.datdem - c.datadm < 90)::int AS precoces
    ${base}`);

  const causas = await consulta<{ caudem: number | null; causa: string | null; qtd: number; proventos: number }>(Prisma.sql`
    SELECT r.caudem, ca.desdem AS causa, count(*)::int AS qtd, COALESCE(sum(r.totpro), 0)::float8 AS proventos
    FROM hcm_rescisoes r
    JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
    LEFT JOIN hcm_causas_demissao ca ON ca.caudem = r.caudem
    WHERE ${cond} AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1, 2 ORDER BY 3 DESC`);

  const iniciativa = new Map<string, { qtd: number; proventos: number }>();
  for (const c of causas) {
    const rot = ROTULO_INICIATIVA[iniciativaDaCausa(c.caudem)];
    const atual = iniciativa.get(rot) ?? { qtd: 0, proventos: 0 };
    iniciativa.set(rot, { qtd: atual.qtd + c.qtd, proventos: atual.proventos + c.proventos });
  }

  // Eventos da rescisão por grupo (R042RCV.TclRcs). O sinal vem do tipo do evento: proventos somam,
  // descontos subtraem do "valor líquido do grupo"; aqui mostramos o valor absoluto de cada grupo.
  const eventos = await consulta<{ tclrcs: number; qtd: number; valor: number }>(Prisma.sql`
    SELECT v.tclrcs, count(DISTINCT (v.numemp, v.tipcol, v.numcad))::int AS qtd, COALESCE(sum(v.valeve), 0)::float8 AS valor
    FROM hcm_verbas_rescisao v
    JOIN hcm_rescisoes r ON r.numemp = v.numemp AND r.tipcol = v.tipcol AND r.numcad = v.numcad
    JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
    WHERE ${cond} AND v.removido_em_senior IS NULL AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1 ORDER BY 3 DESC`);
  const porGrupoEvento = new Map<string, { qtd: number; valor: number }>();
  for (const e of eventos) {
    const rot = TIPO_EVENTO_RESCISAO[e.tclrcs] ?? `Evento ${e.tclrcs}`;
    const atual = porGrupoEvento.get(rot) ?? { qtd: 0, valor: 0 };
    porGrupoEvento.set(rot, { qtd: Math.max(atual.qtd, e.qtd), valor: atual.valor + e.valor });
  }

  const evolucao = await consulta<{ mes: string; qtd: number; proventos: number; descontos: number; fgts: number }>(Prisma.sql`
    SELECT to_char(date_trunc('month', r.datdem), 'YYYY-MM') AS mes, count(*)::int AS qtd,
           COALESCE(sum(r.totpro), 0)::float8 AS proventos, COALESCE(sum(r.totdes), 0)::float8 AS descontos,
           COALESCE(sum(r.sldfgt), 0)::float8 AS fgts
    ${base} GROUP BY 1 ORDER BY 1`);

  const dimensao = async (expr: string, join: string) =>
    consulta<{ rotulo: string | null; qtd: number; proventos: number; descontos: number }>(Prisma.sql`
      SELECT ${Prisma.raw(expr)} AS rotulo, count(*)::int AS qtd,
             COALESCE(sum(r.totpro), 0)::float8 AS proventos, COALESCE(sum(r.totdes), 0)::float8 AS descontos
      FROM hcm_rescisoes r
      JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
      ${Prisma.raw(join)}
      WHERE ${cond} AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date
      GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 20`);

  const [porCentroCusto, porCargo, porPosto] = await Promise.all([
    dimensao(rotuloCcu(), joinCcu()),
    dimensao(rotuloCargo(), joinCargo()),
    dimensao(ROTULO_POSTO, JOIN_POSTO),
  ]);
  const grupo = (linhas: { rotulo: string | null; qtd: number; proventos: number; descontos: number }[]) =>
    suprimir(linhas.map((l) => ({ rotulo: l.rotulo ?? "Não informado", qtd: l.qtd, proventos: l.proventos, descontos: l.descontos })), individual, ["proventos", "descontos"]);

  // Lista nominal: só quem vê o individual.
  const lista = individual
    ? await consulta<{ nome: string; datadm: Date; datdem: Date; causa: string | null; proventos: number; descontos: number; fgts: number }>(Prisma.sql`
        SELECT c.nomfun AS nome, c.datadm, r.datdem, ca.desdem AS causa, COALESCE(r.totpro, 0)::float8 AS proventos,
               COALESCE(r.totdes, 0)::float8 AS descontos, COALESCE(r.sldfgt, 0)::float8 AS fgts
        FROM hcm_rescisoes r
        JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
        LEFT JOIN hcm_causas_demissao ca ON ca.caudem = r.caudem
        WHERE ${cond} AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date
        ORDER BY r.datdem DESC, c.nomfun LIMIT 100`)
    : null;

  const liquido = t.proventos - t.descontos;
  const semDados = t.qtd === 0;
  // Com menos de GRUPO_MINIMO rescisões no recorte, qualquer total é o valor de uma pessoa.
  const escondeValores = !individual && t.qtd > 0 && t.qtd < GRUPO_MINIMO;
  const v = (x: number): number | null => (escondeValores ? null : x);
  return {
    periodo: { de: f.de, ate: f.ate },
    kpis: {
      rescisoes: t.qtd,
      proventos: v(t.proventos),
      descontos: v(t.descontos),
      liquido: v(liquido),
      saldoFgts: v(t.fgts),
      custoMedioPorRescisao: semDados || escondeValores ? null : Math.round(t.proventos / t.qtd),
      tempoMedioDeCasaDias: t.tempo_medio_dias,
      desligamentosPrecoces: t.precoces,
      desligamentosPrecocesPct: semDados ? null : Math.round((t.precoces / t.qtd) * 1000) / 10,
    },
    causas: causas.map((c) => ({ rotulo: c.causa ?? "Não informada", qtd: c.qtd, proventos: !individual && c.qtd < GRUPO_MINIMO ? null : c.proventos })),
    iniciativa: [...iniciativa.entries()].map(([rotulo, g]) => ({ rotulo, qtd: g.qtd, proventos: !individual && g.qtd < GRUPO_MINIMO ? null : g.proventos })),
    eventos: escondeValores ? [] : [...porGrupoEvento.entries()].map(([rotulo, g]) => ({ rotulo, qtd: g.qtd, valor: g.valor })).sort((a, b) => Math.abs(b.valor) - Math.abs(a.valor)),
    evolucao: evolucao.map((e) => {
      const esconde = !individual && e.qtd < GRUPO_MINIMO;
      return { mes: e.mes, rotulo: rotuloMes(e.mes), qtd: e.qtd, proventos: esconde ? null : e.proventos, descontos: esconde ? null : e.descontos, saldoFgts: esconde ? null : e.fgts };
    }),
    porCentroCusto: grupo(porCentroCusto),
    porCargo: grupo(porCargo),
    porPosto: grupo(porPosto),
    lista: lista?.map((l) => ({ nome: nomeVisivel(l.nome, true), admissao: l.datadm, demissao: l.datdem, causa: l.causa, proventos: l.proventos, descontos: l.descontos, saldoFgts: l.fgts })) ?? null,
    definicoes: {
      proventos: "Total de proventos do cálculo de rescisão (R042RCM.TotPro).",
      descontos: "Total de descontos do cálculo de rescisão (R042RCM.TotDes).",
      precoce: "Desligamento com menos de 90 dias de casa.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem: GET /rh/rescisoes/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_RESCISOES = ["rescisoes", "proventos", "descontos", "saldoFgts", "custoMedio", "precoce", "causa", "iniciativa", "mes", "tipoEvento", "centroCusto", "cargo", "posto"] as const;

interface RescisaoDeOrigem {
  numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string | null; demissao: string; mes: string; causa: string;
  iniciativa: string; diasDeCasa: number | null; centroCusto: string; cargo: string; posto: string; proventos: number; descontos: number;
  liquido: number; saldoFgts: number;
}

async function linhasDeRescisao(f: FiltroRh): Promise<RescisaoDeOrigem[]> {
  const linhas = await consulta<{
    numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string | null; demissao: string; caudem: number | null; causa: string | null;
    dias: number | null; ccu: string; cargo: string; posto: string; proventos: number; descontos: number; fgts: number;
  }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.datadm::text AS admissao, r.datdem::text AS demissao, r.caudem, cd.desdem AS causa,
           (r.datdem - c.datadm)::int AS dias, ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo, ${Prisma.raw(ROTULO_POSTO)} AS posto,
           COALESCE(r.totpro, 0)::float8 AS proventos, COALESCE(r.totdes, 0)::float8 AS descontos, COALESCE(r.sldfgt, 0)::float8 AS fgts
    FROM hcm_rescisoes r
    JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
    LEFT JOIN hcm_causas_demissao cd ON cd.caudem = r.caudem
    ${Prisma.raw(joinCcu())} ${Prisma.raw(joinCargo())} ${Prisma.raw(JOIN_POSTO)}
    WHERE ${condicoesColaborador(f)} AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date
    ORDER BY r.datdem DESC, c.nomfun`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, admissao: l.admissao, demissao: l.demissao, mes: l.demissao.slice(0, 7),
    causa: l.causa ?? "Não informada", iniciativa: ROTULO_INICIATIVA[iniciativaDaCausa(l.caudem)], diasDeCasa: l.dias, centroCusto: l.ccu, cargo: l.cargo,
    posto: l.posto, proventos: l.proventos, descontos: l.descontos, liquido: arred(l.proventos - l.descontos), saldoFgts: l.fgts,
  }));
}

interface VerbaDeRescisao { numemp: number; tipcol: number; numcad: number; nome: string | null; demissao: string; grupoEvento: string; evento: string; centroCusto: string; valor: number }

async function verbasDeRescisao(f: FiltroRh): Promise<VerbaDeRescisao[]> {
  const linhas = await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string | null; demissao: string; tclrcs: number; evento: string | null; ccu: string; valor: number }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, r.datdem::text AS demissao, v.tclrcs, btrim(e.deseve) AS evento,
           ${Prisma.raw(rotuloCcu())} AS ccu, COALESCE(sum(v.valeve), 0)::float8 AS valor
    FROM hcm_verbas_rescisao v
    JOIN hcm_rescisoes r ON r.numemp = v.numemp AND r.tipcol = v.tipcol AND r.numcad = v.numcad
    JOIN hcm_colaboradores c ON c.numemp = r.numemp AND c.tipcol = r.tipcol AND c.numcad = r.numcad
    LEFT JOIN hcm_eventos e ON e.codtab = v.tabeve AND e.codeve = v.codeve
    ${Prisma.raw(joinCcu())}
    WHERE ${condicoesColaborador(f)} AND v.removido_em_senior IS NULL AND r.removido_em_senior IS NULL AND r.datdem BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8 ORDER BY 5 DESC, 4, 6`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, demissao: l.demissao, grupoEvento: TIPO_EVENTO_RESCISAO[l.tclrcs] ?? `Evento ${l.tclrcs}`,
    evento: l.evento ?? "", centroCusto: l.ccu, valor: l.valor,
  }));
}

export async function detalheRescisoes(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const periodo = periodoBr(f);
  const NOTA = "Cálculo de rescisão do Senior (R042RCM), pela data de demissão. Terceiros e parceiros não têm cálculo.";
  if (p.indicador === "tipoEvento") {
    const g = exigirGrupo(p);
    const linhas = (await verbasDeRescisao(f)).filter((l) => l.grupoEvento === g);
    const valor = arred(somaDe(linhas, (l) => l.valor));
    return respostaDeOrigem<VerbaDeRescisao>(
      { tipoLinha: "verbasRescisao", formato: "moeda", titulo: `Tipo de evento: ${g}`, subtitulo: periodo, valor, conta: [{ rotulo: g, conta: `soma de ${linhas.length} verbas (${pessoasEm(linhas)} rescisões) = ${numBr(valor)}` }], nota: "Verbas do cálculo de rescisão (R042RCV).", linhas },
      individual, "centroCusto", ["valor"]
    );
  }
  const todas = await linhasDeRescisao(f);
  const devolver = (o: Omit<OrigemDoIndicador<RescisaoDeOrigem>, "tipoLinha" | "nota"> & { nota?: string }) =>
    respostaDeOrigem<RescisaoDeOrigem>({ ...o, tipoLinha: "rescisoes", nota: o.nota ?? NOTA }, individual, "centroCusto", ["proventos", "descontos"]);
  const contagem = (titulo: string, subtitulo: string, linhas: RescisaoDeOrigem[]) =>
    devolver({ formato: "int", titulo, subtitulo, valor: linhas.length, conta: [{ rotulo: titulo, conta: `rescisões com data de demissão no período = ${linhas.length}` }], linhas });
  const soma = (titulo: string, subtitulo: string, linhas: RescisaoDeOrigem[], campo: "proventos" | "descontos" | "saldoFgts") => {
    const valor = arred(somaDe(linhas, (l) => l[campo]));
    return devolver({ formato: "moeda", titulo, subtitulo, valor, conta: [{ rotulo: titulo, conta: `soma de ${linhas.length} rescisões = ${numBr(valor)}` }], linhas });
  };

  switch (p.indicador) {
    case "rescisoes": {
      const dias = todas.filter((l) => l.diasDeCasa != null);
      const mediaDias = dias.length ? Math.round(somaDe(dias, (l) => l.diasDeCasa!) / dias.length) : null;
      const conta: PassoDaConta[] = [{ rotulo: "Rescisões", conta: `com data de demissão no período = ${todas.length}` }, { rotulo: "Tempo de casa médio", conta: `${numBr(mediaDias)} dias` }];
      return devolver({ formato: "int", titulo: "Rescisões", subtitulo: periodo, valor: todas.length, conta, linhas: todas });
    }
    case "proventos": return soma("Proventos", periodo, todas, "proventos");
    case "descontos": return soma("Descontos", periodo, todas, "descontos");
    case "saldoFgts": return soma("Saldo de FGTS", periodo, todas, "saldoFgts");
    case "custoMedio": {
      const total = somaDe(todas, (l) => l.proventos);
      const valor = todas.length ? Math.round(total / todas.length) : null;
      return devolver({
        formato: "moeda", titulo: "Custo médio por rescisão", subtitulo: periodo, valor,
        conta: [{ rotulo: "Proventos", conta: numBr(arred(total)) }, { rotulo: "Custo médio", conta: `${numBr(arred(total))} ÷ ${todas.length} rescisões = ${numBr(valor)} (sem centavos)` }],
        linhas: todas,
      });
    }
    case "precoce": {
      const linhas = todas.filter((l) => l.diasDeCasa != null && l.diasDeCasa < 90);
      const valor = todas.length ? Math.round((linhas.length / todas.length) * 1000) / 10 : null;
      return devolver({
        formato: "pct", titulo: "Saída precoce (menos de 90 dias)", subtitulo: periodo, valor,
        conta: [{ rotulo: "Saídas precoces", conta: `${linhas.length} de ${todas.length} rescisões` }, { rotulo: "Percentual", conta: `${linhas.length} ÷ ${todas.length} = ${numBr(valor)}%` }],
        nota: "Só as saídas com menos de 90 dias de casa aparecem na lista; o percentual é sobre todas as rescisões do período.",
        linhas,
      });
    }
    case "causa": { const g = exigirGrupo(p); return contagem(`Causa: ${g}`, periodo, todas.filter((l) => l.causa === g)); }
    case "iniciativa": { const g = exigirGrupo(p); return contagem(`Quem decidiu: ${g}`, periodo, todas.filter((l) => l.iniciativa === g)); }
    case "centroCusto": { const g = exigirGrupo(p); return contagem(`Centro de custo: ${g}`, periodo, todas.filter((l) => l.centroCusto === g)); }
    case "cargo": { const g = exigirGrupo(p); return contagem(`Cargo: ${g}`, periodo, todas.filter((l) => l.cargo === g)); }
    case "posto": { const g = exigirGrupo(p); return contagem(`Posto: ${g}`, periodo, todas.filter((l) => l.posto === g)); }
    default: {
      const mes = exigirMes(p);
      const linhas = todas.filter((l) => l.mes === mes);
      return devolver({
        formato: "int", titulo: `Rescisões de ${rotuloMes(mes)}`, subtitulo: "mês da data de demissão", valor: linhas.length,
        conta: [
          { rotulo: "Rescisões", conta: `${linhas.length}` },
          { rotulo: "Proventos", conta: numBr(arred(somaDe(linhas, (l) => l.proventos))) },
          { rotulo: "Descontos", conta: numBr(arred(somaDe(linhas, (l) => l.descontos))) },
          { rotulo: "Saldo de FGTS", conta: numBr(arred(somaDe(linhas, (l) => l.saldoFgts))) },
        ],
        linhas,
      });
    }
  }
}
