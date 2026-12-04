import { Prisma } from "@prisma/client";
import {
  consulta, exigirGrupo, exigirMes, FormatoDoValor, horas, nomeVisivel, numBr, PassoDaConta, PedidoDeDetalhe, pct, periodoBr, pessoasEm, respostaDeOrigem,
  rotuloMes, somaDe, suprimir,
} from "./comum";
import { joinCargo, joinCcu, rotuloCargo, rotuloCcu } from "./recortes";
import { condicoesColaborador, FiltroRh, PessoaPonto } from "./filtros";
import { TIPO_COLABORADOR } from "./dominios";

// Absenteísmo pelas situações do ponto (R066SIT, em minutos), classificadas pelo próprio Senior
// (R010SIT.ConAbs). Isso resolve o erro clássico de somar tudo que não é "Trabalhando":
//   ConAbs 2  horas trabalhadas
//   ConAbs 3  faltas não justificadas        } ausência
//   ConAbs 4  faltas justificadas            }
//   ConAbs 5  atestado médico                }
//   ConAbs 1  não considera (férias, licença maternidade, banco de horas, atrasos...)
// Índice de absenteísmo = ausência ÷ (trabalhadas + ausência). Férias e licenças ficam FORA do
// numerador e do denominador, e demitido não conta. Atrasos e saídas antecipadas (situações 101 a
// 106) não são absenteísmo no critério do Senior: aparecem à parte, como pontualidade.

