import { Prisma } from "@prisma/client";
import { consulta, fimDoMes, Grupo, inicioDoMes, mesesDoPeriodo, pct, rotuloMes, suprimir } from "./comum";
import { condicoesColaborador, FiltroRh, GRUPO_MINIMO, somarMeses } from "./filtros";
import { iniciativaDaCausa, ROTULO_INICIATIVA } from "./dominios";

// Turnover. Fórmula clássica: ((admissões + desligamentos) / 2) / headcount médio. Por contar entradas
// e saídas, ela só mede "giro"; a retenção de verdade (quem fica) sai das coortes de admissão, que
// olham cada leva de admitidos e perguntam quantos continuavam ativos depois de 90 dias, 6 e 12 meses
// (a tela mostra só o agregado delas, nos KPIs).

const dia = (iso: string, n: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

interface ContagemLocal {
  hcIni: number;
  hcFim: number;
  adm: number;
  desl: number;
}

const hcMedioDe = (meses: ContagemLocal[]) => (meses.length ? meses.reduce((s, m) => s + (m.hcIni + m.hcFim) / 2, 0) / meses.length : 0);

/** Turnover de um mês, em %. Sem ninguém no início nem no fim não há por quem dividir: null. */
export function turnoverDoMes(m: ContagemLocal): number | null {
  const medio = (m.hcIni + m.hcFim) / 2;
  return medio ? pct((m.adm + m.desl) / 2, medio, 2) : null;
}

// Local da matriz: agrupa pelo NOME, então o detalhe de uma célula filtra pela mesma expressão.
const ROTULO_LOCAL = Prisma.sql`COALESCE(NULLIF(btrim(lo.nomloc), ''), c.numloc::text, 'Sem local')`;
const JUNCAO_LOCAL = Prisma.sql`LEFT JOIN hcm_locais lo ON lo.taborg = c.taborg AND lo.numloc = c.numloc`;

/** Quem conta em cada termo da fórmula no mês `ms.mes`. A matriz conta e o detalhe lista pelas mesmas condições. */
function criteriosDoMes(f: FiltroRh) {
  const inicio = inicioDoMes("ms.mes", f);
  const fim = fimDoMes("ms.mes", f);
  return {
    noInicio: Prisma.sql`(c.datadm < ${inicio} AND (c.sitafa <> 7 OR c.datafa >= ${inicio}))`,
    noFim: Prisma.sql`(c.datadm <= ${fim} AND (c.sitafa <> 7 OR c.datafa > ${fim}))`,
    admitido: Prisma.sql`(c.datadm BETWEEN ${inicio} AND ${fim})`,
    desligado: Prisma.sql`(c.sitafa = 7 AND c.datafa BETWEEN ${inicio} AND ${fim})`,
  };
}

/** Turnover de cada local de trabalho (o atual do cadastro), mês a mês e no período, com as mesmas
 * condições de data e a mesma fórmula do quadro mensal geral. */
async function turnoverPorLocal(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const k = criteriosDoMes(f);
  const linhas = await consulta<{ mes: string; local: string; hc_ini: number; hc_fim: number; adm: number; desl: number }>(Prisma.sql`
    SELECT to_char(ms.mes, 'YYYY-MM') AS mes,
      ${ROTULO_LOCAL} AS local,
      count(*) FILTER (WHERE ${k.noInicio})::int AS hc_ini,
      count(*) FILTER (WHERE ${k.noFim})::int AS hc_fim,
      count(*) FILTER (WHERE ${k.admitido})::int AS adm,
      count(*) FILTER (WHERE ${k.desligado})::int AS desl
    FROM ${mesesDoPeriodo(f)}
    CROSS JOIN hcm_colaboradores c
    ${JUNCAO_LOCAL}
    WHERE ${cond}
    GROUP BY 1, 2
    ORDER BY 1, 2`);

  const porLocal = new Map<string, (ContagemLocal & { mes: string })[]>();
  for (const l of linhas) {
    const meses = porLocal.get(l.local) ?? [];
    meses.push({ mes: l.mes, hcIni: l.hc_ini, hcFim: l.hc_fim, adm: l.adm, desl: l.desl });
    porLocal.set(l.local, meses);
  }

  // Local sem ninguém no quadro e sem movimento no período (extinto, só com desligados antigos) não entra.
  let locais = [...porLocal.entries()]
    .map(([rotulo, meses]) => ({ rotulo, meses }))
    .filter((l) => l.meses.some((m) => m.hcIni || m.hcFim || m.adm || m.desl));

  // Papel só-agregado: locais pequenos somam numa linha "Demais" (contadores somados antes do %).
  if (!individual) {
    const pequenos = locais.filter((l) => hcMedioDe(l.meses) < GRUPO_MINIMO);
    locais = locais.filter((l) => hcMedioDe(l.meses) >= GRUPO_MINIMO);
    if (pequenos.length) {
      const soma = pequenos[0].meses.map((m, i) =>
        pequenos.reduce(
          (s, l) => ({ mes: s.mes, hcIni: s.hcIni + l.meses[i].hcIni, hcFim: s.hcFim + l.meses[i].hcFim, adm: s.adm + l.meses[i].adm, desl: s.desl + l.meses[i].desl }),
          { mes: m.mes, hcIni: 0, hcFim: 0, adm: 0, desl: 0 }
        )
      );
      if (hcMedioDe(soma) >= GRUPO_MINIMO) locais.push({ rotulo: `Demais (grupos com menos de ${GRUPO_MINIMO})`, meses: soma });
    }
  }

  return locais
    .map((l) => {
      const medio = hcMedioDe(l.meses);
      const adm = l.meses.reduce((s, m) => s + m.adm, 0);
      const desl = l.meses.reduce((s, m) => s + m.desl, 0);
      return {
        rotulo: l.rotulo,
        headcountMedio: Math.round(medio * 10) / 10,
        admissoes: adm,
        desligamentos: desl,
        turnover: medio ? pct((adm + desl) / 2, medio, 2) : null,
        meses: l.meses.map((m) => ({ mes: m.mes, rotulo: rotuloMes(m.mes), admissoes: m.adm, desligamentos: m.desl, turnover: turnoverDoMes(m) })),
      };
    })
    .sort((a, b) => b.headcountMedio - a.headcountMedio || a.rotulo.localeCompare(b.rotulo, "pt-BR"));
}

/** As pessoas por trás de uma célula de "Turnover por local" (um local num mês), com o mesmo filtro da tela. Os contadores saem da
 * própria lista, então fecham com ela. */
export async function detalheTurnover(f: FiltroRh, local: string, mes: string) {
  const k = criteriosDoMes(f);
  const linhas = await consulta<{
    numemp: number; tipcol: number; numcad: number; nomfun: string | null; datadm: Date | null; datdem: Date | null; causa: string | null;
    no_inicio: boolean; no_fim: boolean; admitido: boolean; desligado: boolean;
  }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun, c.datadm,
      CASE WHEN c.sitafa = 7 THEN c.datafa END AS datdem,
      CASE WHEN c.sitafa = 7 THEN btrim(ca.desdem) END AS causa,
      COALESCE(${k.noInicio}, false) AS no_inicio,
      COALESCE(${k.noFim}, false) AS no_fim,
      COALESCE(${k.admitido}, false) AS admitido,
      COALESCE(${k.desligado}, false) AS desligado
    FROM (SELECT ${`${mes}-01`}::date AS mes) ms
    CROSS JOIN hcm_colaboradores c
    ${JUNCAO_LOCAL}
    LEFT JOIN hcm_causas_demissao ca ON ca.caudem = c.caudem
    WHERE ${condicoesColaborador(f)} AND ${ROTULO_LOCAL} = ${local}
      AND (${k.noInicio} OR ${k.noFim} OR ${k.admitido} OR ${k.desligado})
    ORDER BY c.nomfun, c.numemp, c.tipcol, c.numcad`);

  const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  const pessoas = linhas.map((l) => ({
    numemp: l.numemp,
    tipcol: l.tipcol,
    numcad: l.numcad,
    nome: l.nomfun,
    admissao: iso(l.datadm),
    desligamento: iso(l.datdem),
    causa: l.causa,
    noInicio: l.no_inicio,
    noFim: l.no_fim,
    admitido: l.admitido,
    desligado: l.desligado,
  }));
  // Quem entrou ou saiu no mês vem primeiro (é o numerador da conta); dentro de cada grupo, a ordem por nome da consulta.
  const movimento = (p: (typeof pessoas)[number]) => Number(p.admitido || p.desligado);
  pessoas.sort((a, b) => movimento(b) - movimento(a));
  const contagem = {
    hcIni: pessoas.filter((p) => p.noInicio).length,
    hcFim: pessoas.filter((p) => p.noFim).length,
    adm: pessoas.filter((p) => p.admitido).length,
    desl: pessoas.filter((p) => p.desligado).length,
  };
  // O primeiro e o último mês podem estar cortados pelo período.
  const primeiro = `${mes}-01`;
  const ultimo = dia(somarMeses(primeiro, 1), -1);
  return {
    local,
    mes,
    rotulo: rotuloMes(mes),
    inicio: primeiro > f.de ? primeiro : f.de,
    fim: ultimo < f.ate ? ultimo : f.ate,
    headcountInicio: contagem.hcIni,
    headcountFim: contagem.hcFim,
    headcountMedio: (contagem.hcIni + contagem.hcFim) / 2,
    admissoes: contagem.adm,
    desligamentos: contagem.desl,
    turnover: turnoverDoMes(contagem),
    pessoas,
  };
}

/** O quadro de cada mês do período: headcount no início e no fim, movimentos e o turnover do mês. */
async function contagemMensal(f: FiltroRh) {
  const cond = condicoesColaborador(f);

  const mensal = await consulta<{ mes: string; hc_ini: number; hc_fim: number; adm: number; desl: number; desl_voluntarios: number; desl_empresa: number }>(Prisma.sql`
    SELECT to_char(ms.mes, 'YYYY-MM') AS mes,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond}
         AND c.datadm < ${inicioDoMes("ms.mes", f)}
         AND (c.sitafa <> 7 OR c.datafa >= ${inicioDoMes("ms.mes", f)}))::int AS hc_ini,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond}
         AND c.datadm <= ${fimDoMes("ms.mes", f)}
         AND (c.sitafa <> 7 OR c.datafa > ${fimDoMes("ms.mes", f)}))::int AS hc_fim,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond}
         AND c.datadm BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS adm,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond} AND c.sitafa = 7
         AND c.datafa BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS desl,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond} AND c.sitafa = 7 AND c.caudem IN (3, 4, 11, 14)
         AND c.datafa BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS desl_voluntarios,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond} AND c.sitafa = 7 AND c.caudem IN (1, 2, 13, 15)
         AND c.datafa BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS desl_empresa
    FROM ${mesesDoPeriodo(f)}
    ORDER BY ms.mes`);

  return mensal.map((m) => {
    const medio = (m.hc_ini + m.hc_fim) / 2;
    return {
      mes: m.mes,
      rotulo: rotuloMes(m.mes),
      headcountInicio: m.hc_ini,
      headcountFim: m.hc_fim,
      headcountMedio: medio,
      admissoes: m.adm,
      desligamentos: m.desl,
      desligamentosVoluntarios: m.desl_voluntarios,
      desligamentosPelaEmpresa: m.desl_empresa,
      turnover: medio ? pct((m.adm + m.desl) / 2, medio, 2) : null,
    };
  });
}

type MesDoQuadro = Awaited<ReturnType<typeof contagemMensal>>[number];

type MovimentoDoMes = Pick<MesDoQuadro, "headcountInicio" | "headcountFim" | "admissoes" | "desligamentos">;

/** Totais de uma sequência de meses e o turnover dela: ((adm + desl) / 2) sobre a média dos headcounts médios mensais. */
export function resumoDosMeses(meses: MovimentoDoMes[]) {
  const admissoes = meses.reduce((s, m) => s + m.admissoes, 0);
  const desligamentos = meses.reduce((s, m) => s + m.desligamentos, 0);
  const headcountMedio = meses.length ? meses.reduce((s, m) => s + (m.headcountInicio + m.headcountFim) / 2, 0) / meses.length : 0;
  return { admissoes, desligamentos, headcountMedio, turnover: headcountMedio ? pct((admissoes + desligamentos) / 2, headcountMedio, 2) : null };
}

/** Média simples dos turnovers de cada mês (a "média mensal" da planilha do DHO). Mês sem headcount não entra. */
export function mediaMensal(meses: MovimentoDoMes[]): number | null {
  const taxas = meses
    .map((m) => ({ medio: (m.headcountInicio + m.headcountFim) / 2, giro: (m.admissoes + m.desligamentos) / 2 }))
    .filter((m) => m.medio)
    .map((m) => (m.giro / m.medio) * 100);
  return taxas.length ? Math.round((taxas.reduce((s, v) => s + v, 0) / taxas.length) * 100) / 100 : null;
}

/** "AAAA-MM" do último mês já encerrado em `ate`: o próprio mês se `ate` é o último dia dele; senão o anterior. */
export function mesFechadoAte(ate: string): string {
  const mes = ate.slice(0, 7);
  return dia(ate, 1).slice(0, 7) !== mes ? mes : somarMeses(`${mes}-01`, -1).slice(0, 7);
}

export async function turnover(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);

  const meses = await contagemMensal(f);
  const total = resumoDosMeses(meses);
  const { admissoes: adm, desligamentos: desl, headcountMedio: hcMedio } = total;
  const voluntarios = meses.reduce((s, m) => s + m.desligamentosVoluntarios, 0);
  const pelaEmpresa = meses.reduce((s, m) => s + m.desligamentosPelaEmpresa, 0);
  const hcInicio = meses[0]?.headcountInicio ?? 0;
  const hcFim = meses[meses.length - 1]?.headcountFim ?? 0;
  const mesesNoPeriodo = meses.length || 1;

  // Ano de `ate` e último mês fechado: mesmos recortes de pessoas do filtro, com datas próprias.
  const mesRef = mesFechadoAte(f.ate);
  const [mesesDoAno, mesesDeRef] = await Promise.all([
    contagemMensal({ ...f, de: `${f.ate.slice(0, 4)}-01-01` }),
    contagemMensal({ ...f, de: `${mesRef}-01`, ate: dia(somarMeses(`${mesRef}-01`, 1), -1) }),
  ]);
  const doAno = resumoDosMeses(mesesDoAno);
  const doMes = resumoDosMeses(mesesDeRef);
  const umaCasa = (v: number) => Math.round(v * 10) / 10;

  // Coortes de admissão dos últimos 24 meses até `ate`, base dos KPIs de retenção. Um horizonte só
  // conta quando a coorte já "amadureceu" (fim do mês da coorte + horizonte <= ate); antes disso a
  // taxa seria inventada.
  const inicioCoortes = `${somarMeses(f.ate, -23).slice(0, 7)}-01`;
  const coortes = await consulta<{ coorte: string; fim_mes: Date; admitidos: number; a90: number; a180: number; a365: number }>(Prisma.sql`
    SELECT to_char(date_trunc('month', c.datadm), 'YYYY-MM') AS coorte,
           (date_trunc('month', c.datadm) + interval '1 month' - interval '1 day')::date AS fim_mes,
           count(*)::int AS admitidos,
           count(*) FILTER (WHERE c.sitafa <> 7 OR c.datafa >= c.datadm + 90)::int AS a90,
           count(*) FILTER (WHERE c.sitafa <> 7 OR c.datafa >= c.datadm + 180)::int AS a180,
           count(*) FILTER (WHERE c.sitafa <> 7 OR c.datafa >= c.datadm + 365)::int AS a365
    FROM hcm_colaboradores c
    WHERE ${cond} AND c.datadm BETWEEN ${inicioCoortes}::date AND ${f.ate}::date
    GROUP BY 1, 2 ORDER BY 1`);

  // Retenção agregada: só coortes maduras no horizonte.
  const agregada = (campo: "a90" | "a180" | "a365", h: number) => {
    let ret = 0;
    let base = 0;
    for (const c of coortes) {
      if (dia(c.fim_mes.toISOString().slice(0, 10), h) <= f.ate) {
        ret += c[campo];
        base += c.admitidos;
      }
    }
    return { retencao: pct(ret, base, 1), base };
  };

  const porTempo = await consulta<{ faixa: string; qtd: number }>(Prisma.sql`
    SELECT CASE
      WHEN c.datafa - c.datadm < 90 THEN '1 Menos de 90 dias'
      WHEN c.datafa - c.datadm < 365 THEN '2 90 dias a 1 ano'
      WHEN c.datafa - c.datadm < 1095 THEN '3 1 a 3 anos'
      WHEN c.datafa - c.datadm < 1825 THEN '4 3 a 5 anos'
      ELSE '5 5 anos ou mais' END AS faixa,
      count(*)::int AS qtd
    FROM hcm_colaboradores c
    WHERE ${cond} AND c.sitafa = 7 AND c.datafa BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1 ORDER BY 1`);

  const porCausa = await consulta<{ caudem: number | null; causa: string | null; qtd: number }>(Prisma.sql`
    SELECT c.caudem, ca.desdem AS causa, count(*)::int AS qtd
    FROM hcm_colaboradores c LEFT JOIN hcm_causas_demissao ca ON ca.caudem = c.caudem
    WHERE ${cond} AND c.sitafa = 7 AND c.datafa BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1, 2 ORDER BY 3 DESC`);

  const iniciativa = new Map<string, number>();
  for (const c of porCausa) {
    const rot = ROTULO_INICIATIVA[iniciativaDaCausa(c.caudem)];
    iniciativa.set(rot, (iniciativa.get(rot) ?? 0) + c.qtd);
  }

  const porCentroCusto = await consulta<{ rotulo: string | null; qtd: number }>(Prisma.sql`
    SELECT COALESCE(NULLIF(btrim(cc.nomccu), ''), NULLIF(btrim(c.codccu), ''), 'Sem centro de custo') AS rotulo, count(*)::int AS qtd
    FROM hcm_colaboradores c LEFT JOIN hcm_centros_custo cc ON cc.numemp = c.numemp AND cc.codccu = c.codccu
    WHERE ${cond} AND c.sitafa = 7 AND c.datafa BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1 ORDER BY 2 DESC LIMIT 15`);

  const semPrefixo = (g: Grupo[]) => g.map((x) => ({ ...x, rotulo: x.rotulo.replace(/^\d /, "") }));

  return {
    periodo: { de: f.de, ate: f.ate, meses: mesesNoPeriodo },
    kpis: {
      turnover: total.turnover,
      turnoverMensalMedio: mediaMensal(meses),
      taxaDesligamento: hcMedio ? pct(desl, hcMedio, 2) : null,
      taxaDesligamentoVoluntario: hcMedio ? pct(voluntarios, hcMedio, 2) : null,
      taxaDesligamentoPelaEmpresa: hcMedio ? pct(pelaEmpresa, hcMedio, 2) : null,
      headcountInicio: hcInicio,
      headcountFim: hcFim,
      headcountMedio: Math.round(hcMedio * 10) / 10,
      admissoes: adm,
      desligamentos: desl,
      retencao90: agregada("a90", 90),
      retencao180: agregada("a180", 180),
      retencao365: agregada("a365", 365),
    },
    ano: { ano: Number(f.ate.slice(0, 4)), ate: f.ate, ...doAno, headcountMedio: umaCasa(doAno.headcountMedio) },
    mesAtual: { mes: mesRef, rotulo: rotuloMes(mesRef), ...doMes, headcountMedio: umaCasa(doMes.headcountMedio) },
    meses,
    porLocal: await turnoverPorLocal(f, individual),
    desligamentosPorTempoDeCasa: semPrefixo(porTempo.map((t) => ({ rotulo: t.faixa, qtd: t.qtd }))),
    desligamentosPorCausa: porCausa.map((c) => ({ rotulo: c.causa ?? "Não informada", qtd: c.qtd })),
    desligamentosPorIniciativa: [...iniciativa.entries()].map(([rotulo, qtd]) => ({ rotulo, qtd })),
    desligamentosPorCentroCusto: suprimir(porCentroCusto.map((c) => ({ rotulo: c.rotulo ?? "Não informado", qtd: c.qtd })), individual),
    definicoes: {
      turnover: "((admissões + desligamentos) / 2) ÷ headcount médio do período.",
      retencao: "Dos admitidos em cada mês, quantos continuavam ativos 90, 180 e 365 dias depois. Só entra a coorte que já completou o horizonte.",
      voluntario: "Desligamento por iniciativa do colaborador (causas 3, 4, 11 e 14 do Senior).",
    },
  };
}
