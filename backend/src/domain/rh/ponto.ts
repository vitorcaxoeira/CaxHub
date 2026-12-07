import { Prisma } from "@prisma/client";
import {
  consulta, dataBr, exigirGrupo, exigirMes, horas, hhmm, noMes, nomeVisivel, numBr, PassoDaConta, PedidoDeDetalhe, pct, periodoBr, pessoasEm, respostaDeOrigem,
  rotuloMes, somaDe, suprimir,
} from "./comum";
import { joinCargo, joinCcu, rotuloCargo, rotuloCcu } from "./recortes";
import { condicoesColaborador, FiltroRh } from "./filtros";

// Horas extras e banco de horas.
//
// Horas extras vêm das situações do ponto (R066SIT, minutos), em três famílias:
//   pagas            situações 16, 66 e 301 a 304 (HE paga na folha, 70%/100%, diurna e noturna)
//   crédito de banco 901, 903, 911, 912 (HE que vai para o banco de horas)
//   débito de banco  902
// Na Soeltech quase tudo é crédito de banco: não há HE paga no período, então a tela mostra o que
// existe (crédito) em vez de um zero enganoso nas pagas.
//
// Saldo do banco (R011LAN, minutos): cada lançamento tem sinal (+/−) e quantidade. Saldo = Σ sinal × quantidade,
// SÓ do banco vigente de cada colaborador (o de maior código com lançamento até a data; hoje o 010, os bancos 1, 2, 3
// e 5 foram encerrados em 2025 e o saldo deles não é mais o saldo do colaborador). Conferido contra o relatório
// HRBH009 do Senior (20 de 21 pessoas batem ao minuto; a 21ª difere 15 min por ter sido emitido no meio do dia).
// ATENÇÃO: NÃO abater `qtdpag`. Conferido contra o HRBH009: o relatório do Senior não deduz essa coluna (um débito de
// 528 min com 266 em `qtdpag` continua debitando 528); abatê-la deixava o saldo errado, e somar os bancos antigos junto
// inflava o saldo (era a causa do saldo divergente do relatório). O aging do crédito mostra o que está envelhecendo: o acordo
// individual de banco de horas vence em 6 meses (CLT art. 59, § 5º), então crédito com mais de 180 dias é risco de passivo.

