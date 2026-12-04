import { Prisma } from "@prisma/client";
import {
  consulta, dataBr, exigirGrupo, exigirMes, fimDoMes, Grupo, inicioDoMes, mesesDoPeriodo, noMes, numBr, OrigemDoIndicador, PassoDaConta, PedidoDeDetalhe,
  pct, periodoBr, respostaDeOrigem, rotuloMes, suprimir, ultimoDiaDoMes,
} from "./comum";
import { joinCargo, joinCcu, rotuloCargo, rotuloCcu } from "./recortes";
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
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond} AND c.sitafa = 7 AND c.caudem IN (${Prisma.join(INICIATIVA_VOLUNTARIA)})
         AND c.datafa BETWEEN ${inicioDoMes("ms.mes", f)} AND ${fimDoMes("ms.mes", f)})::int AS desl_voluntarios,
      (SELECT count(*) FROM hcm_colaboradores c WHERE ${cond} AND c.sitafa = 7 AND c.caudem IN (${Prisma.join(INICIATIVA_DA_EMPRESA)})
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

// Causas de desligamento (R042CAU) por quem decidiu.
const INICIATIVA_VOLUNTARIA = [3, 4, 11, 14];
const INICIATIVA_DA_EMPRESA = [1, 2, 13, 15];

const FAIXA_TEMPO_DE_CASA = `CASE
      WHEN c.datafa - c.datadm < 90 THEN '1 Menos de 90 dias'
      WHEN c.datafa - c.datadm < 365 THEN '2 90 dias a 1 ano'
      WHEN c.datafa - c.datadm < 1095 THEN '3 1 a 3 anos'
      WHEN c.datafa - c.datadm < 1825 THEN '4 3 a 5 anos'
      ELSE '5 5 anos ou mais' END`;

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
    SELECT ${Prisma.raw(FAIXA_TEMPO_DE_CASA)} AS faixa,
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
    SELECT ${Prisma.raw(rotuloCcu())} AS rotulo, count(*)::int AS qtd
    FROM hcm_colaboradores c ${Prisma.raw(joinCcu())}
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

// ---------------------------------------------------------------------------------------------
// Detalhe de origem dos indicadores: GET /rh/turnover/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_TURNOVER = [
  "turnover", "taxaDesligamento", "admissoes", "desligamentos", "headcount", "mesAtual", "ano", "mediaMensal", "mes",
  "retencao90", "retencao180", "retencao365", "tempoDeCasa", "iniciativa", "causa", "centroCusto", "headcountFim",
] as const;

interface PessoaDoTurnover {
  numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string | null; desligamento: string | null; causa: string | null;
  iniciativa: string | null; faixaTempoDeCasa: string | null; diasDeCasa: number | null; centroCusto: string; cargo: string;
  noInicio: boolean; noFim: boolean; admitido: boolean; desligado: boolean; voluntario: boolean; pelaEmpresa: boolean;
}

/** Quem entra na conta do período `f.de`..`f.ate`: quem estava no quadro na entrada ou na saída dele, os admitidos e os desligados. As
 * condições são as mesmas da contagem mensal, aplicadas às pontas do período (um mês é só um período menor). */