const ATRASO = [103, 104];
const SAIDA_ANTECIPADA = [101, 102, 105, 106];
const DIAS_SEMANA = ["", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

function base(f: FiltroRh, cond: Prisma.Sql, join: Prisma.Sql = Prisma.empty): Prisma.Sql {
  return Prisma.sql`
    FROM hcm_situacao_ponto sp
    JOIN hcm_situacoes st ON st.codsit = sp.codsit
    JOIN hcm_colaboradores c ON c.numemp = sp.numemp AND c.tipcol = sp.tipcol AND c.numcad = sp.numcad
    ${join}
    WHERE ${cond} AND sp.removido_em_senior IS NULL AND sp.datapu BETWEEN ${f.de}::date AND ${f.ate}::date`;
}

const TRABALHADAS = Prisma.sql`sum(sp.qtdhor) FILTER (WHERE st.conabs = 2)`;
const AUSENCIA = Prisma.sql`sum(sp.qtdhor) FILTER (WHERE st.conabs IN (3, 4, 5))`;

const CLASSE_AUSENCIA: Record<number, string> = { 3: "Falta não justificada", 4: "Falta justificada", 5: "Atestado médico" };

/** Os dias por trás de uma linha do ranking: mesma base, mesmo filtro e mesmas situações (ConAbs 3, 4 e 5), então a contagem de dias e a
 * soma das horas batem com a tela. Só a situação do ponto: o motivo médico não entra (LGPD). */
export async function detalheAbsenteismo(f: FiltroRh, p: PessoaPonto) {
  const linhas = await consulta<{ nome: string; data: Date; situacao: string; conabs: number; minutos: number }>(Prisma.sql`
    SELECT c.nomfun AS nome, sp.datapu AS data, btrim(st.dessit) AS situacao, st.conabs, COALESCE(sum(sp.qtdhor), 0)::float8 AS minutos
    ${base(f, condicoesColaborador(f))}
      AND c.numemp = ${p.numemp} AND c.tipcol = ${p.tipcol} AND c.numcad = ${p.numcad} AND st.conabs IN (3, 4, 5)
    GROUP BY c.nomfun, sp.datapu, st.dessit, st.conabs
    ORDER BY sp.datapu DESC, 3`);

  const dias = linhas.map((l) => {
    const data = l.data.toISOString().slice(0, 10);
    return {
      data,
      diaDaSemana: DIAS_SEMANA[new Date(`${data}T00:00:00Z`).getUTCDay() || 7],
      situacao: l.situacao,
      classificacao: CLASSE_AUSENCIA[l.conabs],
      // Sem arredondar: o rodapé soma as linhas e precisa fechar com o total.
      horas: l.minutos / 60,
    };
  });
  return {
    periodo: { de: f.de, ate: f.ate },
    nome: linhas[0]?.nome ?? null,
    matricula: p.numcad,
    totalDias: new Set(dias.map((d) => d.data)).size,
    totalHoras: horas(linhas.reduce((s, l) => s + l.minutos, 0)),
    dias,
  };
}

export async function absenteismo(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const b = base(f, cond);

  const [t] = await consulta<{ trab: number; naoJust: number; just: number; atestado: number; atraso: number; saida: number; colab: number }>(Prisma.sql`
    SELECT COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 2), 0)::float8 AS trab,
           COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 3), 0)::float8 AS "naoJust",
           COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 4), 0)::float8 AS just,
           COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 5), 0)::float8 AS atestado,
           COALESCE(sum(sp.qtdhor) FILTER (WHERE sp.codsit IN (${Prisma.join(ATRASO)})), 0)::float8 AS atraso,
           COALESCE(sum(sp.qtdhor) FILTER (WHERE sp.codsit IN (${Prisma.join(SAIDA_ANTECIPADA)})), 0)::float8 AS saida,
           count(DISTINCT (sp.numemp, sp.tipcol, sp.numcad))::int AS colab
    ${b}`);
  const ausencia = t.naoJust + t.just + t.atestado;
  const previstas = t.trab + ausencia;

  const mensal = await consulta<{ mes: string; trab: number; ausencia: number }>(Prisma.sql`
    SELECT to_char(date_trunc('month', sp.datapu), 'YYYY-MM') AS mes,
           COALESCE(${TRABALHADAS}, 0)::float8 AS trab, COALESCE(${AUSENCIA}, 0)::float8 AS ausencia
    ${b} GROUP BY 1 ORDER BY 1`);

  const porSituacao = await consulta<{ rotulo: string; conabs: number; minutos: number; dias: number }>(Prisma.sql`
    SELECT btrim(st.dessit) AS rotulo, st.conabs, sum(sp.qtdhor)::float8 AS minutos, count(*)::int AS dias
    ${b} AND (st.conabs IN (3, 4, 5) OR sp.codsit IN (${Prisma.join([...ATRASO, ...SAIDA_ANTECIPADA])}))
    GROUP BY 1, 2 ORDER BY 3 DESC`);

  const porDiaDaSemana = await consulta<{ dow: number; ausencia: number; trab: number }>(Prisma.sql`
    SELECT extract(isodow FROM sp.datapu)::int AS dow, COALESCE(${AUSENCIA}, 0)::float8 AS ausencia, COALESCE(${TRABALHADAS}, 0)::float8 AS trab
    ${b} GROUP BY 1 ORDER BY 1`);

  const porTipoColaborador = await consulta<{ tipcol: number; trab: number; ausencia: number; colab: number }>(Prisma.sql`
    SELECT sp.tipcol, COALESCE(${TRABALHADAS}, 0)::float8 AS trab, COALESCE(${AUSENCIA}, 0)::float8 AS ausencia,
           count(DISTINCT (sp.numemp, sp.tipcol, sp.numcad))::int AS colab
    ${b} GROUP BY 1 ORDER BY 1`);

  const dimensao = (expr: string, join: string) =>
    consulta<{ rotulo: string | null; qtd: number; trab: number; ausencia: number }>(Prisma.sql`
      SELECT ${Prisma.raw(expr)} AS rotulo, count(DISTINCT (sp.numemp, sp.tipcol, sp.numcad))::int AS qtd,
             COALESCE(${TRABALHADAS}, 0)::float8 AS trab, COALESCE(${AUSENCIA}, 0)::float8 AS ausencia
      ${base(f, cond, Prisma.raw(join))}
      GROUP BY 1 HAVING COALESCE(${AUSENCIA}, 0) + COALESCE(${TRABALHADAS}, 0) > 0
      ORDER BY 4 DESC LIMIT 20`);
  const [porCentroCusto, porCargo] = await Promise.all([
    dimensao(rotuloCcu(), joinCcu()),
    dimensao(rotuloCargo(), joinCargo()),
  ]);
  const grupo = (g: { rotulo: string | null; qtd: number; trab: number; ausencia: number }[]) =>
    suprimir(
      g.map((x) => ({ rotulo: x.rotulo ?? "Não informado", qtd: x.qtd, horasAusencia: horas(x.ausencia), indice: pct(x.ausencia, x.trab + x.ausencia, 1) })),
      individual,
      ["horasAusencia", "indice"]
    );

  const afastamentos = await consulta<{ rotulo: string | null; qtd: number; dias_medios: number | null; em_curso: number }>(Prisma.sql`
    SELECT COALESCE(btrim(s.dessit), a.sitafa::text) AS rotulo, count(*)::int AS qtd,
           round(avg(a.datter - a.datafa) FILTER (WHERE a.datter IS NOT NULL)::numeric, 1)::float8 AS dias_medios,
           count(*) FILTER (WHERE a.datter IS NULL)::int AS em_curso
    FROM hcm_afastamentos a
    JOIN hcm_colaboradores c ON c.numemp = a.numemp AND c.tipcol = a.tipcol AND c.numcad = a.numcad
    LEFT JOIN hcm_situacoes s ON s.codsit = a.sitafa
    WHERE ${cond} AND a.removido_em_senior IS NULL AND a.sitafa <> 7 AND a.datafa BETWEEN ${f.de}::date AND ${f.ate}::date
    GROUP BY 1 ORDER BY 2 DESC`);

  const ranking = individual
    ? await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string; ausencia: number; trab: number; dias: number }>(Prisma.sql`
        SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, COALESCE(${AUSENCIA}, 0)::float8 AS ausencia, COALESCE(${TRABALHADAS}, 0)::float8 AS trab,
               count(DISTINCT sp.datapu) FILTER (WHERE st.conabs IN (3, 4, 5))::int AS dias
        ${b} GROUP BY c.numemp, c.tipcol, c.numcad, c.nomfun
        HAVING COALESCE(${AUSENCIA}, 0) > 0 ORDER BY ausencia DESC, c.nomfun LIMIT 15`)
    : null;

  return {
    periodo: { de: f.de, ate: f.ate },
    kpis: {
      indice: pct(ausencia, previstas, 2),
      horasPrevistas: horas(previstas),
      horasTrabalhadas: horas(t.trab),
      horasAusencia: horas(ausencia),
      faltasNaoJustificadas: horas(t.naoJust),
      faltasJustificadas: horas(t.just),
      atestados: horas(t.atestado),
      horasDeAtraso: horas(t.atraso),
      horasDeSaidaAntecipada: horas(t.saida),
      colaboradores: t.colab,
    },
    evolucao: mensal.map((m) => ({
      mes: m.mes, rotulo: rotuloMes(m.mes), horasPrevistas: horas(m.trab + m.ausencia), horasTrabalhadas: horas(m.trab),
      horasAusencia: horas(m.ausencia), indice: pct(m.ausencia, m.trab + m.ausencia, 2),
    })),
    porSituacao: porSituacao.map((s) => ({ rotulo: s.rotulo, classe: s.conabs, horas: horas(s.minutos), ocorrencias: s.dias })),
    porDiaDaSemana: porDiaDaSemana.map((d) => ({ rotulo: DIAS_SEMANA[d.dow], horasAusencia: horas(d.ausencia), indice: pct(d.ausencia, d.trab + d.ausencia, 1) })),
    porTipoDeColaborador: porTipoColaborador.map((p) => ({
      rotulo: TIPO_COLABORADOR[p.tipcol] ?? `Tipo ${p.tipcol}`, colaboradores: p.colab, horasAusencia: horas(p.ausencia), indice: pct(p.ausencia, p.trab + p.ausencia, 1),
    })),
    porCentroCusto: grupo(porCentroCusto),
    porCargo: grupo(porCargo),
    afastamentos: afastamentos.map((a) => ({ rotulo: a.rotulo ?? "Não informado", qtd: a.qtd, diasMedios: a.dias_medios, emCurso: a.em_curso })),
    ranking: ranking?.map((r) => ({ numemp: r.numemp, tipcol: r.tipcol, numcad: r.numcad, nome: nomeVisivel(r.nome, true), horasAusencia: horas(r.ausencia), dias: r.dias, indice: pct(r.ausencia, r.trab + r.ausencia, 1) })) ?? null,
    definicoes: {
      indice: "Horas de ausência (faltas, justificadas e atestados) ÷ (horas trabalhadas + horas de ausência), com a classificação do próprio Senior. Férias, licenças e demitidos ficam fora.",
      pontualidade: "Atrasos e saídas antecipadas não entram no índice no critério do Senior; estão separados.",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem dos indicadores: GET /rh/absenteismo/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_ABSENTEISMO = ["indice", "previstas", "trabalhadas", "naoJustificadas", "atestados", "horasAusencia", "mes", "situacao", "diaSemana", "centroCusto", "cargo", "tipo"] as const;

interface DiaDePonto {
  numemp: number; tipcol: number; numcad: number; nome: string | null; tipo: string; data: string; diaDaSemana: string; situacao: string;
  classificacao: string; conabs: number; codsit: number; minutos: number; horas: number; centroCusto: string; cargo: string;
}

const PONTUALIDADE = [...ATRASO, ...SAIDA_ANTECIPADA];
const AUSENTE = [3, 4, 5];

/** As situações de ponto que a tela usa (trabalhadas, ausências, atrasos e saídas antecipadas), por pessoa e dia. */
async function diasDePonto(f: FiltroRh): Promise<DiaDePonto[]> {
  const linhas = await consulta<{
    numemp: number; tipcol: number; numcad: number; nome: string | null; data: string; situacao: string; conabs: number; codsit: number; minutos: number; ccu: string; cargo: string;
  }>(Prisma.sql`
    SELECT sp.numemp, sp.tipcol, sp.numcad, c.nomfun AS nome, sp.datapu::text AS data, btrim(st.dessit) AS situacao, st.conabs, sp.codsit,
           COALESCE(sum(sp.qtdhor), 0)::float8 AS minutos, ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo
    ${base(f, condicoesColaborador(f), Prisma.raw(`${joinCcu()} ${joinCargo()}`))}
      AND (st.conabs IN (2, 3, 4, 5) OR sp.codsit IN (${Prisma.join(PONTUALIDADE)}))
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 10, 11
    ORDER BY 5 DESC, 4, 6`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, tipo: TIPO_COLABORADOR[l.tipcol] ?? `Tipo ${l.tipcol}`, data: l.data,
    diaDaSemana: DIAS_SEMANA[new Date(`${l.data}T00:00:00Z`).getUTCDay() || 7], situacao: l.situacao,
    classificacao: l.conabs === 2 ? "Trabalhada" : (CLASSE_AUSENCIA[l.conabs] ?? "Pontualidade (fora do índice)"),
    conabs: l.conabs, codsit: l.codsit, minutos: l.minutos, horas: l.minutos / 60, centroCusto: l.ccu, cargo: l.cargo,
  }));
}

export async function detalheIndicadorAbsenteismo(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const periodo = periodoBr(f);
  const todas = await diasDePonto(f);
  const doIndice = todas.filter((l) => l.conabs === 2 || AUSENTE.includes(l.conabs));
  const minutos = (linhas: DiaDePonto[]) => somaDe(linhas, (l) => l.minutos);
  const NOTA = "Situações do ponto classificadas pelo próprio Senior. Só a situação aparece: o motivo médico não entra (LGPD).";
  const devolver = (titulo: string, subtitulo: string, linhas: DiaDePonto[], valor: number | null, formato: FormatoDoValor, conta: PassoDaConta[]) =>
    respostaDeOrigem<DiaDePonto>({ tipoLinha: "diasDePonto", formato, titulo, subtitulo, valor, conta, nota: NOTA, linhas }, individual, "centroCusto", ["horas"]);

  const emHoras = (titulo: string, linhas: DiaDePonto[]) => {
    const valor = horas(minutos(linhas));
    return devolver(titulo, periodo, linhas, valor, "horas", [{ rotulo: titulo, conta: `soma de ${linhas.length} lançamentos (${pessoasEm(linhas)} pessoas) = ${numBr(valor)} h` }]);
  };
  const doIndiceDe = (titulo: string, linhas: DiaDePonto[], casas: 1 | 2, subtitulo = periodo) => {
    const aus = minutos(linhas.filter((l) => AUSENTE.includes(l.conabs)));
    const trab = minutos(linhas.filter((l) => l.conabs === 2));
    const valor = pct(aus, trab + aus, casas);
    return devolver(titulo, subtitulo, linhas, valor, casas === 2 ? "pct2" : "pct", [
      { rotulo: "Horas de ausência", conta: `${numBr(horas(aus))} h` },
      { rotulo: "Horas trabalhadas", conta: `${numBr(horas(trab))} h` },
      { rotulo: "Índice", conta: `${numBr(horas(aus))} ÷ (${numBr(horas(trab))} + ${numBr(horas(aus))}) = ${numBr(valor)}%` },
    ]);
  };

  switch (p.indicador) {
    case "indice": return doIndiceDe("Índice de absenteísmo", doIndice, 2);
    case "previstas": return emHoras("Horas previstas (trabalhadas + ausência)", doIndice);
    case "trabalhadas": return emHoras("Horas trabalhadas", todas.filter((l) => l.conabs === 2));
    case "naoJustificadas": return emHoras("Faltas não justificadas", todas.filter((l) => l.conabs === 3));
    case "atestados": return emHoras("Atestados", todas.filter((l) => l.conabs === 5));
    case "horasAusencia": return emHoras("Horas de ausência", todas.filter((l) => AUSENTE.includes(l.conabs)));
    case "mes": {
      const mes = exigirMes(p);
      return doIndiceDe(`Absenteísmo de ${rotuloMes(mes)}`, doIndice.filter((l) => l.data.startsWith(mes)), 2, "mês da data de apuração do ponto");
    }
    case "situacao": {
      const g = exigirGrupo(p);
      return emHoras(g, todas.filter((l) => l.situacao === g && (AUSENTE.includes(l.conabs) || PONTUALIDADE.includes(l.codsit))));
    }
    case "diaSemana": { const g = exigirGrupo(p); return doIndiceDe(`Dia da semana: ${g}`, doIndice.filter((l) => l.diaDaSemana === g), 1); }
    case "centroCusto": { const g = exigirGrupo(p); return doIndiceDe(`Centro de custo: ${g}`, doIndice.filter((l) => l.centroCusto === g), 1); }
    case "cargo": { const g = exigirGrupo(p); return doIndiceDe(`Cargo: ${g}`, doIndice.filter((l) => l.cargo === g), 1); }
    default: { const g = exigirGrupo(p); return doIndiceDe(`Tipo de colaborador: ${g}`, doIndice.filter((l) => l.tipo === g), 1); }
  }
}