const HE_PAGAS = [16, 66, 301, 302, 303, 304];
const BH_CREDITO = [901, 903, 911, 912];
const BH_DEBITO = [902];
const DIAS_SEMANA = ["", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

const SOMA = (codigos: number[]) => Prisma.sql`COALESCE(sum(sp.qtdhor) FILTER (WHERE sp.codsit IN (${Prisma.join(codigos)})), 0)::float8`;

interface SaldoDoBanco {
  numemp: number; tipcol: number; numcad: number; nome: string; ccu: string; cargo: string; saldo: number; c90: number; c180: number; cmais: number;
}

/** Banco de horas: saldo na data final, de quem está ativo, no banco vigente, e o crédito por idade do lançamento. */
function saldosDoBanco(f: FiltroRh, cond: Prisma.Sql): Promise<SaldoDoBanco[]> {
  return consulta<SaldoDoBanco>(Prisma.sql`
    WITH vigente AS (
      SELECT b.numemp, b.tipcol, b.numcad, max(b.codbhr) AS codbhr
      FROM hcm_lancamentos_bh b
      WHERE b.datlan <= ${f.ate}::date AND b.removido_em_senior IS NULL
      GROUP BY b.numemp, b.tipcol, b.numcad
    )
    SELECT c.numemp, c.tipcol, c.numcad, c.nomfun AS nome, ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo,
           COALESCE(sum((CASE l.sinlan WHEN '+' THEN 1 ELSE -1 END) * l.qtdhor), 0)::float8 AS saldo,
           COALESCE(sum(l.qtdhor) FILTER (WHERE l.sinlan = '+' AND ${f.ate}::date - l.datlan <= 90), 0)::float8 AS c90,
           COALESCE(sum(l.qtdhor) FILTER (WHERE l.sinlan = '+' AND ${f.ate}::date - l.datlan BETWEEN 91 AND 180), 0)::float8 AS c180,
           COALESCE(sum(l.qtdhor) FILTER (WHERE l.sinlan = '+' AND ${f.ate}::date - l.datlan > 180), 0)::float8 AS cmais
    FROM hcm_colaboradores c
    LEFT JOIN vigente v ON v.numemp = c.numemp AND v.tipcol = c.tipcol AND v.numcad = c.numcad
    LEFT JOIN hcm_lancamentos_bh l ON l.numemp = c.numemp AND l.tipcol = c.tipcol AND l.numcad = c.numcad AND l.codbhr = v.codbhr
         AND l.datlan <= ${f.ate}::date AND l.removido_em_senior IS NULL
    ${Prisma.raw(joinCcu())} ${Prisma.raw(joinCargo())}
    WHERE ${cond} AND c.sitafa <> 7 AND c.datadm <= ${f.ate}::date
    GROUP BY c.numemp, c.tipcol, c.numcad, c.nomfun, 5, 6`);
}

const FAIXAS_DO_SALDO = ["Até 90 dias", "91 a 180 dias", "Mais de 180 dias (acima do prazo de 6 meses)"];

/** Quanto do saldo positivo cai em cada faixa de idade. O aging é FIFO: os débitos e compensações consomem primeiro os créditos mais
 * antigos, então o que sobra do saldo positivo é o crédito mais novo. Sem isso, créditos antigos já compensados por débitos apareceriam
 * como vencidos. */
function idadeDoSaldo(s: { saldo: number; c90: number; c180: number; cmais: number }): number[] {
  let resto = s.saldo;
  return [s.c90, s.c180, s.cmais].map((credito) => {
    const usado = Math.max(Math.min(resto, credito), 0);
    resto -= usado;
    return usado;
  });
}

export async function ponto(f: FiltroRh, individual: boolean) {
  const cond = condicoesColaborador(f);
  const base = Prisma.sql`
    FROM hcm_situacao_ponto sp
    JOIN hcm_situacoes st ON st.codsit = sp.codsit
    JOIN hcm_colaboradores c ON c.numemp = sp.numemp AND c.tipcol = sp.tipcol AND c.numcad = sp.numcad
    WHERE ${cond} AND sp.removido_em_senior IS NULL AND sp.datapu BETWEEN ${f.de}::date AND ${f.ate}::date`;

  const [t] = await consulta<{ pagas: number; credito: number; debito: number; trab: number; colab_he: number; colab: number }>(Prisma.sql`
    SELECT ${SOMA(HE_PAGAS)} AS pagas, ${SOMA(BH_CREDITO)} AS credito, ${SOMA(BH_DEBITO)} AS debito,
           COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 2), 0)::float8 AS trab,
           count(DISTINCT (sp.numemp, sp.tipcol, sp.numcad)) FILTER (WHERE sp.codsit IN (${Prisma.join([...HE_PAGAS, ...BH_CREDITO])}))::int AS colab_he,
           count(DISTINCT (sp.numemp, sp.tipcol, sp.numcad)) FILTER (WHERE st.conabs = 2)::int AS colab
    ${base}`);

  const mensal = await consulta<{ mes: string; pagas: number; credito: number; debito: number; trab: number }>(Prisma.sql`
    SELECT to_char(date_trunc('month', sp.datapu), 'YYYY-MM') AS mes, ${SOMA(HE_PAGAS)} AS pagas, ${SOMA(BH_CREDITO)} AS credito,
           ${SOMA(BH_DEBITO)} AS debito, COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 2), 0)::float8 AS trab
    ${base} GROUP BY 1 ORDER BY 1`);

  const porSituacao = await consulta<{ rotulo: string; minutos: number; dias: number }>(Prisma.sql`
    SELECT btrim(st.dessit) AS rotulo, sum(sp.qtdhor)::float8 AS minutos, count(*)::int AS dias
    ${base} AND sp.codsit IN (${Prisma.join([...HE_PAGAS, ...BH_CREDITO, ...BH_DEBITO])})
    GROUP BY 1 ORDER BY 2 DESC`);

  const porDia = await consulta<{ dow: number; minutos: number }>(Prisma.sql`
    SELECT extract(isodow FROM sp.datapu)::int AS dow, ${SOMA([...HE_PAGAS, ...BH_CREDITO])} AS minutos
    ${base} GROUP BY 1 ORDER BY 1`);

  const dimensao = (expr: string, join: string) =>
    consulta<{ rotulo: string | null; qtd: number; extras: number; trab: number }>(Prisma.sql`
      SELECT ${Prisma.raw(expr)} AS rotulo,
             count(DISTINCT (sp.numemp, sp.tipcol, sp.numcad)) FILTER (WHERE sp.codsit IN (${Prisma.join([...HE_PAGAS, ...BH_CREDITO])}))::int AS qtd,
             ${SOMA([...HE_PAGAS, ...BH_CREDITO])} AS extras,
             COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 2), 0)::float8 AS trab
      FROM hcm_situacao_ponto sp
      JOIN hcm_situacoes st ON st.codsit = sp.codsit
      JOIN hcm_colaboradores c ON c.numemp = sp.numemp AND c.tipcol = sp.tipcol AND c.numcad = sp.numcad
      ${Prisma.raw(join)}
      WHERE ${cond} AND sp.removido_em_senior IS NULL AND sp.datapu BETWEEN ${f.de}::date AND ${f.ate}::date
      GROUP BY 1 HAVING ${SOMA([...HE_PAGAS, ...BH_CREDITO])} > 0 ORDER BY 3 DESC`);
  const [porCentroCusto, porCargo] = await Promise.all([
    dimensao(rotuloCcu(), joinCcu()),
    dimensao(rotuloCargo(), joinCargo()),
  ]);
  const grupo = (g: { rotulo: string | null; qtd: number; extras: number; trab: number }[]) =>
    suprimir(g.map((x) => ({ rotulo: x.rotulo ?? "Não informado", qtd: x.qtd, horasExtras: horas(x.extras), pctDasTrabalhadas: pct(x.extras, x.trab, 1) })), individual, ["horasExtras", "pctDasTrabalhadas"]);

  const saldos = await saldosDoBanco(f, cond);
  const comSaldo = saldos.filter((s) => Math.abs(s.saldo) > 0);
  const positivos = comSaldo.filter((s) => s.saldo > 0);
  const negativos = comSaldo.filter((s) => s.saldo < 0);

  const faixas = FAIXAS_DO_SALDO.map((rotulo) => ({ rotulo, minutos: 0, colaboradores: 0 }));
  for (const s of positivos) {
    idadeDoSaldo(s).forEach((usado, i) => {
      if (usado > 0) {
        faixas[i].minutos += usado;
        faixas[i].colaboradores += 1;
      }
    });
  }

  const maioresSaldos = individual
    ? [...comSaldo].sort((a, b) => b.saldo - a.saldo).map((s) => ({ nome: nomeVisivel(s.nome, true), saldoHoras: horas(s.saldo) }))
    : null;

  return {
    periodo: { de: f.de, ate: f.ate },
    kpis: {
      horasExtrasPagas: horas(t.pagas),
      creditoNoBanco: horas(t.credito),
      debitoNoBanco: horas(t.debito),
      totalDeExtras: horas(t.pagas + t.credito),
      pctDasHorasTrabalhadas: pct(t.pagas + t.credito, t.trab, 1),
      colaboradoresComExtras: t.colab_he,
      colaboradoresNoPeriodo: t.colab,
      saldoBancoTotal: horas(saldos.reduce((s, x) => s + x.saldo, 0)),
      saldoPositivo: horas(positivos.reduce((s, x) => s + x.saldo, 0)),
      saldoNegativo: horas(negativos.reduce((s, x) => s + x.saldo, 0)),
      colaboradoresComSaldoPositivo: positivos.length,
      colaboradoresComSaldoNegativo: negativos.length,
    },
    evolucao: mensal.map((m) => ({
      mes: m.mes, rotulo: rotuloMes(m.mes), horasExtrasPagas: horas(m.pagas), creditoNoBanco: horas(m.credito), debitoNoBanco: horas(m.debito),
      pctDasHorasTrabalhadas: pct(m.pagas + m.credito, m.trab, 1),
    })),
    porSituacao: porSituacao.map((s) => ({ rotulo: s.rotulo, horas: horas(s.minutos), ocorrencias: s.dias })),
    porDiaDaSemana: porDia.map((d) => ({ rotulo: DIAS_SEMANA[d.dow], horas: horas(d.minutos) })),
    porCentroCusto: grupo(porCentroCusto),
    porCargo: grupo(porCargo),
    agingDoSaldoPositivo: faixas.map((a) => ({ rotulo: a.rotulo, horas: horas(a.minutos), colaboradores: a.colaboradores })),
    maioresSaldos,
    definicoes: {
      extras: "Situações do ponto: pagas (16, 66, 301-304) + crédito de banco de horas (901, 903, 911, 912).",
      saldo: "Σ sinal × quantidade dos lançamentos do banco de horas vigente de cada colaborador, até a data final (confere com o relatório HRBH009 do Senior).",
      aging: "Saldo positivo por idade, consumindo primeiro os créditos mais antigos (débitos e compensações abatem do mais velho). Acima de 180 dias passa do prazo legal do acordo individual (CLT art. 59, § 5º).",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Detalhe de origem dos indicadores: GET /rh/ponto/detalhe?indicador=...&grupo=...&mes=...
// ---------------------------------------------------------------------------------------------

export const INDICADORES_PONTO = ["totalExtras", "pagas", "creditadas", "pessoas", "saldoBanco", "mes", "aging", "situacao", "diaSemana", "centroCusto", "cargo", "pctExtras", "pctExtrasPeriodo"] as const;

const EXTRAS = [...HE_PAGAS, ...BH_CREDITO];
const familiaDe = (codsit: number) => (HE_PAGAS.includes(codsit) ? "Paga na folha" : BH_CREDITO.includes(codsit) ? "Crédito no banco" : "Débito no banco");

interface LancamentoDeHora {
  numemp: number; tipcol: number; numcad: number; nome: string | null; data: string; diaDaSemana: string; situacao: string; codsit: number;
  familia: string; minutos: number; horas: number; centroCusto: string; cargo: string;
}

const baseDoPonto = (f: FiltroRh, join: Prisma.Sql = Prisma.empty) => Prisma.sql`
  FROM hcm_situacao_ponto sp
  JOIN hcm_situacoes st ON st.codsit = sp.codsit
  JOIN hcm_colaboradores c ON c.numemp = sp.numemp AND c.tipcol = sp.tipcol AND c.numcad = sp.numcad
  ${join}
  WHERE ${condicoesColaborador(f)} AND sp.removido_em_senior IS NULL AND sp.datapu BETWEEN ${f.de}::date AND ${f.ate}::date`;

async function lancamentosDeHora(f: FiltroRh): Promise<LancamentoDeHora[]> {
  const linhas = await consulta<{ numemp: number; tipcol: number; numcad: number; nome: string | null; data: string; situacao: string; codsit: number; minutos: number; ccu: string; cargo: string }>(Prisma.sql`
    SELECT sp.numemp, sp.tipcol, sp.numcad, c.nomfun AS nome, sp.datapu::text AS data, btrim(st.dessit) AS situacao, sp.codsit,
           COALESCE(sum(sp.qtdhor), 0)::float8 AS minutos, ${Prisma.raw(rotuloCcu())} AS ccu, ${Prisma.raw(rotuloCargo())} AS cargo
    ${baseDoPonto(f, Prisma.raw(`${joinCcu()} ${joinCargo()}`))} AND sp.codsit IN (${Prisma.join([...EXTRAS, ...BH_DEBITO])})
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 9, 10
    ORDER BY 5 DESC, 4, 6`);
  return linhas.map((l) => ({
    numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, data: l.data, diaDaSemana: DIAS_SEMANA[new Date(`${l.data}T00:00:00Z`).getUTCDay() || 7],
    situacao: l.situacao, codsit: l.codsit, familia: familiaDe(l.codsit), minutos: l.minutos, horas: l.minutos / 60, centroCusto: l.ccu, cargo: l.cargo,
  }));
}

async function minutosTrabalhados(f: FiltroRh): Promise<number> {
  const [t] = await consulta<{ trab: number }>(Prisma.sql`SELECT COALESCE(sum(sp.qtdhor) FILTER (WHERE st.conabs = 2), 0)::float8 AS trab ${baseDoPonto(f)}`);
  return t.trab;
}

interface PessoaComExtra { numemp: number; tipcol: number; numcad: number; nome: string | null; dias: number; horas: number; centroCusto: string; cargo: string }

function extrasPorPessoa(linhas: LancamentoDeHora[]): PessoaComExtra[] {
  const mapa = new Map<string, { l: LancamentoDeHora; datas: Set<string>; minutos: number }>();
  for (const l of linhas) {
    const chave = `${l.numemp}|${l.tipcol}|${l.numcad}`;
    const p = mapa.get(chave) ?? { l, datas: new Set<string>(), minutos: 0 };
    p.datas.add(l.data);
    p.minutos += l.minutos;
    mapa.set(chave, p);
  }
  return [...mapa.values()]
    .map(({ l, datas, minutos }) => ({ numemp: l.numemp, tipcol: l.tipcol, numcad: l.numcad, nome: l.nome, dias: datas.size, horas: minutos / 60, centroCusto: l.centroCusto, cargo: l.cargo }))
    .sort((a, b) => b.horas - a.horas);
}

interface LinhaDeSaldo { numemp: number; tipcol: number; numcad: number; nome: string | null; saldo: number; ate90: number; de91a180: number; acima180: number; centroCusto: string; cargo: string }

const linhaDeSaldo = (s: SaldoDoBanco): LinhaDeSaldo => {
  const [a, b, c] = s.saldo > 0 ? idadeDoSaldo(s) : [0, 0, 0];
  return { numemp: s.numemp, tipcol: s.tipcol, numcad: s.numcad, nome: s.nome, saldo: s.saldo / 60, ate90: a / 60, de91a180: b / 60, acima180: c / 60, centroCusto: s.ccu, cargo: s.cargo };
};

export async function detalhePonto(f: FiltroRh, p: PedidoDeDetalhe, individual: boolean) {
  const periodo = periodoBr(f);

  if (p.indicador === "saldoBanco" || p.indicador === "aging") {
    const saldos = (await saldosDoBanco(f, condicoesColaborador(f))).filter((s) => Math.abs(s.saldo) > 0).sort((a, b) => b.saldo - a.saldo);
    const NOTA = "Σ sinal × quantidade dos lançamentos do banco vigente até a data final, de quem está ativo. Na idade, os débitos consomem primeiro os créditos mais antigos.";
    const devolver = (titulo: string, linhas: LinhaDeSaldo[], valor: number, conta: PassoDaConta[]) =>
      respostaDeOrigem<LinhaDeSaldo>({ tipoLinha: "saldos", formato: "horas", titulo, subtitulo: `em ${dataBr(f.ate)}`, valor, conta, nota: NOTA, linhas }, individual, "centroCusto", ["saldo"]);
    if (p.indicador === "saldoBanco") {
      const valor = horas(somaDe(saldos, (s) => s.saldo));
      const pos = saldos.filter((s) => s.saldo > 0);
      const neg = saldos.filter((s) => s.saldo < 0);
      return devolver("Saldo do banco de horas", saldos.map(linhaDeSaldo), valor, [
        { rotulo: "A favor do colaborador", conta: `${pos.length} pessoas = ${hhmm(horas(somaDe(pos, (s) => s.saldo)))}` },
        { rotulo: "Devendo horas", conta: `${neg.length} pessoas = ${hhmm(horas(somaDe(neg, (s) => s.saldo)))}` },
        { rotulo: "Saldo", conta: `soma dos saldos = ${hhmm(valor)}` },
      ]);
    }
    const g = exigirGrupo(p);
    const i = FAIXAS_DO_SALDO.indexOf(g);
    const daFaixa = i < 0 ? [] : saldos.filter((s) => s.saldo > 0 && idadeDoSaldo(s)[i] > 0).sort((a, b) => idadeDoSaldo(b)[i] - idadeDoSaldo(a)[i]);
    const valor = horas(somaDe(daFaixa, (s) => idadeDoSaldo(s)[i]));
    return devolver(`Saldo positivo: ${g}`, daFaixa.map(linhaDeSaldo), valor, [{ rotulo: g, conta: `soma da parcela desta faixa no saldo de ${daFaixa.length} pessoas = ${hhmm(valor)}` }]);
  }

  const todas = await lancamentosDeHora(f);
  const extras = todas.filter((l) => EXTRAS.includes(l.codsit));
  const minutos = (linhas: LancamentoDeHora[]) => somaDe(linhas, (l) => l.minutos);
  const NOTA = "Situações do ponto: pagas (16, 66, 301 a 304), crédito de banco (901, 903, 911, 912) e débito de banco (902).";
  const devolver = (titulo: string, subtitulo: string, linhas: LancamentoDeHora[], valor: number | null, formato: "horas" | "pct", conta: PassoDaConta[]) =>
    respostaDeOrigem<LancamentoDeHora>({ tipoLinha: "lancamentos", formato, titulo, subtitulo, valor, conta, nota: NOTA, linhas }, individual, "centroCusto", ["horas"]);
  const emHoras = (titulo: string, linhas: LancamentoDeHora[], subtitulo = periodo, extra: PassoDaConta[] = []) => {
    const valor = horas(minutos(linhas));
    return devolver(titulo, subtitulo, linhas, valor, "horas", [{ rotulo: titulo, conta: `soma de ${linhas.length} lançamentos (${pessoasEm(linhas)} pessoas) = ${hhmm(valor)}` }, ...extra]);
  };

  switch (p.indicador) {
    case "totalExtras": return emHoras("Horas extras (pagas + crédito no banco)", extras);
    case "pagas": return emHoras("Horas extras pagas na folha", todas.filter((l) => HE_PAGAS.includes(l.codsit)));
    case "creditadas": return emHoras("Horas creditadas no banco", todas.filter((l) => BH_CREDITO.includes(l.codsit)));
    case "pessoas": {
      const linhas = extrasPorPessoa(extras);
      return respostaDeOrigem<PessoaComExtra>(
        { tipoLinha: "pessoasComExtra", formato: "int", titulo: "Pessoas com hora extra", subtitulo: periodo, valor: linhas.length, conta: [{ rotulo: "Pessoas", conta: `com hora extra paga ou creditada no período = ${linhas.length}` }], nota: NOTA, linhas },
        individual, "centroCusto", ["horas"]
      );
    }
    case "mes": {
      const mes = exigirMes(p);
      const doMes = todas.filter((l) => l.data.startsWith(mes));
      return emHoras(`Horas extras de ${rotuloMes(mes)}`, doMes.filter((l) => EXTRAS.includes(l.codsit)), "mês da data de apuração do ponto", [
        { rotulo: "Débito no banco no mês", conta: `${hhmm(horas(minutos(doMes.filter((l) => BH_DEBITO.includes(l.codsit)))))} (não entra nas extras)` },
      ]);
    }
    case "situacao": { const g = exigirGrupo(p); return emHoras(g, todas.filter((l) => l.situacao === g)); }
    case "diaSemana": { const g = exigirGrupo(p); return emHoras(`Dia da semana: ${g}`, extras.filter((l) => l.diaDaSemana === g)); }
    case "centroCusto": { const g = exigirGrupo(p); return emHoras(`Centro de custo: ${g}`, extras.filter((l) => l.centroCusto === g)); }
    case "cargo": { const g = exigirGrupo(p); return emHoras(`Cargo: ${g}`, extras.filter((l) => l.cargo === g)); }
    default: {
      // Linhas da DRE de RH: horas extras sobre trabalhadas, no mês (pctExtras, em minutos) ou no período (pctExtrasPeriodo, sobre as
      // horas já arredondadas, como o total da DRE).
      const mes = p.indicador === "pctExtras" ? exigirMes(p) : null;
      const linhas = mes ? extras.filter((l) => l.data.startsWith(mes)) : extras;
      const trab = await minutosTrabalhados(mes ? noMes(f, mes) : f);
      const valor = mes ? pct(minutos(linhas), trab, 1) : pct(horas(minutos(linhas)), horas(trab), 1);
      return devolver("Horas extras sobre trabalhadas", mes ? rotuloMes(mes) : periodo, linhas, valor, "pct", [
        { rotulo: "Horas extras", conta: `${hhmm(horas(minutos(linhas)))}` },
        { rotulo: "Horas trabalhadas", conta: `${hhmm(horas(trab))}` },
        { rotulo: "Percentual", conta: `${hhmm(horas(minutos(linhas)))} ÷ ${hhmm(horas(trab))} = ${numBr(valor)}%` },
      ]);
    }
  }
}