async function pessoasDoPeriodo(f: FiltroRh): Promise<PessoaDoTurnover[]> {
  const noInicio = Prisma.sql`(c.datadm < ${f.de}::date AND (c.sitafa <> 7 OR c.datafa >= ${f.de}::date))`;
  const noFim = Prisma.sql`(c.datadm <= ${f.ate}::date AND (c.sitafa <> 7 OR c.datafa > ${f.ate}::date))`;
  const admitido = Prisma.sql`(c.datadm BETWEEN ${f.de}::date AND ${f.ate}::date)`;
  const desligado = Prisma.sql`(c.sitafa = 7 AND c.datafa BETWEEN ${f.de}::date AND ${f.ate}::date)`;
  const linhas = await consulta<{
    numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string | null; desligamento: string | null; caudem: number | null;
    causa: string | null; faixa: string | null; dias: number | null; ccu: string; cargo: string; no_inicio: boolean; no_fim: boolean; admitido: boolean; desligado: boolean;
  }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.datadm::text AS admissao,
      CASE WHEN c.sitafa = 7 THEN c.datafa::text END AS desligamento,
      CASE WHEN c.sitafa = 7 THEN c.caudem END AS caudem,
      CASE WHEN c.sitafa = 7 THEN cd.desdem END AS causa,
      CASE WHEN c.sitafa = 7 THEN ${Prisma.raw(FAIXA_TEMPO_DE_CASA)} END AS faixa,
      CASE WHEN c.sitafa = 7 THEN (c.datafa - c.datadm)::int END AS dias,
      ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo,
      COALESCE(${noInicio}, false) AS no_inicio, COALESCE(${noFim}, false) AS no_fim,
      COALESCE(${admitido}, false) AS admitido, COALESCE(${desligado}, false) AS desligado
    FROM hcm_colaboradores c
    LEFT JOIN hcm_causas_demissao cd ON cd.caudem = c.caudem
    ${Prisma.raw(joinCcu())} ${Prisma.raw(joinCargo())}
    WHERE ${condicoesColaborador(f)} AND (${noInicio} OR ${noFim} OR ${admitido} OR ${desligado})
    ORDER BY c.nomfun, c.numemp, c.tipcol, c.numcad`);
  const pessoas = linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, admissao: l.admissao, desligamento: l.desligamento,
    // Causa, iniciativa e tempo de casa só de quem saiu dentro do período.
    causa: l.desligado ? (l.causa ?? "Não informada") : null,
    iniciativa: l.desligado ? ROTULO_INICIATIVA[iniciativaDaCausa(l.caudem)] : null,
    faixaTempoDeCasa: l.desligado && l.faixa ? l.faixa.replace(/^\d /, "") : null,
    diasDeCasa: l.desligado ? l.dias : null,
    centroCusto: l.ccu, cargo: l.cargo, noInicio: l.no_inicio, noFim: l.no_fim, admitido: l.admitido, desligado: l.desligado,
    voluntario: l.desligado && INICIATIVA_VOLUNTARIA.includes(l.caudem ?? -1),
    pelaEmpresa: l.desligado && INICIATIVA_DA_EMPRESA.includes(l.caudem ?? -1),
  }));
  // Quem entrou ou saiu vem primeiro: é o numerador da conta.
  const movimento = (p: PessoaDoTurnover) => Number(p.admitido || p.desligado);
  return pessoas.sort((a, b) => movimento(b) - movimento(a));
}

interface AdmitidoDaCoorte {
  numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string; marco: string; desligamento: string | null; retido: boolean;
  centroCusto: string; cargo: string;
}

/** Os admitidos das coortes já maduras no horizonte (mesmo recorte do KPI de retenção) e quem continuava no marco. */
async function coorteMadura(f: FiltroRh, horizonte: number): Promise<AdmitidoDaCoorte[]> {
  const inicio = `${somarMeses(f.ate, -23).slice(0, 7)}-01`;
  const linhas = await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string | null; admissao: string; saida: string | null; ccu: string; cargo: string }>(Prisma.sql`
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, c.datadm::text AS admissao, CASE WHEN c.sitafa = 7 THEN c.datafa::text END AS saida,
           ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo
    FROM hcm_colaboradores c ${Prisma.raw(joinCcu())} ${Prisma.raw(joinCargo())}
    WHERE ${condicoesColaborador(f)} AND c.datadm BETWEEN ${inicio}::date AND ${f.ate}::date
    ORDER BY c.datadm, c.nomfun`);
  return linhas
    .filter((l) => dia(ultimoDiaDoMes(l.admissao.slice(0, 7)), horizonte) <= f.ate)
    .map((l) => {
      const marco = dia(l.admissao, horizonte);
      return {
        numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, admissao: l.admissao, marco, desligamento: l.saida,
        retido: !l.saida || l.saida >= marco, centroCusto: l.ccu, cargo: l.cargo,
      };
    });
}

export async function detalheIndicadorTurnover(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const retencao = /^retencao(90|180|365)$/.exec(p.indicador);
  if (retencao) {
    const h = Number(retencao[1]);
    const linhas = await coorteMadura(f, h);
    const retidos = linhas.filter((l) => l.retido).length;
    const valor = pct(retidos, linhas.length, 1);
    return respostaDeOrigem<AdmitidoDaCoorte>(
      {
        tipoLinha: "coorte", formato: "pct", titulo: `Retenção aos ${h === 90 ? "90 dias" : h === 180 ? "6 meses" : "12 meses"}`,
        subtitulo: `admitidos nos 24 meses até ${dataBr(f.ate)}, só os meses de admissão que já completaram o horizonte`, valor,
        conta: [
          { rotulo: "Admitidos observados", conta: `${linhas.length}` },
          { rotulo: "Continuavam no marco", conta: `${retidos} (${linhas.length - retidos} saíram antes)` },
          { rotulo: "Retenção", conta: `${retidos} ÷ ${linhas.length} = ${numBr(valor)}%` },
        ],
        nota: `Marco = admissão + ${h} dias. Continuava quem está ativo ou saiu nesse dia ou depois dele.`,
        linhas,
      },
      individual, "centroCusto"
    );
  }

  const NOTA = "Turnover = ((admissões + desligamentos) ÷ 2) ÷ headcount médio. O headcount médio é a média, entre os meses, de (início + fim) ÷ 2.";
  const devolver = (o: Omit<OrigemDoIndicador<PessoaDoTurnover>, "tipoLinha" | "nota"> & { nota?: string }) =>
    respostaDeOrigem<PessoaDoTurnover>({ ...o, tipoLinha: "pessoasTurnover", nota: o.nota ?? NOTA }, individual, "centroCusto");

  const doTurnover = async (titulo: string, filtro: FiltroRh) => {
    const [meses, linhas] = await Promise.all([contagemMensal(filtro), pessoasDoPeriodo(filtro)]);
    const r = resumoDosMeses(meses);
    const medio = Math.round(r.headcountMedio * 100) / 100;
    return devolver({
      formato: "pct", titulo, subtitulo: periodoBr(filtro), valor: r.turnover,
      conta: [
        { rotulo: "Headcount médio", conta: `média de ${meses.length} ${meses.length === 1 ? "mês" : "meses"} = ${numBr(medio)}` },
        { rotulo: "Admissões", conta: `${r.admissoes}` },
        { rotulo: "Desligamentos", conta: `${r.desligamentos}` },
        { rotulo: "Turnover", conta: `((${r.admissoes} + ${r.desligamentos}) ÷ 2) ÷ ${numBr(medio)} = ${numBr(r.turnover)}%` },
      ],
      linhas,
    });
  };

  if (p.indicador === "turnover") return doTurnover("Turnover do período", f);
  if (p.indicador === "ano") return doTurnover(`Turnover de ${f.ate.slice(0, 4)}`, { ...f, de: `${f.ate.slice(0, 4)}-01-01` });
  if (p.indicador === "mesAtual") {
    const mes = mesFechadoAte(f.ate);
    return doTurnover(`Turnover de ${rotuloMes(mes)}`, { ...f, de: `${mes}-01`, ate: ultimoDiaDoMes(mes) });
  }
  if (p.indicador === "mes") {
    const mes = exigirMes(p);
    return doTurnover(`Turnover de ${rotuloMes(mes)}`, noMes(f, mes));
  }

  const [meses, todas] = await Promise.all([contagemMensal(f), pessoasDoPeriodo(f)]);
  const r = resumoDosMeses(meses);
  const desligados = todas.filter((l) => l.desligado);
  const contagem = (titulo: string, linhas: PessoaDoTurnover[], nota = "Desligamentos com data dentro do período.") =>
    devolver({ formato: "int", titulo, subtitulo: periodoBr(f), valor: linhas.length, conta: [{ rotulo: titulo, conta: `${linhas.length} pessoas` }], nota, linhas });

  switch (p.indicador) {
    case "mediaMensal": {
      const valor = mediaMensal(meses);
      const conta: PassoDaConta[] = meses
        .filter((m) => m.headcountMedio)
        .map((m) => ({ rotulo: m.rotulo, conta: `((${m.admissoes} + ${m.desligamentos}) ÷ 2) ÷ ${numBr(m.headcountMedio)} = ${numBr(m.turnover)}%` }));
      conta.push({ rotulo: "Média simples", conta: `soma das taxas ÷ ${conta.length} = ${numBr(valor)}%` });
      return devolver({ formato: "pct", titulo: "Média mensal do turnover", subtitulo: periodoBr(f), valor, conta, nota: "Mês sem headcount não entra na média.", linhas: todas });
    }
    case "admissoes": return contagem("Admissões", todas.filter((l) => l.admitido), "Admissões com data dentro do período.");
    case "desligamentos": return contagem("Desligamentos", desligados);
    case "taxaDesligamento": {
      const medio = Math.round(r.headcountMedio * 100) / 100;
      const taxa = (n: number) => (r.headcountMedio ? pct(n, r.headcountMedio, 2) : null);
      const valor = taxa(desligados.length);
      const vol = desligados.filter((l) => l.voluntario).length;
      const emp = desligados.filter((l) => l.pelaEmpresa).length;
      return devolver({
        formato: "pct", titulo: "Taxa de desligamento", subtitulo: periodoBr(f), valor,
        conta: [
          { rotulo: "Taxa", conta: `${desligados.length} desligamentos ÷ ${numBr(medio)} de headcount médio = ${numBr(valor)}%` },
          { rotulo: "Voluntário", conta: `${vol} ÷ ${numBr(medio)} = ${numBr(taxa(vol))}%` },
          { rotulo: "Pela empresa", conta: `${emp} ÷ ${numBr(medio)} = ${numBr(taxa(emp))}%` },
        ],
        nota: "A lista traz os desligamentos do período. Voluntário: causas 3, 4, 11 e 14 do Senior; pela empresa: 1, 2, 13 e 15.",
        linhas: desligados,
      });
    }
    case "headcount": {
      const linhas = todas.filter((l) => l.noInicio || l.noFim);
      const ini = linhas.filter((l) => l.noInicio).length;
      const fim = linhas.filter((l) => l.noFim).length;
      return devolver({
        formato: "int", titulo: "Headcount", subtitulo: periodoBr(f), valor: fim,
        conta: [
          { rotulo: "No início", conta: `no quadro ao entrar em ${dataBr(f.de)} = ${ini}` },
          { rotulo: "No fim", conta: `no quadro em ${dataBr(f.ate)} = ${fim}` },
          { rotulo: "Médio", conta: `média de ${meses.length} ${meses.length === 1 ? "mês" : "meses"} = ${numBr(Math.round(r.headcountMedio * 10) / 10)}` },
        ],
        nota: "A lista traz quem estava no quadro no início ou no fim do período; o número acima é o do fim.",
        linhas,
      });
    }
    case "headcountFim": return contagem(`Headcount em ${dataBr(f.ate)}`, todas.filter((l) => l.noFim), "Quem estava no quadro na data final do período.");
    case "tempoDeCasa": { const g = exigirGrupo(p); return contagem(`Saídas por tempo de casa: ${g}`, desligados.filter((l) => l.faixaTempoDeCasa === g)); }
    case "iniciativa": { const g = exigirGrupo(p); return contagem(`Quem decidiu: ${g}`, desligados.filter((l) => l.iniciativa === g)); }
    case "causa": { const g = exigirGrupo(p); return contagem(`Causa: ${g}`, desligados.filter((l) => l.causa === g)); }
    default: { const g = exigirGrupo(p); return contagem(`Desligamentos: ${g}`, desligados.filter((l) => l.centroCusto === g)); }
  }
}
